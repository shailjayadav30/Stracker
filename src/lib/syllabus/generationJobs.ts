  import { randomUUID } from "node:crypto";
import type { Response } from "express";
import prisma from "../db.js";
import AppError from "../error/appError.js";
import { mapWithConcurrency } from "../mapWithConcurrency.js";
import { extractSubject } from "./generate.js";
import { saveRoadmap } from "./saveRoadmap.js";
import { StoredSubjectsSchema } from "./subjects.js";
import { resolveTargets } from "./targets.js";
import { canGenerateFrom, getGeminiFileForUpload } from "./uploadFile.js";
import { enqueueTasks, queueEnabled } from "./queue.js";
import { TASK_TIMING, isClaimable, isFinished, isStale, jobProgress } from "./taskState.js";
import { consumeGenerationQuota } from "../../middleware/rateLimit.js";
import { GENERATE_LIMITS, PROMPT_VERSION } from "../../config/syllabus.js";
import type { GenerateBody } from "../../validationSchema/requestSchemas.js";

// Background roadmap generation: a job is one generate request, with one GenerationTask
// per subject. Tasks run through the QStash queue (queue.ts), or inside this process when
// the queue isn't configured.

type CreateJobInput = {
  userId: string;
  uploadId: string;
  body: GenerateBody;
  res: Response;
};

// Outcome of one worker run:
// finished = the task is SUCCEEDED or FAILED (nothing more to do)
// retry    = a temporary error; run it again later
// busy     = another worker holds the task's lease right now; check again later
export type TaskRunOutcome = "finished" | "retry" | "busy";

const GENERIC_ERROR = "Could not generate a roadmap for this subject";
const TIMED_OUT_ERROR = "Generating this subject took too long, please try again";

// Saving a large roadmap is many inserts; the default 5s transaction limit is too tight
const SAVE_TRANSACTION = { timeout: 30_000, maxWait: 10_000 } as const;

// Create the tasks for a generate request and start them. Returns right away; poll
// getGenerationJob for progress.
export async function createGenerationJob({ userId, uploadId, body, res }: CreateJobInput) {
  const upload = await prisma.syllabusUpload.findFirst({
    where: { id: uploadId, userId },
    include: { analysis: true },
  });
  if (!upload || !upload.analysis) {
    throw new AppError("Upload not found", 404);
  }
  const { spaceId } = upload;
  if (!spaceId) {
    throw new AppError("Upload this PDF again from inside a space to create roadmaps from it.", 410);
  }
  const subjects = StoredSubjectsSchema.parse(upload.analysis.subjectsJson);
  const targets = resolveTargets(subjects, body, upload.pageCount);

  // Before charging the quota: an unavailable upload shouldn't use up generations
  if (!canGenerateFrom(upload)) {
    throw new AppError("This upload is no longer available. Please upload the PDF again.", 410);
  }

  await consumeGenerationQuota(userId, targets.length, res);

  const jobId = randomUUID();
  const tasks = await prisma.generationTask.createManyAndReturn({
    data: targets.map((target) => ({
      jobId,
      userId,
      uploadId: upload.id,
      spaceId,
      subjectIndex: target.index,
      name: target.name,
      group: target.group,
      startPage: target.pages?.start ?? null,
      endPage: target.pages?.end ?? null,
    })),
    select: { id: true },
  });
  const taskIds = tasks.map((t) => t.id);

  if (queueEnabled) {
    try {
      await enqueueTasks(userId, taskIds);
    } catch (error) {
      console.error(`Queueing generation job ${jobId} failed:`, error);
      await prisma.generationTask.updateMany({
        where: { id: { in: taskIds } },
        data: { status: "FAILED", error: GENERIC_ERROR, finishedAt: new Date() },
      });
      throw new AppError("Could not start generating, please try again", 503);
    }
  } else {
    // Only survives on a long-running server; queue.ts warns about this at startup
    void runTasksInProcess(taskIds);
  }

  // Recently used spaces sort first in the space list
  await prisma.space.update({ where: { id: spaceId }, data: { updatedAt: new Date() } });

  return getGenerationJob(userId, jobId);
}

// Without a queue: run the tasks here, retrying temporary errors like the queue would
async function runTasksInProcess(taskIds: string[]) {
  await mapWithConcurrency(taskIds, GENERATE_LIMITS.concurrency, async (taskId) => {
    for (let run = 0; run < TASK_TIMING.maxAttempts; run++) {
      try {
        if ((await runGenerationTask(taskId)) !== "retry") return;
      } catch (error) {
        console.error(`Generation task ${taskId} crashed:`, error);
      }
    }
  });
}

// Mark a task failed, but only if it's still unfinished (and, when given, still held by
// the run that started at `claimedAt`)
async function failTask(taskId: string, error: string, claimedAt?: Date) {
  await prisma.generationTask.updateMany({
    where: {
      id: taskId,
      status: { in: ["PENDING", "RUNNING"] },
      ...(claimedAt && { startedAt: claimedAt }),
    },
    data: { status: "FAILED", error, finishedAt: new Date() },
  });
}

// Take the task for this run. startedAt doubles as the run's token: later updates only
// apply while it still matches, so a run whose lease was taken over can't overwrite.
async function claimTask(taskId: string, now: Date) {
  const leaseExpired = new Date(now.getTime() - TASK_TIMING.leaseMs);
  const { count } = await prisma.generationTask.updateMany({
    where: {
      id: taskId,
      attempts: { lt: TASK_TIMING.maxAttempts },
      OR: [
        { status: "PENDING" },
        { status: "RUNNING", startedAt: null },
        { status: "RUNNING", startedAt: { lt: leaseExpired } },
      ],
    },
    data: { status: "RUNNING", startedAt: now, attempts: { increment: 1 } },
  });
  return count === 1;
}

// Run one task (called by the queue worker, or in-process). Never throws for errors in
// generating the subject itself; those end up on the task.
export async function runGenerationTask(taskId: string): Promise<TaskRunOutcome> {
  const claimedAt = new Date();
  if (!(await claimTask(taskId, claimedAt))) {
    const task = await prisma.generationTask.findUnique({
      where: { id: taskId },
      select: { status: true, startedAt: true, attempts: true },
    });
    // Deleted (its upload or space went away) or already done
    if (!task || isFinished(task.status)) return "finished";
    if (task.attempts >= TASK_TIMING.maxAttempts && isClaimable(task, claimedAt)) {
      await failTask(taskId, GENERIC_ERROR);
      return "finished";
    }
    return "busy";
  }

  const task = await prisma.generationTask.findUnique({
    where: { id: taskId },
    include: {
      upload: { include: { analysis: { select: { documentType: true, examOrBoard: true } } } },
    },
  });
  if (!task) return "finished";
  const lastAttempt = task.attempts >= TASK_TIMING.maxAttempts;

  try {
    const file = await getGeminiFileForUpload(task.upload);
    const pages =
      task.startPage !== null && task.endPage !== null
        ? { start: task.startPage, end: task.endPage }
        : null;
    const data = await extractSubject(
      { index: task.subjectIndex, name: task.name, group: task.group, pages },
      file,
    );

    if (data.units.length === 0) {
      await failTask(taskId, "No syllabus content was found for this subject", claimedAt);
      return "finished";
    }

    await prisma.$transaction(async (tx) => {
      const roadmap = await saveRoadmap(
        { name: task.name, units: data.units },
        {
          userId: task.userId,
          documentType: task.upload.analysis?.documentType ?? null,
          examOrBoard: task.upload.analysis?.examOrBoard ?? null,
          subjectGroup: task.group,
          spaceId: task.spaceId,
          promptVersion: PROMPT_VERSION,
          uploadId: task.uploadId,
        },
        tx,
      );
      const { count } = await tx.generationTask.updateMany({
        where: { id: taskId, status: "RUNNING", startedAt: claimedAt },
        data: {
          status: "SUCCEEDED",
          roadmapId: roadmap.id,
          warnings: data.warnings ?? [],
          error: null,
          finishedAt: new Date(),
        },
      });
      // Another run took the task over: drop this roadmap so there's no duplicate
      if (count !== 1) throw new LeaseLostError();
    }, SAVE_TRANSACTION);
    return "finished";
  } catch (error) {
    if (error instanceof LeaseLostError) return "finished";
    console.error(`Generation task ${taskId} (attempt ${task.attempts}) failed:`, error);

    // 4xx (e.g. the upload is gone) won't fix itself; neither does anything on the last try
    const permanent = error instanceof AppError && error.statusCode < 500;
    if (permanent || lastAttempt) {
      await failTask(taskId, error instanceof AppError ? error.message : GENERIC_ERROR, claimedAt);
      return "finished";
    }
    // Release the task so the retry can claim it straight away
    await prisma.generationTask.updateMany({
      where: { id: taskId, status: "RUNNING", startedAt: claimedAt },
      data: { status: "PENDING", startedAt: null },
    });
    return "retry";
  }
}

class LeaseLostError extends Error {}

const jobTaskFields = {
  id: true,
  spaceId: true,
  subjectIndex: true,
  name: true,
  group: true,
  status: true,
  createdAt: true,
  startedAt: true,
  roadmapId: true,
  warnings: true,
  error: true,
} as const;

// A job's progress and per-subject results. Tasks that should have finished long ago
// (crashed worker, queue never delivered) are reported as failed.
export async function getGenerationJob(userId: string, jobId: string) {
  const loadTasks = () =>
    prisma.generationTask.findMany({
      where: { jobId, userId },
      orderBy: [{ subjectIndex: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }],
      select: jobTaskFields,
    });

  let tasks = await loadTasks();
  if (tasks.length === 0) {
    throw new AppError("Generation job not found", 404);
  }

  const now = new Date();
  const stale = tasks.filter((t) => isStale(t, now));
  if (stale.length > 0) {
    // Only those still unfinished: a worker may have just completed one
    await prisma.generationTask.updateMany({
      where: { id: { in: stale.map((t) => t.id) }, status: { in: ["PENDING", "RUNNING"] } },
      data: { status: "FAILED", error: TIMED_OUT_ERROR, finishedAt: now },
    });
    tasks = await loadTasks();
  }

  return {
    jobId,
    spaceId: tasks[0]!.spaceId,
    ...jobProgress(tasks),
    tasks: tasks.map((t) => ({
      taskId: t.id,
      index: t.subjectIndex,
      name: t.name,
      group: t.group,
      status: t.status,
      roadmapId: t.roadmapId,
      warnings: t.warnings,
      error: t.error,
    })),
  };
}
