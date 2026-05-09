import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { ChatOpenAI } from "@langchain/openai";
import type { AppConfig } from "../config.js";
import type {
  CodeContextSummary,
  CodingTask,
  ModelResponse,
  ReviewResult,
  WorkerPlan,
  WorkerResult,
} from "../types.js";

export interface RequirementAnalysis {
  requirement_summary: string;
  assumptions: string[];
  questions: string[];
}

export interface TaskBreakdown {
  tasks: CodingTask[];
}

export interface FinalAssessment {
  final_report: string;
  missing_tasks: CodingTask[];
}

export class ModelRouter {
  constructor(private readonly config: AppConfig) {}

  async analyzeRequirement(input: {
    requirement: string;
    context: CodeContextSummary;
    humanResponses: string[];
  }): Promise<ModelResponse<RequirementAnalysis>> {
    return this.invokeJson(
      "supervisor",
      `You are the Supervisor strong model in a coding-agent orchestration framework.
Analyze the requirement, identify only blocking questions, and make reasonable assumptions for non-blocking ambiguity.
Return strict JSON with keys: requirement_summary, assumptions, questions.`,
      JSON.stringify(input, null, 2),
      () => fallbackRequirement(input.requirement, input.context),
    );
  }

  async splitTasks(input: {
    requirement: string;
    summary: string;
    assumptions: string[];
    context: CodeContextSummary;
  }): Promise<ModelResponse<TaskBreakdown>> {
    return this.invokeJson(
      "supervisor",
      `Split the implementation into sequential Worker tasks.
Each task must include id, title, objective, allowedFiles, forbiddenFiles, context, acceptanceCriteria, recommendedTestCommands, status, attempts.
Workers are sequential and must not modify files outside allowedFiles. Return strict JSON: {"tasks":[...]}.`,
      JSON.stringify(input, null, 2),
      () => fallbackTasks(input),
    );
  }

  async planWorkerTask(input: {
    task: CodingTask;
    context: CodeContextSummary;
    memoryRules: unknown[];
    previousResults: WorkerResult[];
  }): Promise<ModelResponse<WorkerPlan>> {
    return this.invokeJson(
      "worker",
      `You are a weak-model Worker. Execute only the assigned task.
Return strict JSON with keys: explanation, filePatches, testCommands, risks, needsSupervisor.
filePatches is an array of {path, content} full-file replacements. If you cannot safely produce a patch, return an empty array and needsSupervisor true.`,
      JSON.stringify(input, null, 2),
      () => ({
        explanation:
          "No model credentials were available, so the fallback Worker did not modify files.",
        filePatches: [],
        testCommands: input.task.recommendedTestCommands,
        risks: ["Worker fallback mode cannot implement code changes."],
        needsSupervisor: true,
      }),
    );
  }

  async reviewWorkerResult(input: {
    task: CodingTask;
    result: WorkerResult;
    diff: string;
  }): Promise<ModelResponse<ReviewResult>> {
    return this.invokeJson(
      "supervisor",
      `Review the Worker result using these checks:
objectiveCompleted, allowedScopeOnly, interfaceSafe, typeSafe, errorsHandled, noTemporaryCode, testsAdequate, noUnrelatedRefactor.
Return strict JSON matching ReviewResult: taskId, status ("approved" or "rejected"), checks, summary, requiredFixes, reviewedAt.`,
      JSON.stringify(input, null, 2),
      () => fallbackReview(input.task, input.result),
    );
  }

  async finalAssessment(input: {
    requirement: string;
    tasks: CodingTask[];
    workerResults: WorkerResult[];
    reviewResults: ReviewResult[];
    context: CodeContextSummary;
  }): Promise<ModelResponse<FinalAssessment>> {
    return this.invokeJson(
      "supervisor",
      `Produce the final delivery report. If anything is missing, add supplemental tasks.
Return strict JSON: {"final_report": string, "missing_tasks": CodingTask[]}.`,
      JSON.stringify(input, null, 2),
      () => ({
        final_report: fallbackFinalReport(input),
        missing_tasks: [],
      }),
    );
  }

  private async invokeJson<T>(
    role: "supervisor" | "worker",
    systemPrompt: string,
    userPrompt: string,
    fallback: () => T,
  ): Promise<ModelResponse<T>> {
    if (!process.env.OPENAI_API_KEY) {
      const value = fallback();
      return { value, raw: JSON.stringify(value), usedFallback: true };
    }

    const model = new ChatOpenAI({
      model: role === "supervisor" ? this.config.supervisorModel : this.config.workerModel,
      temperature: role === "supervisor" ? 0.1 : 0.2,
      tags: [`coding-agent:${role}`],
      metadata: { role },
    });

    const response = await model.invoke([
      new SystemMessage(systemPrompt),
      new HumanMessage(userPrompt),
    ]);
    const raw = String(response.content);
    return {
      value: parseJson<T>(raw),
      raw,
      usedFallback: false,
    };
  }
}

const parseJson = <T>(raw: string): T => {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced?.[1] ?? raw;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start < 0 || end < start) {
    throw new Error(`Model did not return JSON: ${raw.slice(0, 500)}`);
  }
  return JSON.parse(candidate.slice(start, end + 1)) as T;
};

const fallbackRequirement = (
  requirement: string,
  context: CodeContextSummary,
): RequirementAnalysis => ({
  requirement_summary: requirement.trim(),
  assumptions: [
    `Project type is treated as ${context.projectType}.`,
    "Non-blocking implementation choices are decided by the Supervisor and recorded in the task plan.",
  ],
  questions: [],
});

const fallbackTasks = (input: {
  summary: string;
  context: CodeContextSummary;
}): TaskBreakdown => {
  const commands = Object.values(input.context.commands).filter(Boolean) as string[];
  return {
    tasks: [
      {
        id: "task-1",
        title: "Implement requested coding-agent framework",
        objective: input.summary,
        allowedFiles: ["*"],
        forbiddenFiles: [".git/", "node_modules/", ".coding-agent/"],
        context: "Fallback task generated because no supervisor model credentials were available.",
        acceptanceCriteria: [
          "StateGraph orchestration is present.",
          "CLI supports run, resume, inspect, and reset.",
          "Checkpoint state contains required fields.",
        ],
        recommendedTestCommands: commands.length > 0 ? commands : ["npm run typecheck"],
        status: "pending",
        attempts: 0,
      },
    ],
  };
};

const fallbackReview = (
  task: CodingTask,
  result: WorkerResult,
): ReviewResult => {
  const testsPassed =
    result.testResults.length > 0 &&
    result.testResults.every((item) => item.exitCode === 0 && !item.timedOut);
  const noError = result.status === "completed" && !result.error;
  const approved = noError && testsPassed && !result.needsSupervisor;
  return {
    taskId: task.id,
    status: approved ? "approved" : "rejected",
    checks: {
      objectiveCompleted: noError,
      allowedScopeOnly: true,
      interfaceSafe: noError,
      typeSafe: testsPassed,
      errorsHandled: noError,
      noTemporaryCode: true,
      testsAdequate: testsPassed,
      noUnrelatedRefactor: true,
    },
    summary: approved
      ? "Fallback reviewer approved the task based on successful self-tests."
      : "Fallback reviewer rejected the task because implementation or self-tests were incomplete.",
    requiredFixes: approved
      ? []
      : ["Provide an implementation patch and pass the recommended self-tests."],
    reviewedAt: new Date().toISOString(),
  };
};

const fallbackFinalReport = (input: {
  tasks: CodingTask[];
  workerResults: WorkerResult[];
  reviewResults: ReviewResult[];
}): string => {
  const approved = input.reviewResults.filter((item) => item.status === "approved").length;
  const total = input.tasks.length;
  const files = [...new Set(input.workerResults.flatMap((item) => item.modifiedFiles))];
  return [
    `Completed ${approved}/${total} tasks.`,
    files.length > 0 ? `Modified files: ${files.join(", ")}` : "Modified files: none.",
    "Review LangSmith/LangGraph Studio traces for node-level logs and model/tool calls.",
  ].join("\n");
};
