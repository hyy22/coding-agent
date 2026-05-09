# Coding Agent Orchestrator

TypeScript + LangGraph.js implementation of a generic coding-agent orchestration
framework: a strong Supervisor model guides a weaker sequential Worker model,
with checkpoints, CLI recovery, review gates, error handling, and LangSmith /
LangGraph Studio observability.

## Features

- LangGraph.js `StateGraph` workflow with explicit supervisor, worker, review,
  error-handling, and delivery nodes.
- SQLite checkpoints keyed by `thread_id`.
- Human-in-the-loop blocking questions via LangGraph `interrupt()`.
- CLI:

```bash
coding-agent run "用户需求"
coding-agent resume --thread-id xxx
coding-agent resume --thread-id xxx --answer "用户答复"
coding-agent inspect --thread-id xxx
coding-agent reset --thread-id xxx
```

- LangGraph Studio configuration in `langgraph.json`.
- Strong/weak model routing through `SUPERVISOR_MODEL` and `WORKER_MODEL`.
- Local fallback mode when `OPENAI_API_KEY` is not set, useful for validating
  graph and CLI wiring without model calls.

## Quick Start

```bash
npm install
npm run build
npm link
coding-agent run "在当前项目中添加一个健康检查命令"
```

For direct development:

```bash
npm run dev -- run "用户需求"
npm run dev -- inspect --thread-id xxx
```

## Environment

Copy `.env.example` to `.env` and fill in values as needed:

```bash
OPENAI_API_KEY=...
LANGSMITH_TRACING=true
LANGSMITH_API_KEY=...
LANGSMITH_PROJECT=coding-agent
SUPERVISOR_MODEL=gpt-4.1
WORKER_MODEL=gpt-4.1-mini
CODING_AGENT_DB=.coding-agent/checkpoints.sqlite
CODING_AGENT_WORKSPACE=.
```

When LangSmith tracing is enabled, LLM calls, node execution, tool-like
workspace operations, errors, and logs are visible from LangSmith traces and
LangGraph Studio.

## LangGraph Studio

Run the local LangGraph development server:

```bash
npm run studio
```

The `langgraph.json` file exports the compiled graph as:

```json
{
  "graphs": {
    "coding_agent": "./src/graph.ts:graph"
  }
}
```

## Checkpoint State

The graph state contains the required resumable fields:

- `run_id`
- `thread_id`
- `user_requirement`
- `requirement_summary`
- `assumptions`
- `questions`
- `code_context_summary`
- `task_list`
- `current_task_index`
- `worker_results`
- `review_results`
- `memory_rules`
- `errors`
- `final_report`

LangGraph writes checkpoints at every super-step. The graph uses separate nodes
for requirement understanding, user interruption, task splitting, Worker start,
Worker completion, error handling, review, final check, and delivery so those
boundaries are independently recoverable.

## Architecture

```text
START
  -> collect_code_context
  -> understand_requirement
  -> ask_user_if_blocked
  -> split_tasks
  -> worker_task_start
  -> worker_execute
  -> review_task
  -> advance_task
  -> final_check
  -> final_delivery
  -> END
```

Error and rejection branches:

- `worker_execute -> handle_worker_error -> worker_task_start | advance_task`
- `review_task -> handle_review_failure -> worker_task_start | advance_task`

Workers run sequentially. Each Worker receives one task with allowed files,
forbidden files, task context, acceptance criteria, and self-test commands.
The workspace tool refuses path traversal, files outside allowed scope, and
commands with destructive or shell-control syntax.

## Memory Rules

Runtime memory rules are only added to graph state when a Worker failure repeats
or is likely to affect later Workers. Each rule includes:

- `rule_id`
- `title`
- `reason`
- `scope`
- `instruction`
- `examples`
- `created_at`

The framework does not write durable memory files by itself.
