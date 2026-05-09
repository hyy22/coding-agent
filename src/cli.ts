#!/usr/bin/env node
import "dotenv/config";
import { Command as CliCommand } from "commander";
import { Command as GraphCommand } from "@langchain/langgraph";
import { randomUUID } from "node:crypto";
import { graph } from "./graph.js";
import { resetThread, threadConfig, getCheckpointer } from "./tools/checkpoints.js";

interface RunOptions {
  threadId?: string;
}

interface ResumeOptions {
  threadId: string;
  answer?: string;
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
  .action(async (requirement: string, options: RunOptions) => {
    const threadId = options.threadId ?? randomUUID();
    const runId = randomUUID();
    const result = await graph.invoke(
      {
        run_id: runId,
        thread_id: threadId,
        user_requirement: requirement,
      },
      threadConfig(threadId),
    );
    printRunResult(threadId, result);
  });

program
  .command("resume")
  .requiredOption("--thread-id <threadId>", "Thread ID to resume")
  .option("--answer <answer>", "Answer for a human-in-the-loop blocking question")
  .action(async (options: ResumeOptions) => {
    const input =
      options.answer === undefined
        ? null
        : new GraphCommand({ resume: parseAnswer(options.answer) });
    const result = await graph.invoke(input as never, threadConfig(options.threadId));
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
