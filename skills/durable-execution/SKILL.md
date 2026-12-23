---
name: durable-execution
description: Run authorized file, process, and independent worker-batch tasks through Navish Commander; recover known work after an interrupted tool response.
---

The chat client supplies reasoning, planning and code generation. Commander supplies deterministic execution and durable state. Do not invoke Codex CLI, Claude Code, Work or model APIs through Commander workers as a fallback. The removed rc.1 repository-job executor is not available.

Use Commander when the user requests execution on a configured machine. Without `device`, work runs on `local`, the machine hosting the MCP server. For any other machine, get the exact ID from `commander_devices`. Do not infer a remote target from list order.

Before a mutation, choose a stable call ID. A process uses it as its session ID unless you give another one; a batch needs a batch ID. Keep the same intent and identity through a lost response. Inspect `commander_receipt`, `commander_process_output`, or `commander_collect_batch` to recover known work. An uncertain outcome does not authorize a replacement mutation.

Use absolute or `~` paths and explicit working directories. Parallel workers that edit files need separate working directories or a proven non-overlapping scope. Supply expected artifact hashes when outputs are known. Commander's workers execute the commands you provide; they are not automatically language-model agents, and this plugin supplies no model credentials or paid capacity.

Prefer one call to two. `commander_start_process` needs only `callId` and `command`, waits for the end of a short command (`wait_ms`, 15 s by default) and returns its exit code and output. For longer work, one `commander_process_output` call waits up to 20 s for the exit; use `pattern` to wait for a line such as "server ready", and `filter` to get only matching lines. Put related commands in one command line. Send several edits of one file together in `edits`, and read several files, or parts of them, with `commander_read_multiple_files`. The transport is chosen for you: ordinary commands get pipes and no input, terminal programs such as a REPL get a terminal. Set `transport` only to override this.

Results are text: the first line is a small JSON header (state, exitCode, sessionId, nextOffset), then the raw output. Colour codes and progress-bar redraws are removed. A command that ends with a non-zero exit code is a completed call with that `exitCode`, not a tool error.

Distinguish a completed observation from a completed task. Check `operationState`, all exit codes, and expected output or artifacts. Report unknown, failed, running, and completed states accurately. Cancel only when authorized. Do not run unrelated jobs, modify permissions, install services, send messages, or spend money merely because the execution tools are available.

This local MCP server runs with its operating-system account permissions. It is not a sandbox. Existing scientific admission, ownership, protected-data and cost constraints still apply. Do not put credentials in shell commands, tool arguments, receipts intended for sharing, or published evidence.

To operate a Mac app or a web page in it, use `commander_computer_act` with all the steps you can foresee in one call; name targets as they are written on the screen and prefer `set` to click and type. Read an unknown app once with `commander_computer_look`. For the same work on many records use `each` with a list or a file, not one call per record; if the state is `running`, call again with `run`. After an interruption use `resume` and check the record that is reported as uncertain. Save a task that will come again as a flow.
