export type TaskStatus = "pending" | "running" | "passed" | "failed";

export type ReviewStatus = "approved" | "rejected";

export type AgentRole = "supervisor" | "worker";

export interface EvidenceFile {
  path: string;
  content: string;
}

export interface RawCodeContext {
  structure: string[];
  selectedFiles: EvidenceFile[];
  gitDiff: string;
}

export interface ContextFileSelection {
  filePaths: string[];
  includeGitDiff: boolean;
  rationale: string;
}

export interface CodeContextSummary {
  projectType: string;
  languages: string[];
  packageManager?: string;
  structure: string[];
  projectRules: string[];
  commands: {
    typecheck?: string;
    test?: string;
    build?: string;
    lint?: string;
  };
  entryFiles: string[];
  relevantModules: string[];
  gitDiff: string;
}

export interface CodingTask {
  id: string;
  title: string;
  objective: string;
  allowedFiles: string[];
  forbiddenFiles: string[];
  context: string;
  acceptanceCriteria: string[];
  recommendedTestCommands: string[];
  status: TaskStatus;
  attempts: number;
  supervisorGuidance?: string;
}

export interface FilePatch {
  path: string;
  content: string;
}

export interface WorkerPlan {
  explanation: string;
  filePatches: FilePatch[];
  testCommands: string[];
  risks: string[];
  needsSupervisor: boolean;
}

export interface CommandResult {
  command: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export interface WorkerResult {
  taskId: string;
  executor?: AgentRole;
  status: "completed" | "error";
  modifiedFiles: string[];
  implementationNotes: string;
  testCommands: string[];
  testResults: CommandResult[];
  risks: string[];
  needsSupervisor: boolean;
  error?: string;
  attempt: number;
  completedAt: string;
}

export interface ReviewResult {
  taskId: string;
  status: ReviewStatus;
  checks: {
    objectiveCompleted: boolean;
    allowedScopeOnly: boolean;
    interfaceSafe: boolean;
    typeSafe: boolean;
    errorsHandled: boolean;
    noTemporaryCode: boolean;
    testsAdequate: boolean;
    noUnrelatedRefactor: boolean;
  };
  summary: string;
  requiredFixes: string[];
  reviewedAt: string;
}

export interface MemoryRule {
  rule_id: string;
  title: string;
  reason: string;
  scope: string;
  instruction: string;
  examples: string[];
  created_at: string;
}

export interface MemoryRuleDecision {
  shouldCreate: boolean;
  rule?: MemoryRule;
  guidance: string;
  reason: string;
}

export interface AgentError {
  node: string;
  taskId?: string;
  message: string;
  stack?: string;
  occurredAt: string;
}

export interface LogEntry {
  at: string;
  node: string;
  message: string;
  data?: unknown;
}

export interface CodingAgentState {
  run_id: string;
  thread_id: string;
  user_requirement: string;
  requirement_summary: string;
  assumptions: string[];
  questions: string[];
  human_responses: string[];
  code_context_summary: CodeContextSummary;
  task_list: CodingTask[];
  current_task_index: number;
  worker_results: WorkerResult[];
  review_results: ReviewResult[];
  memory_rules: MemoryRule[];
  errors: AgentError[];
  final_report: string;
  logs: LogEntry[];
}

export interface ModelResponse<T> {
  value: T;
  raw: string;
  usedFallback: boolean;
}
