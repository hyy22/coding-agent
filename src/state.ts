import { Annotation } from "@langchain/langgraph";
import type {
  AgentError,
  CodeContextSummary,
  CodingTask,
  LogEntry,
  MemoryRule,
  ReviewResult,
  WorkerResult,
} from "./types.js";

export const emptyCodeContext = (): CodeContextSummary => ({
  projectType: "unknown",
  languages: [],
  structure: [],
  projectRules: [],
  commands: {},
  entryFiles: [],
  relevantModules: [],
  gitDiff: "",
});

export const CodingAgentAnnotation = Annotation.Root({
  run_id: Annotation<string>({ value: replace, default: () => "" }),
  thread_id: Annotation<string>({ value: replace, default: () => "" }),
  user_requirement: Annotation<string>({ value: replace, default: () => "" }),
  requirement_summary: Annotation<string>({ value: replace, default: () => "" }),
  assumptions: Annotation<string[]>({ value: replace, default: () => [] }),
  questions: Annotation<string[]>({ value: replace, default: () => [] }),
  human_responses: Annotation<string[]>({ value: replace, default: () => [] }),
  code_context_summary: Annotation<CodeContextSummary>({
    value: replace,
    default: emptyCodeContext,
  }),
  task_list: Annotation<CodingTask[]>({ value: replace, default: () => [] }),
  current_task_index: Annotation<number>({ value: replace, default: () => 0 }),
  worker_results: Annotation<WorkerResult[]>({ value: replace, default: () => [] }),
  review_results: Annotation<ReviewResult[]>({ value: replace, default: () => [] }),
  memory_rules: Annotation<MemoryRule[]>({ value: replace, default: () => [] }),
  errors: Annotation<AgentError[]>({ value: replace, default: () => [] }),
  final_report: Annotation<string>({ value: replace, default: () => "" }),
  logs: Annotation<LogEntry[]>({ value: replace, default: () => [] }),
});

export type CodingAgentGraphState = typeof CodingAgentAnnotation.State;
export type CodingAgentGraphUpdate = Partial<CodingAgentGraphState>;

export const log = (
  node: string,
  message: string,
  data?: unknown,
): LogEntry => ({
  at: new Date().toISOString(),
  node,
  message,
  data,
});

export const appendLog = (
  state: CodingAgentGraphState,
  node: string,
  message: string,
  data?: unknown,
): LogEntry[] => [...state.logs, log(node, message, data)];

export const recordError = (
  node: string,
  error: unknown,
  taskId?: string,
): AgentError => {
  const err = error instanceof Error ? error : new Error(String(error));
  return {
    node,
    taskId,
    message: err.message,
    stack: err.stack,
    occurredAt: new Date().toISOString(),
  };
};

function replace<T>(_left: T, right: T): T {
  return right;
}
