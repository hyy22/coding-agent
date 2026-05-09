import { parse } from "dotenv";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export interface AppConfig {
  workspaceRoot: string;
  checkpointDbPath: string;
  supervisorModel: string;
  workerModel: string;
  supervisorApiKey?: string;
  workerApiKey?: string;
  supervisorBaseURL?: string;
  workerBaseURL?: string;
  maxWorkerAttempts: number;
  recursionLimit: number;
  commandTimeoutMs: number;
  configFiles: string[];
}

const originalEnvKeys = new Set(Object.keys(process.env));
const userConfigDir = path.join(os.homedir(), ".coding-agent");
let loadedConfigFiles: string[] | undefined;

export const getConfig = (): AppConfig => {
  const configFiles = loadConfigFiles();
  const workspaceRoot = path.resolve(
    process.env.CODING_AGENT_WORKSPACE || process.cwd(),
  );
  const checkpointDbPath = path.resolve(
    process.env.CODING_AGENT_DB || path.join(userConfigDir, "checkpoints.sqlite"),
  );
  mkdirSync(path.dirname(checkpointDbPath), { recursive: true });

  return {
    workspaceRoot,
    checkpointDbPath,
    supervisorModel: process.env.SUPERVISOR_MODEL || "gpt-4.1",
    workerModel: process.env.WORKER_MODEL || "gpt-4.1-mini",
    supervisorApiKey:
      process.env.SUPERVISOR_OPENAI_API_KEY ||
      process.env.SUPERVISOR_API_KEY ||
      process.env.OPENAI_API_KEY,
    workerApiKey:
      process.env.WORKER_OPENAI_API_KEY ||
      process.env.WORKER_API_KEY ||
      process.env.OPENAI_API_KEY,
    supervisorBaseURL:
      process.env.SUPERVISOR_OPENAI_BASE_URL ||
      process.env.SUPERVISOR_BASE_URL ||
      process.env.OPENAI_BASE_URL,
    workerBaseURL:
      process.env.WORKER_OPENAI_BASE_URL ||
      process.env.WORKER_BASE_URL ||
      process.env.OPENAI_BASE_URL,
    maxWorkerAttempts: positiveIntegerFromEnv("CODING_AGENT_MAX_ATTEMPTS", 2),
    recursionLimit: positiveIntegerFromEnv("CODING_AGENT_RECURSION_LIMIT", 250),
    commandTimeoutMs: Number(process.env.CODING_AGENT_COMMAND_TIMEOUT_MS || 120_000),
    configFiles,
  };
};

export const loadConfigFiles = (): string[] => {
  if (loadedConfigFiles) {
    return loadedConfigFiles;
  }

  const explicitConfig = process.env.CODING_AGENT_CONFIG
    ? [path.resolve(process.env.CODING_AGENT_CONFIG)]
    : [];
  const userConfigs = [
    path.join(userConfigDir, ".env"),
    path.join(userConfigDir, "config.env"),
  ];
  const projectConfigs = [path.resolve(process.cwd(), ".env")];

  const loaded: string[] = [];
  for (const configPath of [...userConfigs, ...explicitConfig]) {
    if (applyEnvFile(configPath, false)) {
      loaded.push(configPath);
    }
  }
  for (const configPath of projectConfigs) {
    if (applyEnvFile(configPath, true)) {
      loaded.push(configPath);
    }
  }

  loadedConfigFiles = loaded;
  return loadedConfigFiles;
};

const applyEnvFile = (configPath: string, allowOverrideLoaded: boolean): boolean => {
  if (!existsSync(configPath)) {
    return false;
  }

  const parsed = parse(readFileSync(configPath));
  for (const [key, value] of Object.entries(parsed)) {
    if (originalEnvKeys.has(key)) {
      continue;
    }
    if (!allowOverrideLoaded && process.env[key] !== undefined) {
      continue;
    }
    process.env[key] = value;
  }
  return true;
};

const positiveIntegerFromEnv = (key: string, fallback: number): number => {
  const raw = process.env[key];
  if (!raw) {
    return fallback;
  }

  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : fallback;
};
