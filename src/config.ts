import "dotenv/config";
import { mkdirSync } from "node:fs";
import path from "node:path";

export interface AppConfig {
  workspaceRoot: string;
  checkpointDbPath: string;
  supervisorModel: string;
  workerModel: string;
  supervisorBaseURL?: string;
  workerBaseURL?: string;
  maxWorkerAttempts: number;
  commandTimeoutMs: number;
}

export const getConfig = (): AppConfig => {
  const workspaceRoot = path.resolve(
    process.env.CODING_AGENT_WORKSPACE ?? process.cwd(),
  );
  const checkpointDbPath = path.resolve(
    process.env.CODING_AGENT_DB ?? ".coding-agent/checkpoints.sqlite",
  );
  mkdirSync(path.dirname(checkpointDbPath), { recursive: true });

  return {
    workspaceRoot,
    checkpointDbPath,
    supervisorModel: process.env.SUPERVISOR_MODEL ?? "gpt-4.1",
    workerModel: process.env.WORKER_MODEL ?? "gpt-4.1-mini",
    supervisorBaseURL:
      process.env.SUPERVISOR_OPENAI_BASE_URL ||
      process.env.OPENAI_BASE_URL,
    workerBaseURL:
      process.env.WORKER_OPENAI_BASE_URL ||
      process.env.OPENAI_BASE_URL,
    maxWorkerAttempts: Number(process.env.CODING_AGENT_MAX_ATTEMPTS ?? 2),
    commandTimeoutMs: Number(process.env.CODING_AGENT_COMMAND_TIMEOUT_MS ?? 120_000),
  };
};
