import { Client, Receiver } from "@upstash/qstash";
import { env } from "../env.js";
import { GENERATE_LIMITS } from "../../config/syllabus.js";

// Background queue for roadmap generation (Upstash QStash). Each task is one HTTP message
// that QStash delivers to the worker endpoint, retrying when the worker fails to answer.

const devMode = env.QSTASH_DEV;
export const queueEnabled = Boolean(env.QSTASH_TOKEN) || devMode;

const client = queueEnabled
  ? new Client({
      devMode,
      ...(env.QSTASH_TOKEN && { token: env.QSTASH_TOKEN }),
      ...(env.QSTASH_URL && { baseUrl: env.QSTASH_URL }),
    })
  : null;

const receiver = queueEnabled
  ? new Receiver({
      devMode,
      ...(env.QSTASH_CURRENT_SIGNING_KEY && { currentSigningKey: env.QSTASH_CURRENT_SIGNING_KEY }),
      ...(env.QSTASH_NEXT_SIGNING_KEY && { nextSigningKey: env.QSTASH_NEXT_SIGNING_KEY }),
    })
  : null;

// Public URL QStash calls (BETTER_AUTH_URL is this server's public base URL)
export const WORKER_PATH = "/api/internal/generation-tasks/run";
const workerUrl = new URL(WORKER_PATH, env.BETTER_AUTH_URL).toString();

if (!queueEnabled) {
  console.warn(
    "QStash is not configured: generation tasks run inside the API process. Set QSTASH_* (or QSTASH_DEV=true) so they survive on serverless hosts.",
  );
}

export type TaskMessage = { taskId: string };

// Queue one message per task. At most GENERATE_LIMITS.concurrency of a user's tasks run at
// once; re-sending the same task id within 90 days is ignored by QStash.
export async function enqueueTasks(userId: string, taskIds: string[]) {
  if (!client) throw new Error("QStash is not configured");
  await client.batchJSON(
    taskIds.map((taskId) => ({
      url: workerUrl,
      body: { taskId } satisfies TaskMessage,
      retries: GENERATE_LIMITS.queueRetries,
      deduplicationId: `generation-task-${taskId}`,
      flowControl: { key: `generate-${userId}`, parallelism: GENERATE_LIMITS.concurrency },
      label: "generation-task",
    })),
  );
}

// Whether a request really came from QStash: it signs the raw body with our signing keys
export async function isFromQueue(signature: string | undefined, rawBody: string) {
  if (!receiver || !signature) return false;
  try {
    return await receiver.verify({ signature, body: rawBody });
  } catch {
    return false;
  }
}
