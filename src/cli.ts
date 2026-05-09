#!/usr/bin/env node
import { Command as CliCommand } from "commander";
import { Command as GraphCommand } from "@langchain/langgraph";
import { randomUUID } from "node:crypto";
import { graph } from "./graph.js";
import { resetThread, threadConfig, getCheckpointer } from "./tools/checkpoints.js";
import type { LogEntry } from "./types.js";

interface RunOptions {
  threadId?: string;
  quiet?: boolean;
}

interface ResumeOptions {
  threadId: string;
  answer?: string;
  quiet?: boolean;
}

interface InspectOptions {
  threadId: string;
  json?: boolean;
}

const program = new CliCommand();

program
  .name("coding-agent")
  .description("LangGraph.js supervisor/worker coding-agent orchestration CLI")
  .version("0.1.0");

program
  .command("run")
  .argument("<requirement>", "User coding requirement")
  .option("--thread-id <threadId>", "Use a specific thread_id instead of generating one")
  .option("--quiet", "Suppress progress logs")
  .action(async (requirement: string, options: RunOptions) => {
    const threadId = options.threadId ?? randomUUID();
    const runId = randomUUID();
    const result = await runGraphWithProgress(
      {
        run_id: runId,
        thread_id: threadId,
        user_requirement: requirement,
      },
      threadConfig(threadId),
      { quiet: options.quiet },
    );
    printRunResult(threadId, result);
  });

program
  .command("resume")
  .requiredOption("--thread-id <threadId>", "Thread ID to resume")
  .option("--answer <answer>", "Answer for a human-in-the-loop blocking question")
  .option("--quiet", "Suppress progress logs")
  .action(async (options: ResumeOptions) => {
    const input =
      options.answer === undefined
        ? null
        : new GraphCommand({ resume: parseAnswer(options.answer) });
    const result = await runGraphWithProgress(input, threadConfig(options.threadId), {
      quiet: options.quiet,
    });
    printRunResult(options.threadId, result);
  });

program
  .command("inspect")
  .requiredOption("--thread-id <threadId>", "Thread ID to inspect")
  .option("--json", "Print the full checkpoint tuple as JSON")
  .action(async (options: InspectOptions) => {
    const config = threadConfig(options.threadId);
    const state =
      typeof (graph as unknown as { getState?: unknown }).getState === "function"
        ? await (graph as unknown as { getState: (config: unknown) => Promise<unknown> }).getState(
            config,
          )
        : undefined;
    const tuple = await getCheckpointer().getTuple(config);
    if (options.json) {
      console.log(JSON.stringify({ state, checkpoint: tuple }, null, 2));
      return;
    }
    const values = extractValues(state, tuple);
    console.log(`thread_id: ${options.threadId}`);
    console.log(`run_id: ${values.run_id ?? "(unknown)"}`);
    console.log(`requirement: ${values.user_requirement ?? ""}`);
    console.log(`summary: ${values.requirement_summary ?? ""}`);
    console.log(`current_task_index: ${values.current_task_index ?? 0}`);
    console.log(`tasks: ${(values.task_list ?? []).length}`);
    console.log(`worker_results: ${(values.worker_results ?? []).length}`);
    console.log(`review_results: ${(values.review_results ?? []).length}`);
    console.log(`errors: ${(values.errors ?? []).length}`);
    if (values.final_report) {
      console.log("\nfinal_report:");
      console.log(values.final_report);
    }
  });

program
  .command("reset")
  .requiredOption("--thread-id <threadId>", "Thread ID to delete")
  .action(async (options: { threadId: string }) => {
    await resetThread(options.threadId);
    console.log(`Deleted checkpoints for thread_id=${options.threadId}`);
  });

await program.parseAsync(process.argv);

async function runGraphWithProgress(
  input: unknown,
  config: ReturnType<typeof threadConfig>,
  options: { quiet?: boolean },
): Promise<Record<string, unknown>> {
  let result: Record<string, unknown> = {};
  let printedLogCount = 0;
  if (!options.quiet) {
    console.error(
      formatCliLog("Graph execution started.", {
        thread: config.configurable.thread_id,
      }),
    );
  }

  try {
    const stream = await graph.stream(input as never, {
      ...config,
      streamMode: "values",
    } as never);

    for await (const chunk of stream as AsyncIterable<unknown>) {
      const values = extractStreamValues(chunk);
      if (!isRecord(values)) {
        continue;
      }
      result = values;
      if (!options.quiet) {
        printedLogCount = printNewLogs(values.logs, printedLogCount);
      }
    }
  } catch (error) {
    if (!options.quiet) {
      console.error(formatCliLog("Graph execution failed.", { error: errorMessage(error) }));
    }
    throw error;
  }

  if (!options.quiet) {
    console.error(
      formatCliLog("Graph execution finished.", {
        thread: config.configurable.thread_id,
      }),
    );
  }

  return result;
}

function extractStreamValues(chunk: unknown): unknown {
  if (Array.isArray(chunk) && chunk[0] === "values") {
    return chunk[1];
  }
  return chunk;
}

function printNewLogs(logs: unknown, alreadyPrinted: number): number {
  if (!Array.isArray(logs)) {
    return alreadyPrinted;
  }

  for (const entry of logs.slice(alreadyPrinted)) {
    if (isLogEntry(entry)) {
      console.error(formatLogEntry(entry));
    }
  }
  return logs.length;
}

function formatLogEntry(entry: LogEntry): string {
  const timestamp = entry.at || new Date().toISOString();
  return `[${timestamp}] ${entry.node}: ${entry.message}${formatLogData(entry.data)}`;
}

function formatCliLog(message: string, data?: Record<string, unknown>): string {
  return `[${new Date().toISOString()}] cli: ${message}${formatLogData(data)}`;
}

function formatLogData(data: unknown): string {
  if (!isRecord(data)) {
    return "";
  }

  const parts: string[] = [];
  addPart(parts, "fallback", data.usedFallback);
  addPart(parts, "task", data.taskId);
  addPart(parts, "attempt", data.attempt);
  addPart(parts, "attempts", data.attempts);
  addPart(parts, "maxAttempts", data.maxWorkerAttempts);
  addPart(parts, "executor", data.executor);
  addPart(parts, "status", data.status);
  addPart(parts, "tasks", data.taskCount);
  addPart(parts, "missing", data.missingTaskCount);
  addPart(parts, "project", data.projectType);
  addListPart(parts, "languages", data.languages);
  addListPart(parts, "selected", data.selectedFiles);
  addPart(parts, "gitDiff", data.includeGitDiff);
  addListPart(parts, "modified", data.modifiedFiles);
  addListPart(parts, "tests", data.testCommands);
  addListPart(parts, "testResults", data.testResults);
  addPart(parts, "nextIndex", data.current_task_index);
  addPart(parts, "memoryRule", data.createdMemoryRule);

  return parts.length > 0 ? ` (${parts.join("; ")})` : "";
}

function addPart(parts: string[], key: string, value: unknown): void {
  if (value === undefined || value === null || value === "") {
    return;
  }
  parts.push(`${key}=${String(value)}`);
}

function addListPart(parts: string[], key: string, value: unknown): void {
  if (!Array.isArray(value) || value.length === 0) {
    return;
  }
  const preview = value.slice(0, 5).map((item) => {
    if (isRecord(item) && "command" in item) {
      const exitCode = item.exitCode ?? "unknown";
      const timedOut = item.timedOut ? ",timeout" : "";
      return `${String(item.command)}:${String(exitCode)}${timedOut}`;
    }
    return String(item);
  });
  const suffix = value.length > preview.length ? `,+${value.length - preview.length}` : "";
  parts.push(`${key}=${preview.join(",")}${suffix}`);
}

function isLogEntry(value: unknown): value is LogEntry {
  return (
    isRecord(value) &&
    typeof value.at === "string" &&
    typeof value.node === "string" &&
    typeof value.message === "string"
  );
}

function isRecord(value: unknown): value is Record<string, any> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function printRunResult(threadId: string, result: Record<string, unknown>): void {
  console.log(`thread_id: ${threadId}`);
  const interrupts = result.__interrupt__;
  if (Array.isArray(interrupts) && interrupts.length > 0) {
    console.log("status: interrupted");
    console.log(JSON.stringify(interrupts, null, 2));
    console.log(`resume: coding-agent resume --thread-id ${threadId} --answer "<answer>"`);
    return;
  }
  console.log("status: completed");
  if (typeof result.final_report === "string" && result.final_report.length > 0) {
    console.log("\nfinal_report:");
    console.log(result.final_report);
  } else {
    console.log(JSON.stringify(result, null, 2));
  }
}

function parseAnswer(answer: string): unknown {
  try {
    return JSON.parse(answer);
  } catch {
    return answer;
  }
}

function extractValues(state: unknown, tuple: unknown): Record<string, any> {
  if (state && typeof state === "object" && "values" in state) {
    return (state as { values: Record<string, any> }).values;
  }
  if (tuple && typeof tuple === "object" && "checkpoint" in tuple) {
    const checkpoint = (tuple as { checkpoint?: { channel_values?: Record<string, any> } })
      .checkpoint;
    return checkpoint?.channel_values ?? {};
  }
  return {};
}
