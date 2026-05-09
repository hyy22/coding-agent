import { END, START, StateGraph } from "@langchain/langgraph";
import {
  advanceTask,
  askUserIfBlocked,
  collectCodeContext,
  finalCheck,
  finalDelivery,
  handleReviewFailure,
  handleWorkerError,
  reviewTask,
  routeAfterFinalCheck,
  routeAfterReview,
  routeAfterReviewFailure,
  routeAfterSupervisor,
  routeAfterTaskStart,
  routeAfterWorker,
  routeAfterWorkerError,
  splitTasks,
  supervisorExecute,
  understandRequirement,
  workerExecute,
  workerTaskStart,
} from "./nodes.js";
import { CodingAgentAnnotation } from "./state.js";
import { getCheckpointer } from "./tools/checkpoints.js";

const workflow = new StateGraph(CodingAgentAnnotation)
  .addNode("collect_code_context", collectCodeContext)
  .addNode("understand_requirement", understandRequirement)
  .addNode("ask_user_if_blocked", askUserIfBlocked)
  .addNode("split_tasks", splitTasks)
  .addNode("worker_task_start", workerTaskStart)
  .addNode("worker_execute", workerExecute)
  .addNode("supervisor_execute", supervisorExecute)
  .addNode("handle_worker_error", handleWorkerError)
  .addNode("review_task", reviewTask)
  .addNode("handle_review_failure", handleReviewFailure)
  .addNode("advance_task", advanceTask)
  .addNode("final_check", finalCheck)
  .addNode("final_delivery", finalDelivery)
  .addEdge(START, "collect_code_context")
  .addEdge("collect_code_context", "understand_requirement")
  .addEdge("understand_requirement", "ask_user_if_blocked")
  .addEdge("ask_user_if_blocked", "split_tasks")
  .addEdge("split_tasks", "worker_task_start")
  .addConditionalEdges("worker_task_start", routeAfterTaskStart, {
    worker_execute: "worker_execute",
    final_check: "final_check",
    supervisor_execute: "supervisor_execute",
  })
  .addConditionalEdges("worker_execute", routeAfterWorker, {
    handle_worker_error: "handle_worker_error",
    review_task: "review_task",
  })
  .addConditionalEdges("handle_worker_error", routeAfterWorkerError, {
    worker_task_start: "worker_task_start",
    supervisor_execute: "supervisor_execute",
    advance_task: "advance_task",
  })
  .addConditionalEdges("supervisor_execute", routeAfterSupervisor, {
    review_task: "review_task",
    advance_task: "advance_task",
  })
  .addConditionalEdges("review_task", routeAfterReview, {
    advance_task: "advance_task",
    handle_review_failure: "handle_review_failure",
  })
  .addConditionalEdges("handle_review_failure", routeAfterReviewFailure, {
    worker_task_start: "worker_task_start",
    supervisor_execute: "supervisor_execute",
    advance_task: "advance_task",
  })
  .addEdge("advance_task", "worker_task_start")
  .addConditionalEdges("final_check", routeAfterFinalCheck, {
    worker_task_start: "worker_task_start",
    final_delivery: "final_delivery",
  })
  .addEdge("final_delivery", END);

export const graph = workflow.compile({
  checkpointer: getCheckpointer(),
});
