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

`run` and `resume` stream progress logs while the graph executes. Each log line
includes the node name, message, and concise metadata such as fallback usage,
task id, attempt count, review status, modified files, and test summaries. Use
`--quiet` to suppress progress logs when only the final result is needed.

- LangGraph Studio configuration in `langgraph.json`.
- Strong/weak model routing through `SUPERVISOR_MODEL` and `WORKER_MODEL`.
- OpenAI-compatible custom endpoint and API key support with separate
  Supervisor and Worker settings.
- Local fallback mode when a role has no configured API key, useful for
  validating graph and CLI wiring without model calls. Fallback mode is
  conservative and does not infer project type, language, or framework.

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

Configuration can live in a user-level file or a project-level file:

- `~/.coding-agent/.env`
- `~/.coding-agent/config.env`
- `./.env`

Project `.env` values override user-level config. Real environment variables
still have the highest priority. You can also point to an extra config file with
`CODING_AGENT_CONFIG=/path/to/file.env`.

Copy `.env.example` to one of those paths and fill in values as needed:

```bash
OPENAI_API_KEY=...
SUPERVISOR_OPENAI_API_KEY=...
WORKER_OPENAI_API_KEY=...
OPENAI_BASE_URL=...
SUPERVISOR_OPENAI_BASE_URL=...
WORKER_OPENAI_BASE_URL=...
# Set to true only when LANGSMITH_API_KEY is configured.
LANGSMITH_TRACING=false
LANGSMITH_API_KEY=...
LANGSMITH_PROJECT=coding-agent
SUPERVISOR_MODEL=gpt-4.1
WORKER_MODEL=gpt-4.1-mini
CODING_AGENT_DB=
CODING_AGENT_WORKSPACE=
CODING_AGENT_RECURSION_LIMIT=250
CODING_AGENT_MAX_ATTEMPTS=2
```

When `CODING_AGENT_DB` is unset, checkpoints are stored at
`~/.coding-agent/checkpoints.sqlite`.

`CODING_AGENT_RECURSION_LIMIT` controls the LangGraph super-step limit for one
run or resume invocation. The default is `250` so sequential multi-task runs and
retry/review loops can finish without hitting LangGraph's default limit of `25`.

`CODING_AGENT_MAX_ATTEMPTS` controls how many failed Worker attempts are allowed
for one task before the Supervisor directly takes over that task. The default is
`2`.

When LangSmith tracing is enabled with a valid `LANGSMITH_API_KEY`, LLM calls,
node execution, tool-like workspace operations, errors, and logs are visible
from LangSmith traces and LangGraph Studio. If tracing is enabled but no
LangSmith API key is configured, the CLI disables tracing automatically.

Project context collection is LLM-directed. The filesystem layer first provides
the directory structure to the Supervisor LLM. The Supervisor chooses which
files to read and whether git diff is needed. The filesystem layer then reads
only those selected files and returns the raw contents. The Supervisor is
responsible for interpreting that evidence into project type, languages, entry
files, related modules, project rules, and recommended commands. The framework
does not assume the project is frontend, backend, Node.js, or TypeScript unless
the Supervisor summary says so.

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
- `logs`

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
  -> supervisor_execute (only after Worker attempt limit is exhausted)
  -> review_task
  -> advance_task
  -> final_check
  -> final_delivery
  -> END
```

Error and rejection branches:

- `worker_execute -> handle_worker_error -> worker_task_start | supervisor_execute`
- `review_task -> handle_review_failure -> worker_task_start | supervisor_execute`

When a Worker cannot complete the same task within
`CODING_AGENT_MAX_ATTEMPTS`, the graph no longer skips the task. It invokes the
Supervisor to produce the implementation directly, runs the selected tests, and
then routes successful takeover output through the normal review gate.

Workers run sequentially. Each Worker receives one task with allowed files,
forbidden files, task context, acceptance criteria, and self-test commands.
The workspace tool refuses path traversal, files outside allowed scope, and
commands with destructive or shell-control syntax.

## Memory Rules

Runtime memory rules are only added to graph state when the Supervisor LLM
decides a Worker failure meets the rule-writing criteria, such as repeated
errors, fixed project constraints, fixed environment limits, or constraints that
will affect later Workers. Each rule includes:

- `rule_id`
- `title`
- `reason`
- `scope`
- `instruction`
- `examples`
- `created_at`

The framework does not write durable memory files by itself.
