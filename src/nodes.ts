import { interrupt } from "@langchain/langgraph";
import { randomUUID } from "node:crypto";
import { getConfig } from "./config.js";
import { ModelRouter } from "./agents/modelRouter.js";
import { appendLog, recordError, type CodingAgentGraphState, type CodingAgentGraphUpdate } from "./state.js";
import type { CodingTask, ReviewResult, WorkerResult } from "./types.js";
import { Workspace } from "./tools/workspace.js";

const config = getConfig();
const workspace = new Workspace(config.workspaceRoot, config.commandTimeoutMs);
const models = new ModelRouter(config);

export const collectCodeContext = async (
  state: CodingAgentGraphState,
): Promise<CodingAgentGraphUpdate> => {
  const runId = state.run_id || randomUUID();
  const threadId = state.thread_id || runId;
  const structure = await workspace.listStructure();
  const selection = await models.selectContextFiles({
    requirement: state.user_requirement,
    structure,
  });
  const rawContext = await workspace.collectRawContext({
    structure,
    filePaths: selection.value.filePaths,
    includeGitDiff: selection.value.includeGitDiff,
  });
  const response = await models.summarizeCodeContext({
    requirement: state.user_requirement,
    rawContext,
  });
  const context = response.value;
  return {
    run_id: runId,
    thread_id: threadId,
    code_context_summary: context,
    logs: appendLog(state, "collect_code_context", "Supervisor summarized workspace context.", {
      fileSelectionUsedFallback: selection.usedFallback,
      usedFallback: response.usedFallback,
      selectedFiles: selection.value.filePaths,
      includeGitDiff: selection.value.includeGitDiff,
      projectType: context.projectType,
      languages: context.languages,
    }),
  };
};

export const understandRequirement = async (
  state: CodingAgentGraphState,
): Promise<CodingAgentGraphUpdate> => {
  const response = await models.analyzeRequirement({
    requirement: state.user_requirement,
    context: state.code_context_summary,
    humanResponses: state.human_responses,
  });
  return {
    requirement_summary: response.value.requirement_summary,
    assumptions: response.value.assumptions,
    questions: response.value.questions,
    logs: appendLog(state, "understand_requirement", "Requirement understanding completed.", {
      usedFallback: response.usedFallback,
      questions: response.value.questions,
    }),
  };
};

export const askUserIfBlocked = (
  state: CodingAgentGraphState,
): CodingAgentGraphUpdate => {
  if (state.questions.length === 0) {
    return {
      logs: appendLog(state, "ask_user_if_blocked", "No blocking questions."),
    };
  }

  const answer = interrupt({
    type: "blocking_questions",
    run_id: state.run_id,
    thread_id: state.thread_id,
    questions: state.questions,
    requirement_summary: state.requirement_summary,
    assumptions: state.assumptions,
  });

  return {
    questions: [],
    human_responses: [...state.human_responses, JSON.stringify(answer)],
    logs: appendLog(state, "ask_user_if_blocked", "Received user answer and resumed.", {
      answer,
    }),
  };
};

export const splitTasks = async (
  state: CodingAgentGraphState,
): Promise<CodingAgentGraphUpdate> => {
  if (state.task_list.length > 0) {
    return {
      logs: appendLog(state, "split_tasks", "Existing task list found; skipped re-splitting."),
    };
  }

  const response = await models.splitTasks({
    requirement: state.user_requirement,
    summary: state.requirement_summary,
    assumptions: state.assumptions,
    context: state.code_context_summary,
  });
  const tasks = response.value.tasks.map((task, index) => normalizeTask(task, index));
  return {
    task_list: tasks,
    current_task_index: 0,
    logs: appendLog(state, "split_tasks", "Task breakdown completed.", {
      usedFallback: response.usedFallback,
      taskCount: tasks.length,
    }),
  };
};

export const workerTaskStart = (
  state: CodingAgentGraphState,
): CodingAgentGraphUpdate => {
  const task = state.task_list[state.current_task_index];
  if (!task) {
    return {
      logs: appendLog(state, "worker_task_start", "No remaining Worker task."),
    };
  }

  const updated = updateTask(state.task_list, task.id, {
    status: "running",
    attempts: task.attempts + 1,
  });

  return {
    task_list: updated,
    logs: appendLog(state, "worker_task_start", "Worker task started.", {
      taskId: task.id,
      attempt: task.attempts + 1,
    }),
  };
};

export const workerExecute = async (
  state: CodingAgentGraphState,
): Promise<CodingAgentGraphUpdate> => {
  const task = state.task_list[state.current_task_index];
  if (!task) {
    return {};
  }

  try {
    const response = await models.planWorkerTask({
      task,
      context: state.code_context_summary,
      memoryRules: state.memory_rules,
      previousResults: state.worker_results.filter((item) => item.taskId === task.id),
    });
    const modifiedFiles = await workspace.applyFilePatches(
      response.value.filePatches,
      task.allowedFiles,
      task.forbiddenFiles,
    );
    const testCommands =
      response.value.testCommands.length > 0
        ? response.value.testCommands
        : task.recommendedTestCommands;
    const testResults = await workspace.runCommands(testCommands);
    const failedTest = testResults.find((item) => item.exitCode !== 0 || item.timedOut);
    const result: WorkerResult = {
      taskId: task.id,
      executor: "worker",
      status: failedTest ? "error" : "completed",
      modifiedFiles,
      implementationNotes: response.value.explanation,
      testCommands,
      testResults,
      risks: response.value.risks,
      needsSupervisor: response.value.needsSupervisor,
      error: failedTest?.stderr,
      attempt: task.attempts,
      completedAt: new Date().toISOString(),
    };

    return {
      worker_results: [...state.worker_results, result],
      task_list: updateTask(state.task_list, task.id, {
        status: result.status === "completed" ? "passed" : "failed",
      }),
      logs: appendLog(state, "worker_execute", "Worker task completed.", {
        taskId: task.id,
        executor: "worker",
        status: result.status,
        usedFallback: response.usedFallback,
        modifiedFiles,
        testCommands,
        testResults: testResults.map((item) => ({
          command: item.command,
          exitCode: item.exitCode,
          timedOut: item.timedOut,
        })),
      }),
    };
  } catch (error) {
    const recorded = recordError("worker_execute", error, task.id);
    const result: WorkerResult = {
      taskId: task.id,
      executor: "worker",
      status: "error",
      modifiedFiles: [],
      implementationNotes: "Worker failed before producing a valid implementation.",
      testCommands: task.recommendedTestCommands,
      testResults: [],
      risks: ["Supervisor intervention required."],
      needsSupervisor: true,
      error: recorded.message,
      attempt: task.attempts,
      completedAt: new Date().toISOString(),
    };
    return {
      errors: [...state.errors, recorded],
      worker_results: [...state.worker_results, result],
      task_list: updateTask(state.task_list, task.id, { status: "failed" }),
      logs: appendLog(state, "worker_execute", "Worker errored.", recorded),
    };
  }
};

export const supervisorExecute = async (
  state: CodingAgentGraphState,
): Promise<CodingAgentGraphUpdate> => {
  const task = state.task_list[state.current_task_index];
  if (!task) {
    return {};
  }

  try {
    const response = await models.planSupervisorTakeoverTask({
      task,
      context: state.code_context_summary,
      memoryRules: state.memory_rules,
      previousResults: state.worker_results.filter((item) => item.taskId === task.id),
      reviewResults: state.review_results.filter((item) => item.taskId === task.id),
      maxWorkerAttempts: config.maxWorkerAttempts,
    });
    const modifiedFiles = await workspace.applyFilePatches(
      response.value.filePatches,
      task.allowedFiles,
      task.forbiddenFiles,
    );
    const testCommands =
      response.value.testCommands.length > 0
        ? response.value.testCommands
        : task.recommendedTestCommands;
    const testResults = await workspace.runCommands(testCommands);
    const failedTest = testResults.find((item) => item.exitCode !== 0 || item.timedOut);
    const result: WorkerResult = {
      taskId: task.id,
      executor: "supervisor",
      status: failedTest ? "error" : "completed",
      modifiedFiles,
      implementationNotes: response.value.explanation,
      testCommands,
      testResults,
      risks: response.value.risks,
      needsSupervisor: response.value.needsSupervisor,
      error: failedTest?.stderr,
      attempt: task.attempts,
      completedAt: new Date().toISOString(),
    };

    return {
      worker_results: [...state.worker_results, result],
      task_list: updateTask(state.task_list, task.id, {
        status: result.status === "completed" ? "passed" : "failed",
      }),
      logs: appendLog(state, "supervisor_execute", "Supervisor took over Worker task.", {
        taskId: task.id,
        executor: "supervisor",
        status: result.status,
        usedFallback: response.usedFallback,
        attempts: task.attempts,
        maxWorkerAttempts: config.maxWorkerAttempts,
        modifiedFiles,
        testCommands,
        testResults: testResults.map((item) => ({
          command: item.command,
          exitCode: item.exitCode,
          timedOut: item.timedOut,
        })),
      }),
    };
  } catch (error) {
    const recorded = recordError("supervisor_execute", error, task.id);
    const result: WorkerResult = {
      taskId: task.id,
      executor: "supervisor",
      status: "error",
      modifiedFiles: [],
      implementationNotes: "Supervisor takeover failed before producing a valid implementation.",
      testCommands: task.recommendedTestCommands,
      testResults: [],
      risks: ["Manual intervention may be required."],
      needsSupervisor: true,
      error: recorded.message,
      attempt: task.attempts,
      completedAt: new Date().toISOString(),
    };
    return {
      errors: [...state.errors, recorded],
      worker_results: [...state.worker_results, result],
      task_list: updateTask(state.task_list, task.id, { status: "failed" }),
      logs: appendLog(state, "supervisor_execute", "Supervisor takeover errored.", recorded),
    };
  }
};

export const handleWorkerError = async (
  state: CodingAgentGraphState,
): Promise<CodingAgentGraphUpdate> => {
  const task = state.task_list[state.current_task_index];
  const latest = latestWorkerResult(state);
  if (!task || !latest) {
    return {};
  }

  const decision = await models.decideMemoryRule({
    task,
    errorMessage: latest.error ?? "Unknown Worker error",
    workerResults: state.worker_results,
    existingMemoryRules: state.memory_rules,
  });
  const rule = decision.value.shouldCreate ? decision.value.rule : undefined;
  const guidance = [
    task.supervisorGuidance,
    `Previous Worker attempt failed: ${latest.error ?? "unknown error"}`,
    decision.value.guidance,
  ]
    .filter(Boolean)
    .join("\n");

  return {
    memory_rules: rule ? [...state.memory_rules, rule] : state.memory_rules,
    task_list: updateTask(state.task_list, task.id, {
      supervisorGuidance: guidance,
      status: "pending",
    }),
    logs: appendLog(state, "handle_worker_error", "Supervisor analyzed Worker error.", {
      taskId: task.id,
      createdMemoryRule: Boolean(rule),
      usedFallback: decision.usedFallback,
      reason: decision.value.reason,
    }),
  };
};

export const reviewTask = async (
  state: CodingAgentGraphState,
): Promise<CodingAgentGraphUpdate> => {
  const task = state.task_list[state.current_task_index];
  const result = latestWorkerResult(state);
  if (!task || !result) {
    return {};
  }

  const diff = await workspace.diffForFiles(result.modifiedFiles);
  const response = await models.reviewWorkerResult({ task, result, diff });
  const review = normalizeReview(response.value, task.id);
  return {
    review_results: [...state.review_results, review],
    task_list: updateTask(state.task_list, task.id, {
      status: review.status === "approved" ? "passed" : "failed",
      supervisorGuidance:
        review.status === "approved" ? task.supervisorGuidance : review.requiredFixes.join("\n"),
    }),
    logs: appendLog(state, "review_task", "Supervisor review completed.", {
      taskId: task.id,
      status: review.status,
      usedFallback: response.usedFallback,
    }),
  };
};

export const handleReviewFailure = (
  state: CodingAgentGraphState,
): CodingAgentGraphUpdate => {
  const task = state.task_list[state.current_task_index];
  const latest = latestReviewResult(state);
  if (!task || !latest) {
    return {};
  }

  return {
    task_list: updateTask(state.task_list, task.id, {
      status: "pending",
      supervisorGuidance: latest.requiredFixes.join("\n"),
    }),
    logs: appendLog(state, "handle_review_failure", "Review rejected task; Worker will retry.", {
      taskId: task.id,
      fixes: latest.requiredFixes,
    }),
  };
};

export const advanceTask = (
  state: CodingAgentGraphState,
): CodingAgentGraphUpdate => ({
  current_task_index: state.current_task_index + 1,
  logs: appendLog(state, "advance_task", "Advanced to next task.", {
    current_task_index: state.current_task_index + 1,
  }),
});

export const finalCheck = async (
  state: CodingAgentGraphState,
): Promise<CodingAgentGraphUpdate> => {
  const response = await models.finalAssessment({
    requirement: state.user_requirement,
    tasks: state.task_list,
    workerResults: state.worker_results,
    reviewResults: state.review_results,
    context: state.code_context_summary,
  });
  const missingTasks = response.value.missing_tasks.map((task, index) =>
    normalizeTask(task, state.task_list.length + index),
  );
  return {
    final_report: response.value.final_report,
    task_list: [...state.task_list, ...missingTasks],
    logs: appendLog(state, "final_check", "Final Supervisor check completed.", {
      usedFallback: response.usedFallback,
      missingTaskCount: missingTasks.length,
    }),
  };
};

export const finalDelivery = (
  state: CodingAgentGraphState,
): CodingAgentGraphUpdate => ({
  final_report: state.final_report || "Run completed.",
  logs: appendLog(state, "final_delivery", "Final delivery completed."),
});

export const routeAfterTaskStart = (state: CodingAgentGraphState): string => {
  const task = state.task_list[state.current_task_index];
  if (!task) {
    return "final_check";
  }
  if (task.attempts >= config.maxWorkerAttempts && task.status === "failed") {
    return "supervisor_execute";
  }
  return "worker_execute";
};

export const routeAfterWorker = (state: CodingAgentGraphState): string => {
  const result = latestWorkerResult(state);
  return result?.status === "error" ? "handle_worker_error" : "review_task";
};

export const routeAfterWorkerError = (state: CodingAgentGraphState): string => {
  const task = state.task_list[state.current_task_index];
  if (!task) {
    return "advance_task";
  }
  if (task.attempts >= config.maxWorkerAttempts) {
    return "supervisor_execute";
  }
  return "worker_task_start";
};

export const routeAfterReview = (state: CodingAgentGraphState): string => {
  const review = latestReviewResult(state);
  const result = latestWorkerResult(state);
  if (review?.status !== "approved" && result?.executor === "supervisor") {
    return "advance_task";
  }
  return review?.status === "approved" ? "advance_task" : "handle_review_failure";
};

export const routeAfterReviewFailure = (state: CodingAgentGraphState): string => {
  const task = state.task_list[state.current_task_index];
  if (!task) {
    return "advance_task";
  }
  if (task.attempts >= config.maxWorkerAttempts) {
    return "supervisor_execute";
  }
  return "worker_task_start";
};

export const routeAfterSupervisor = (state: CodingAgentGraphState): string => {
  const result = latestWorkerResult(state);
  return result?.status === "completed" ? "review_task" : "advance_task";
};

export const routeAfterFinalCheck = (state: CodingAgentGraphState): string =>
  state.current_task_index < state.task_list.length ? "worker_task_start" : "final_delivery";

const latestWorkerResult = (state: CodingAgentGraphState): WorkerResult | undefined =>
  [...state.worker_results].reverse().find((item) => {
    const task = state.task_list[state.current_task_index];
    return task ? item.taskId === task.id : false;
  });

const latestReviewResult = (state: CodingAgentGraphState): ReviewResult | undefined =>
  [...state.review_results].reverse().find((item) => {
    const task = state.task_list[state.current_task_index];
    return task ? item.taskId === task.id : false;
  });

const updateTask = (
  tasks: CodingTask[],
  taskId: string,
  patch: Partial<CodingTask>,
): CodingTask[] =>
  tasks.map((task) => (task.id === taskId ? { ...task, ...patch } : task));

const normalizeTask = (task: CodingTask, index: number): CodingTask => ({
  ...task,
  id: task.id || `task-${index + 1}`,
  allowedFiles: task.allowedFiles?.length ? task.allowedFiles : ["*"],
  forbiddenFiles: task.forbiddenFiles ?? [],
  acceptanceCriteria: task.acceptanceCriteria ?? [],
  recommendedTestCommands: task.recommendedTestCommands ?? [],
  status: "pending",
  attempts: Number(task.attempts ?? 0),
});

const normalizeReview = (review: ReviewResult, taskId: string): ReviewResult => ({
  ...review,
  taskId,
  status: review.status === "approved" ? "approved" : "rejected",
  requiredFixes: review.requiredFixes ?? [],
  reviewedAt: review.reviewedAt || new Date().toISOString(),
});
