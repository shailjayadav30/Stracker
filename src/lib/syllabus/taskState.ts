// Timing rules for background generation tasks. No database or API imports, so tests can
// load it.

export type TaskStatus = "PENDING" | "RUNNING" | "SUCCEEDED" | "FAILED";

export const TASK_TIMING = {
  // A worker that started this long ago is gone (Vercel stops a function after at most
  // ~5 min), so a queue retry may take the task over
  leaseMs: 6 * 60_000,
  // RUNNING this long: every retry has run out, so it's reported as failed
  runningTimeoutMs: 15 * 60_000,
  // PENDING this long: the queue never reached the worker
  pendingTimeoutMs: 30 * 60_000,
  // Worker runs before giving up (the first run plus queue retries)
  maxAttempts: 4,
} as const;

type TaskTiming = { status: TaskStatus; createdAt: Date; startedAt: Date | null };

export const isFinished = (status: TaskStatus) =>
  status === "SUCCEEDED" || status === "FAILED";

// Should have finished long ago: its worker crashed or timed out, or it never started
export function isStale(task: TaskTiming, now = new Date()) {
  const age = (since: Date) => now.getTime() - since.getTime();
  if (task.status === "RUNNING") {
    return age(task.startedAt ?? task.createdAt) > TASK_TIMING.runningTimeoutMs;
  }
  if (task.status === "PENDING") {
    return age(task.createdAt) > TASK_TIMING.pendingTimeoutMs;
  }
  return false;
}

// A worker may (re)start a task that is new, or whose previous worker's lease ran out
export function isClaimable(task: Pick<TaskTiming, "status" | "startedAt">, now = new Date()) {
  if (task.status === "PENDING") return true;
  if (task.status !== "RUNNING") return false;
  return !task.startedAt || now.getTime() - task.startedAt.getTime() > TASK_TIMING.leaseMs;
}

// Progress of a job: how many subjects are ready, failed, or still going
export function jobProgress(tasks: { status: TaskStatus }[]) {
  const succeeded = tasks.filter((t) => t.status === "SUCCEEDED").length;
  const failed = tasks.filter((t) => t.status === "FAILED").length;
  return {
    total: tasks.length,
    succeeded,
    failed,
    done: tasks.length > 0 && succeeded + failed === tasks.length,
  };
}
