# Runtime 1.10.0-rc.15 / personal connector 0.8.12 candidate: the compute form no longer asks agents to guess

- `per_gpu` is best left out: Switchyard now measures with how many runs on one GPU a program finishes the most work. The old text asked agents to choose a number, and most chose one that was too low.
- `minutes`: after a few finished runs their real time is used, so the same kind of run keeps the same estimate.
- The same call again with other `minutes`, `per_gpu`, `priority`, `sites` or `targets` changes the tasks that still wait. They keep their batch and their place in line.
- Only texts changed; the hosted part is unchanged.

# Runtime 1.10.0-rc.14 / personal connector 0.8.12 candidate: no limits of our own for compute

- `commander_compute` and `commander_compute_results` no longer refuse what Switchyard would accept: more than 16 runs on one GPU (`per_gpu`), more than 7 days in all for a run that can pause, more than 100 entries in `data`, `expect` or `after`, more than 200 batches in one question, long commands. Switchyard knows the clusters, checks every request and says what is wrong.
- What stays is set by the hardware or by one chat call: 8 GPUs per machine, 1000 GB of GPU memory, 45 seconds of waiting per call, 2000 lines per answer. A test refuses any other bound.
- The hosted part is unchanged; the tools reach cloud chats from this computer.

# Runtime 1.10.0-rc.13 / personal connector 0.8.12 candidate: the waiting is done by Switchyard

- `commander_compute`: `after` names batches that must succeed first. The next step is sent together with the first one, starts by itself and finds the result folders in `$SY_AFTER`. `backup` allows a second run of a slow last task on a faster GPU.
- `commander_compute_results`: `batch` takes several batches, and `into` puts all result files into one folder.

# Runtime 1.10.0-rc.12 / personal connector 0.8.11 candidate: the whole of Switchyard from any chat

- `commander_compute` has two more fields. `data` names files that lie on one cluster; Switchyard copies them to the others, so that more GPUs can take the work. `pausable` lets a run that saves checkpoints use every idle GPU.
- `minutes` goes up to 10080 (7 days, before: 1440) and is an estimate: Switchyard no longer stops a run that works.

# Daily clean-up (runtime 1.10.0-rc.11)

- Commander removes its own leftovers once a day, whoever uses it: finished sessions after 14 days, finished receipts, searches and batches after 30 days, and old versions of itself. It is a plain program (`connector/clean.mjs`) that the updater starts; it needs no model and no tokens.
- What still runs, what ended with an uncertain outcome, the installed version, the one before it and the three newest always stay. A `callId` is therefore remembered for 30 days.

# Runtime 1.10.0-rc.11 / personal connector 0.8.10 candidate: nothing waits for a person

- `commander_compute_results` is new and read-only: wait for results, read output, list work, see free GPUs. It needs no callId, and a client can allow it without a question.
- `commander_compute` tells agents not to ask the owner before they submit.
- If Switchyard restarts, both tools wait for it (up to 25 s) and ask once more after a lost answer. A request with `rerun` is never repeated by itself.

# Runtime 1.10.0-rc.10 / personal connector 0.8.9 candidate: experiments from any chat

- `commander_compute` runs experiments on the GPU clusters of the owner through Switchyard, his broker, if it runs on the computer. Code travels as text or as a project folder; a sweep is one call; results, output and errors come back in the same call. Every client that has Commander has it, cloud chats included.
- Without Switchyard the tool says so and does nothing.

# Runtime 1.10.0-rc.9 / personal connector 0.8.8 candidate

- The changes of 0.8.7 did not make a call over the front door faster: 1.33 s before, 1.41 s after, for a tiny command, measured from a cloud chat. The storage behind the front door is in the United States and takes most of the time. A reply is now stored in one step instead of three, and signs of life hold nobody up.
- The front door logs the kind of each request, the tool, when it came and how long it took, and nothing of its content.

# Runtime 1.10.0-rc.8 / personal connector 0.8.7 candidate: every call takes the short way

- **The relay writes no call to its database any more.** Calls live in its memory while somebody waits, and the journal on the computer is their only lasting record; the relay asks it for a receipt. A call costs no database row, so the daily limit of the free plan cannot stop the relay again, and no call waits for a disk in the cloud. This replaces the row budget of 0.8.5. Records of older versions stay where they are, unused.
- Over the front door: two round trips from the chat to the computer instead of five, no fixed pause of half a second on the computer, replies through the edge instead of a slower function, and shorter pauses between questions.
- A call does not wait for the tool list, and a reply does not wait for the disk of the computer.

# Runtime 1.10.0-rc.7 / personal connector 0.8.6 candidate: updates also work on a busy computer

- An automatic update gave up after ten minutes, because it copied 350 MB of libraries at the lowest priority while other programs used the whole computer. The libraries are now there once for all releases that need the same ones, without the tools that only publish and test (150 instead of 400 MB), and usually nothing has to be copied.
- An update that failed for a reason that may pass, such as no network, is tried again after 10, 20, 30, 40 and 50 minutes. A version that does not connect is still left alone.
- An update that has published the hosted part already does not publish it again.
- Rehearsed with the real relay code and the real agent: 391 calls, one after the other, while Cloudflare came back; all answered, 391 effects, the slowest took 0.42 s.

# Runtime 1.10.0-rc.6 / personal connector 0.8.5 candidate

- **Corrected in 1.10.0-rc.5:** it allowed waits of 200 seconds, with 60 as the default for output. The front door on Netlify ends every request after 60 seconds, also a stream that is still sending: from a cloud chat, waits of 46 and 54 seconds came back, 58 and more were lost. Waits now end after 50 seconds at the latest, and a call that takes longer is answered as `queued` after 55.
- **The relay stays below the daily limit by itself.** At the limit Cloudflare stops the whole relay, not only its database, so going on from memory helps only before that. The relay now counts its rows and stops using the database at 80 percent of the day's allowance. The internal `/status` shows the count.
- When the relay is back before the computer has noticed, calls still find the computer at the front door instead of hearing that it is offline.

# Runtime 1.10.0-rc.5 / personal connector 0.8.4 candidate: made for chats in the cloud

- One call can wait 50 seconds instead of 20. Each call costs a cloud chat a turn of some seconds and all its context. A reply that takes longer than 15 seconds comes as an event stream with a sign of life every ten seconds.
- The relay delivers 48 calls at once instead of 16, so that chats that wait do not hold up others.
- A chat that stops no longer keeps its request open.
- The other way through the front door starts at once when the relay is lost, also while a slow job runs.
- The automatic update went back to an older version when `main` had a merge commit that the installed branch did not know. It now compares the files as well.
- wrangler 4.177.0.

# Runtime 1.10.0-rc.4 / personal connector 0.8.3 candidate: two ways between cloud chats and the computer

- If Cloudflare does not run the relay, calls go through the front door on Netlify, and the computer asks there for work. Both start by themselves and end some minutes after the relay is back. A call keeps its operation ID on both ways, and the journal on the computer runs an ID once: in the test the same call arrives over both ways at the same moment, with one effect and the same reply.
- A reply that is only missing still never causes a second dispatch.
- `/health` of the relay says why Cloudflare does not start it. Publishing goes on with the front door in that case.
- `navish-update` says what it is doing.

# Runtime 1.10.0-rc.3 / personal connector 0.8.2 candidate: an update repairs a broken relay

- A relay that answers only with errors accepts no connector, so an update went back, although only its new code could repair the relay. Now an update publishes the hosted code first if the relay is broken. If that is not possible, the new version stays, because the old one could not connect either; `last-update.json` says why.

# Runtime 1.10.0-rc.2 / personal connector 0.8.1 candidate

- **The relay stopped for all hosted clients on 23 December, a fault of 1.7.0.** Its clean-up of old replies looked at the whole table after every quiet moment of ten seconds. With 20,000 records that is 20,000 rows for one call, and Cloudflare's free plan allows 5 million a day. The clean-up now runs once a day, and reads are no longer written to the database at all.
- When the database of the relay refuses, for a daily limit or because it is full, the relay goes on from memory. The journal on the computer keeps every action from running twice, as before. `/health` shows `storage`.
- A call ID that is used again for something else, or a tool that the computer does not have, is now refused by the computer with an answer. Before, it cut the connection, and the relay sent the same call again.
- Only one agent can take up a run that was interrupted. `lookOnly` pages are judged again before each action, also when a click has led to another page.
- A picture of a hidden page could take 15 seconds or fail: the browser often does not answer the first request after a change. A request without an answer is given up after 0.7 seconds, and the next one is answered at once.
- ego lite allows eight pages in one space, and many records at once ran into that. Pages of a finished run now close, new ones open one after another, and if there are many, the one unused for longest gives way.
- Measured on a website: a booking with seven actions took 21.4 s with pictures and 3.8 s with one look and one call; the same booking for 60 records took 19.9 s in six pages, all right.
- A search pattern from an agent runs apart and for one second at most. Before, a pattern such as `(a+)+$` could stop Commander for everybody.
- Without ripgrep, a search with a folder pattern such as `src/**/*.mjs` found nothing. Both scanners now read patterns in the same way.
- After a publishing, a quiet connection to the relay starts again by itself, so that both sides know what is new.
- Libraries with known vulnerabilities are updated, among them zod 4; `npm audit` reports none for the runtime.

# Runtime 1.10.0-rc.1 / personal connector 0.8.0 candidate: websites from the inside, updates by themselves, no password

- **Websites.** `app` can be an address. The steps run inside the page, in ego lite, the default browser for agents: some milliseconds per step instead of some hundred, in the background, with the sign-ins of the owner. Before, a website had to go through a visible Chrome window and macOS. See [computer use](COMPUTER_USE.md).
- **Steps as plain lines** (`Name = Zoë`, `click Save`), and replies that say only what the agent does not know yet.
- `parallel` works on several records at once, each in a page of its own. `hover` is a new step.
- **Every client follows by itself.** The computer checks the main branch on GitHub every five minutes and installs a new version at a moment when no call is running. Local clients go through `src/live.mjs`, which changes over between two calls in the middle of a session. Hosted clients get tools and instructions from the installed version, so a new tool needs no publishing.
- **No installation password.** When a program wants to connect, a window on the owner's computer asks, with the same code as in the browser. After a no nobody can ask for ten minutes. Existing connections stay.
- Corrected: the documentation said that pages in Chrome windows always work in the background. A window that was never visible gives no page content.

# Runtime 1.9.0-rc.2 / personal connector 0.7.1 candidate: typing goes into the right window

- Some programs, such as Terminal, take text only from the real keyboard. With several windows open, it went to whichever was active. Now Commander raises the window of the target and gives it the keyboard; if another window or field has it at the moment of typing, nothing is typed.

# Runtime 1.9.0-rc.1 / personal connector 0.7.0 candidate: stress tested, faster, full access

What the stress test found in 1.8.0-rc.1, and what changed:

- **Wrong clicks.** Lists use their rows again for other content. If a table sorted itself in the milliseconds between looking and clicking, the click hit another row: 55 wrong and 4 double actions in 6,990 steps of a very restless simulated app. Now the helper reads the element and its row once more right before it acts. The same steps: 0 wrong, 0 double.
- **Everything waited for the disk.** Each command forced files onto the disk five times, about 45 ms on a Mac, mostly under the lock that all agents share. One of these writes protects against running a call twice; it now happens outside the lock and in parallel. The others are no longer forced. After a power failure a call whose ending was lost is reported as uncertain and does not run again.
- **A new process for every command.** The supervisor of a command that has ended now takes the next command.
- On the Mac of the owner (M1, 16 GB, busy), old and new in turn: one small command 221 to 246 ms before, 111 ms now. With 12 calls at once: 16 calls per second before, 42 now; reading a file meanwhile 1,309 ms before, 136 ms now.

New in computer use, see [computer use](COMPUTER_USE.md):

- `each` runs the steps for every record of a list or a CSV, TSV or JSON file in one call. The work goes on without the agent, survives a crash, and does no record twice.
- `read` with `table` gives a whole table. `dialogs` answers dialogs that may appear at any time.
- Agents in different apps work at the same time: 5 agents, 45 steps, 2.8 s together and 17.2 s one after the other.
- **Agents have full access.** No app is read only, password fields can be filled, and nothing asks for approval unless the owner sets `ask` in `computer.json`. Closed are only Citrix, which shows the data of Die Mobiliar, and the buttons that answer an AI agent's own permission question.
- A number from a look is now written `#12`. A plain `7` is the button named 7.
- *Stop* in the menu bar holds for two minutes. Before, the next call simply went on.

What did not work: reading tables with several requests at once (an app answers one at a time), setting drop-down lists without opening them (native lists refuse, Chrome accepts the value and ignores it), and sending keys to a background window.

# Runtime 1.8.0-rc.1 / personal connector 0.6.0 candidate: computer use for every agent

- `commander_computer_look` reads an app as text. `commander_computer_act` runs many steps in one call, waits by itself and returns what changed. Both work with any connected agent, mostly in the background and also for windows in other spaces. See [computer use](COMPUTER_USE.md) for the rules, the measurements and the limits.
- One small task, one run each, same agent: 39.1 s with picture-and-click rounds, 8.2 s with one look and one call, 4.2 s as a saved flow.
- A native helper is compiled on the Mac at installation and starts on demand. It has a menu bar sign with a Stop button.
- During development, opening a drop-down list in a background app took the keyboard for half a second and caught three letters that the owner typed. Such steps now wait for a pause of the owner, and every opened list is closed after three seconds at the latest.

# Runtime 1.7.0-rc.2 / personal connector 0.5.1 candidate: library updates from main

- Merges `main` (21 October 2026): MCP SDK 1.30.0 to 1.32.1 and `markdown-it` 14.3.2 to 14.3.3, and the CI cache settings. The branch had started before these updates.
- Contains the search fix for folders below a hidden folder, which was installed under the number 1.7.0-rc.1 on 22 December 2026.
- `npm audit --omit=dev` on 23 December 2026 still lists 15 affected packages. The one critical entry, `cross-spawn`, concerns Windows. These are open.

# Runtime 1.7.0-rc.1 / personal connector 0.5.0 candidate: fewer calls, shorter replies, no queue

Measured on the owner's Mac before this change (last 4,000 calls in two days): 871 of 1,630 output reads and 495 of 1,163 launches came back with "still running", so the client had to ask again. Each reply was sent twice (text and structured content). Four slow calls blocked every other chat.

- One call for one command. `commander_start_process` needs only `callId` and `command`, waits 15 s by default (20 s at most) and returns the exit code and output. `commander_process_output` waits for the exit by default, or for a line that matches `pattern`; `filter` returns only matching lines.
- Text results: one short JSON header line, then the raw output, once. Colour codes and progress-bar redraws are removed. `NAVISH_RESULT_FORMAT=structured` gives the previous data form.
- A non-zero exit code is a completed call with that exit code, no longer a tool error.
- `device` defaults to `local`; `~` paths work; several edits of one file go in one call; parts of several files go in one call; search and batches return their results in the same call; a wrong path is answered with the closest existing name.
- The relay sends up to 24 calls at the same time (4 before), reads first. Stored replies of finished reads are deleted after one day. Records of mutations are kept.
- The faster search from the December work found nothing below a hidden folder such as `~/.local` or `~/.gemini`, and still reported `completed`. The first installation on the owner's Mac showed it. rg now starts inside the search folder, and a test compares it with the JavaScript scanner on 24 cases.
- After a new Worker is published, the Mac connector keeps the old limit of four until it connects again. Run `node connector/update-agent.mjs` after the first publication of 0.5.0.
- The LaunchAgent runs as `Interactive`. A background LaunchAgent puts every command it starts on the efficiency cores: the same loop took 1.96 s against 0.46 s in the normal class. Workers run at nice 5. An owner's own load guard keeps its effect, because it acts on the shells and processes themselves.
- Historical rc.1 job tools are hidden unless `NAVISH_HISTORICAL_JOBS=1`. The local catalog has 32 tools and 26,000 characters (35 and 39,800 before).
- `connector/update-agent.mjs` replaces a running connector and goes back by itself if the new one does not connect.

`node scripts/compare-release.mjs <checkout>` runs one fixed workload through the real local Worker, agent and server of a checkout. Previous version against this one, one Linux host, 3 s assumed for the client's thinking time per call:

| Work | Calls | Characters the client reads |
|---|---|---|
| Ten short commands | 10 to 10 | 8,637 to 2,195 |
| 16 s test run | 5 to 2 | 3,967 to 1,340 |
| Command with a progress bar | 1 to 1 | 7,902 to 81 |
| Read a file in parts | 3 to 2 | 17,135 to 14,063 |
| Find something in the code | 8 to 3 | 57,419 to 18,427 |
| Folder list | 1 to 1 | 6,150 to 956 |

With eight clients at once, small reads fell from 6,108 ms to 115 ms. These are measurements of one workload on one host. They are not a claim about model quality and not a new comparison with hosted RDC. Versions can be mixed during an update: an old Worker with a new agent and a new Worker with an old agent both pass the workload.

# Personal connector 0.4.5 / unchanged runtime 1.6.0-rc.5

The Mac agent opened its local Commander server once, at module scope, with no retry and the MCP SDK's default 60-second request timeout. A slow or failed start rejected outside every handler and ended the process; three such exits are recorded in the agent log, each one dropping the channel connection and whatever request was in flight. A stdio child that died later was worse: the agent stayed up and every subsequent job failed against a server it could no longer reach, with no crash to trigger a restart.

The agent now retries the local connection with capped backoff, reconnects on demand when the child is gone, and installs `unhandledRejection` and `uncaughtException` handlers ahead of all startup work so no exit is silent. Concurrent jobs share one connection attempt rather than racing up competing servers against the same state directory. The disk journal remains the execution owner; recovery semantics are unchanged.

`test/connector-agent-resilience.test.mjs` drives the real agent binary against a local server that fails its first two starts: the patched agent retries, backs off and proceeds, while the previous build hangs until the test times out. The suite passes 150 tests. Connector transport code, the catalog and the runtime are unchanged.

# Runtime 1.6.0-rc.5 candidate: Claude Desktop host parity

Real use from a Claude conversation on 21 September 2026 exposed that the Claude Desktop extension, which runs as an Electron utility process on Claude's built-in Node, could not start pipe workers, batches or searches: the runtime spawned its detached supervisors with `process.execPath`, which is the Claude application binary in that host, so every launch ended `PROCESS_LAUNCH_OUTCOME_UNCERTAIN` within 70 ms while PTY workers kept working. The runtime now resolves a plain Node.js 22.16+ executable before any launch claim (`NAVISH_NODE`, then a plain `node` execPath, then PATH and the standard install locations), reports it in `commander_devices` and `commander_get_config`, and treats a missing runtime or a spawn error as a definite failure that releases the session identity instead of leaving an uncertain claim.

Further parity changes against hosted Remote Desktop Commander: `commander_list_sessions` reads only the newest requested page (previously every session record: 7–19 s with 1,683 records in that host); document engines are warmed after connect so the first DOCX/XLSX/PDF call of a chat does not pay module loading; `commander_process_output` accepts `wait_ms`; `commander_start_process` waits up to 10 s inline; `commander_read_multiple_files` returns up to 64 KiB per file; `blockedCommands` (RDC's default list) and `defaultShell` are enforced before any claim and set through `commander_set_config_value`; a failed `commander_edit_block` reports the closest text with a character diff; `commander_get_file_info` line counts follow `wc -l`; `commander_ping` and `commander_reconcile` (owner-verified release of a quarantined resource without re-execution) are new; `commander_force_terminate` reports `operationState: terminated` instead of an error; browser steps after an `open` no longer need `expectedUrl`. The local catalog has 35 tools (36 through the personal connector).

Six new regressions drive the real MCP server through a Node binary named like an application, an unusable `NAVISH_NODE`, and the new policies; the suite passes 149 tests. The connector catalog is regenerated; connector transport code is unchanged. Publication and a fresh hosted RDC comparison of this candidate are pending.

# Personal connector 0.1.3 / unchanged runtime 1.5.0-rc.3

New connector responses persist their original operation ID, request hash, tool and applicable target identifiers before upload. Clients can detect a mismatched result and recover the original stored response without repeating execution. Existing journal records and failure/uncertainty states retain their meaning. Recovery instructions require checking actual partial effects before reporting that no changes occurred.

All six previously suspended independent tasks were attempted in Latest + Extra High chats. Four completed: inventory reconciliation, a tested graph repair, four concurrent 100,000-row workers, and correct mixed-success batch reporting. Two code tasks remain incomplete. The [continuation and recovery record](WORKFLOW_REMEDIATION.md) preserves the pagination task's omitted completed write and false no-change report, plus the mixed-success chat's autonomous parameter corrections.

Three new regressions fail before the patch and pass afterward; 120 runtime/MCP tests and 27 extracted-bundle tests pass. A fresh hosted RDC comparison verifies all 160 workers and measures 2.0119× throughput, but its 95% interval (1.7668–2.1605×) fails the strict 2× gate. The controlled delivery suite passes for Commander with 0/30 failures versus RDC's 10/30 duplicate effects. This is a connector source release; published `v1.5.0-rc.3` ZIP/MCPB assets remain immutable. Broad unattended certification remains unestablished.

# Runtime 1.5.0-rc.3 / personal connector 0.1.2

A real Latest + Extra High ChatGPT task could not retrieve the last 470 lines of a 1,300-line file because the runtime clipped the file before applying line offsets. The reader now locates the requested line first using bounded-memory scanning, then limits returned bytes. Continuation metadata distinguishes a complete page from an incomplete line and EOF. UTF-8 and CRLF boundaries are preserved.

Ten baseline conversations and two separate repaired-reader conversations produced 116 exported calls. The repaired reader passed both full-archive and Unicode-tail checks with all 21 outputs matching host journals exactly. Baseline incomplete work, six unrun mutation tasks, four null UI outputs, a misattributed output, and an omitted host error remain documented in [the evaluation report](CHAT_EFFICACY.md). The suite contains no new completed multi-agent workflow or model-mediated RDC comparison.

The historical failures remain in the conversation evaluation. Platform permissions and tool safety annotations are unchanged. No denied mutation is replayed. This remains an evaluation candidate; earlier rc.2 throughput and conversation results are not relabeled as results for rc.3.

Package/source integrity has an explicit `--integrity-only` verification mode which reports performance/conversation gates as not evaluated. The original strict verifier remains the default; CI validates older gates against their immutable source snapshot and validates current source and packages separately.

# Personal connector 0.1.1

Post-release acceptance update: the owner selected Allow all actions in ChatGPT. Fresh conversations verified exact append semantics, four parallel artifacts, and recovery from a new chat. Nine platform safety blocks occurred in the mutation conversation, including all five attempts to launch its deliberate failure worker; full unattended certification remains blocked. The evidence also records missing/misattributed UI-export outputs and independent host-journal verification. This update changes documentation and evidence only; the deployed source and benchmark results are unchanged.

Fix connector shutdown and reconnect when a WebSocket does not emit its close event. The connection settles once, clears its timers and pending acknowledgements, and ignores late messages. Durable requests and journals keep their original identities; the core 1.5.0-rc.2 runtime is unchanged.

Two missing-close regressions fail on 0.1.0 and pass with the fix. The full suite passes 105 tests. A fresh 20-pair hosted comparison measured **2.067× RDC throughput** (95% interval **2.010–2.186×**) with all 160 worker outcomes verified. The controlled delivery suite again observed 0/30 failures versus RDC's 10/30 duplicate effects. Fresh protocol and ChatGPT read checks bind to the new deployment; the earlier larger ratios remain historical evidence.

This remains an evaluation candidate. Unattended ChatGPT mutation acceptance and public directory approval are not established. The existing hard-limit free hosting, personal ChatGPT connection, and prior local Claude/MCPB packages are unchanged.

# Personal connector 0.1.0

The optional single-owner HTTPS connector makes the existing Commander runtime available to a personal ChatGPT developer app. Owner OAuth with PKCE, a durable SQLite channel, and an outbound Mac WebSocket preserve call identity across lost responses and reconnects. The pinned Mac LaunchAgent uses interactive scheduling and precise timers. A one-shot socket error listener prevents recursive close errors on older Node 22 runtimes; the core 1.5.0-rc.2 execution runtime is unchanged.

The deployed personal endpoint measured 2.528× hosted RDC throughput in twenty paired four-worker rounds (95% interval 2.254–2.735×), with all 160 worker outcomes verified. A separate controlled delivery suite observed 0/30 failures versus RDC's 10/30 duplicate effects. Source-bound reports and negative development results are published, and `scripts/verify-personal-connector.mjs` recomputes the recorded gates.

The existing personal ChatGPT app remains connected and global instructions were updated privately. A real read-only chat passed. Fully unattended mutation acceptance remains blocked: the earlier chat selected incorrect append content and platform review rejected worker launches. These outcomes are preserved. This release is an evaluation candidate, not independent certification or public directory approval.

Existing Netlify Free and Cloudflare Workers Free accounts supply hosting with hard limits; no paid API, new subscription, tunnel, or upgrade was used. A standalone Cloudflare deployment is also documented. Free quotas and client permission checks still apply. Download the connector source archive for deployment; the separately published local 1.5.0-rc.2 Claude/MCPB assets remain unchanged.

# 1.5.0-rc.2

This candidate adds a detached Node pipe supervisor for noninteractive workers, preserving session identity, output, exit codes, and recovery after the MCP caller exits. Use `transport: "pipe"`; interactive PTY behavior and its existing identity fingerprints remain compatible.

Status reads now return fresh observations without writing mutation receipts. Mutation admissions still persist before dispatch; identical admission/active records share a durably published inode, and terminal updates replace it atomically. Batch collection reads the durable session records directly, avoids redundant successful-launch index writes, and polls at 25 ms by default. Interpreter discovery runs once during MCP initialization; pipe workers do not require Python.

Cancellation requires the original supervisor's acknowledgement. A missing acknowledgement remains uncertain and never falls back to signalling a possibly reused PID. MCP cancellation reports the actual worker outcome separately from the tool receipt.

Live comparisons now exercise the actual hosted RDC service through OAuth, including a host-identity nonce check. Final 20-round runs measured 2.80× staged throughput and 3.11× inline throughput; the paired 95% lower bounds were 2.63× and 2.95×. Native duplicate-delivery handling passed the defined failure-reduction gate. Source-bound final reports, negative development results, and exact scope are in `evidence/` and `docs/BENCHMARK.md`. These are local-plugin versus hosted-relay measurements using deterministic workers; they do not establish a general model-agent productivity ratio.

Claude Code has loaded the plugin and connected to its MCP server. The release ZIP includes production dependencies. After Claude Desktop reached its message limit, the user authorized another existing client. Codex, using its existing ChatGPT login, completed an eight-call conversation and a separate four-call reconnect conversation against the extracted package. Independent checks verified the file effect, all worker artifacts, durable identities, and failure reporting. No extra credits were purchased. A public ChatGPT connector, directory approval, and independent product certification remain unclaimed.

The installed personal Commander controller and research jobs were not upgraded or restarted. Earlier Chromium startup failure and failed local throughput measurements remain preserved. Documentation receives local review; the earlier external Markup AI review was unavailable because its configured token had no associated organization.

All six CI jobs passed, including 92 runtime/MCP tests on macOS and Linux with Node 22.16 and 24, 17 Chromium fixture tests, and packaged-server integration tests. A first Linux run exposed a test that assumed immediate output after input acknowledgement; the bounded observation fix and adverse run are documented. `scripts/verify_release.py` checks a downloaded archive against this checkout and the recorded acceptance evidence.
