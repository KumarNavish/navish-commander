# Acceptance ledger

## Connector 0.4.7 and runtime 1.6.0-rc.6

On 4 November 2026, Netlify deployment `6aeb5440f6d9101125117e85`, Cloudflare deployment `c7c89f03-0cc2-4e3f-ba4b-f23563075456`, and the Mac agent ran connector 0.4.7 from `e4222b745a7cd6e8676e43138e784ec76b6e8713`. Both hosted health endpoints reported source digest `9ca2172e2fa57e442a660757954690357e694f6eaa3e855163260dc6bda2c2c2`. The Mac reported that the local server and relay were ready. Its previous connector release was retired after live verification.

All 154 local tests passed. The compatibility tests exercised OAuth, MCP initialization, and tool discovery for the ChatGPT callback, Claude callback, loopback clients, and an explicitly configured HTTPS callback. The live hosted probe returned HTTP 201 for Claude-shaped registration and HTTP 200 for consent, and rejected a lookalike redirect with HTTP 400. A signed-in Claude session through the hosted connector remains unverified.

After deployment, a fresh ChatGPT temporary conversation launched and collected batch `stress-8fa6c5rk` through the installed Commander app. The Mac journal matched both operations to the batch. All 16 distinct workers overlapped, all exited with code 0, and all 16 expected files matched their exact contents. The test used a temporary directory and deterministic shell workers.

The ChatGPT app reported **Allow all actions**. A separate live conversation edited an existing fixture in place, created a directory and file, appended a line, renamed the file, and read it back. All six operations completed without an approval prompt. The Mac journal and filesystem confirmed the exact bytes, preserved CRLF line endings and mode `0640` on the edited file, and confirmed that the original name disappeared after the rename. The test touched only synthetic files.

The local Cloudflare integration test authenticates independent MCP clients with the ChatGPT and Claude callback URLs against the real Worker, SQLite Durable Object, outbound agent, and stdio runtime. It verifies that both clients can write, an identical edit replay returns the original receipt, changed arguments with the same call ID are rejected, and two competing edits against the same file hash leave exactly one committed change. This exercises Claude's OAuth route through an SDK client. The live chat evidence is from ChatGPT.

The signed-in Claude Code browser account subsequently completed owner OAuth against the hosted connector. Claude listed 36 tools and showed Commander enabled in the new cloud session composer. The existing cloud sessions were left untouched. No prompt was sent from the new composer, so cloud tool execution was outside this check.

## Connector 0.4.6 and runtime 1.6.0-rc.6

Batch collection uses process state during the wait and reads outputs and verifies artifact hashes for the final snapshot. Batch cancellation addresses durable sessions directly and sends cancellation requests to independent workers concurrently. The connector drains jobs from a disconnected socket generation before announcing capacity again. It clears socket acknowledgements and waiters when their transport ends, reaps its MCP child on shutdown during initialization, and reuses the existing atomic write path for journal records. Stable call IDs and uncertain outcomes retain their previous semantics.

A seven-pair local microbenchmark used four completed workers with 16 MiB hashed artifacts and a fifth session that remained running for 450 ms. Median artifact reads fell from 36 to 4, bytes read from 576 MiB to 64 MiB, collection CPU from 420 ms to 63 ms, and elapsed collection time from 564 ms to 525 ms. Each result verified the four hashes. This measures local collection with synthetic session records.

On 4 November 2026, the existing ChatGPT-facing Netlify site and its Mac agent were upgraded to 0.4.6 from commit `7c9fb47438e22ee7a3e025fa1659b34994be90d8`. Netlify deploy `6aeb4f484063b8f410119517` reported connector digest `22561a5dd01231da91612f80981b0b3bf839a2800d729d45f34fc33e73671c24` and retained the existing OAuth issuer and resource URL. The Mac logged the rc.6 MCP startup and relay ready acknowledgement, then two live operations completed with matching journal identities. The older Mac release was retired after that check.

Later that day, Cloudflare deployment `a820d9e7-b6f6-41f2-90ff-99596c4aff86` routed 100% of traffic to Worker version `f1290a03-77a1-48e0-a511-899a853298f4`. Both public health endpoints reported the same 0.4.6 digest. After the relay cutover, a production process launch and output read matched the same durable session and recorded exit code 0. The existing Mac agent stayed connected. This evidence covers live production traffic. A separate fresh ChatGPT conversation and hosted throughput comparison were not run.

## Candidate 1.6.0-rc.5: first real Claude conversation and Claude Desktop host parity

On 21 September 2026 the installed 1.6.0-rc.4 extension was exercised from an actual Claude conversation (Claude Code inside the Claude desktop app, sharing the extension server) side by side with the hosted RDC service on the same Mac. Text reads, writes, edits, moves, metadata, URL reads, DOCX/XLSX/PDF round trips in both directions, the PTY REPL and the Ego Lite browser workflow (example.com opened, `h1` extracted and verified in 2.9 s) all worked. Two defects were reproduced in that host: every pipe worker, batch and search failed as `PROCESS_LAUNCH_OUTCOME_UNCERTAIN` within 70 ms because Claude Desktop runs the extension as an Electron utility process whose `process.execPath` is the Claude binary (identical code passes in 163 ms under system Node), and `commander_list_sessions` took 7–19 s because every one of 1,683 session records was read for a `limit: 3` request. An XLSX write interrupted by an app quit was correctly recorded `uncertain` and quarantined its file, but the only release path was the `navish reconcile` CLI, so batches in that directory stayed `RESOURCE_QUARANTINED` from chat. Document calls in that host also paid several seconds of module loading on first use (ExcelJS 4.3 s versus 0.28 s under system Node).

The candidate resolves a plain Node.js executable before any launch claim, reads only the newest session page, warms the document engines after connect, adds `commander_ping` and `commander_reconcile`, enforces RDC's default `blockedCommands` and a configurable `defaultShell`, extends inline waits and multi-file reads, explains failed edits, aligns line counts with `wc -l`, and stops reporting a successful termination as an error. `test/claude-host-parity.test.mjs` reproduces the host condition with the real MCP server spawned from a hard-linked Node binary named `Claude` and passes; the full suite passes 149 tests. A control run of the fixed server under system Node measured pipe launch 277 ms, search 176 ms, two-worker batch 475 ms, first XLSX read 482 ms then 13 ms, `list_sessions` 2 ms. Verification inside the installed Claude Desktop extension, a fresh hosted RDC comparison, publication and the personal connector redeploy are recorded below this entry when they happen; until then this candidate is unpublished and claims no new certification.

Unchanged from earlier entries: OpenAI's automatic safety review still blocks some ChatGPT mutations regardless of the connector, and the strict 2× confidence gate remains a statistical bar rather than a capability gap.

The [live probe record](../evidence/claude-host-parity-probe-20260921.json) for that conversation lists each matched operation against hosted RDC, the rc.4 failures with their timings, the isolated reproductions that separated the runtime from the host, and the rc.5 extracted-package runs under system Node and under the Electron binary. Installing rc.5 into Claude Desktop and redeploying the personal connector are separate owner actions; until they happen, the installed rc.4 extension and connector 0.4.3 keep the rc.4 behaviour documented above.

## Connector 0.4.5: the agent survives its local server

The 0.4.4 agent opened its local Commander server once at module scope, with no retry and the MCP SDK's default 60-second timeout. Three exits are recorded in its log; each dropped the channel and whatever request was in flight. The worse case left no trace at all: a stdio child that died after startup kept the agent running against a server it could not reach, failing every later job with no crash for launchd to restart.

0.4.5 retries the connection with capped backoff, reconnects on demand, shares one connection attempt across concurrent jobs, and installs unhandled-rejection handlers ahead of all startup work so no exit is silent. [The resilience record](../evidence/connector-agent-resilience-20260922.json) covers the regression test, which hangs the previous build until timeout and passes the patched one, and the live check: killing the running Commander child left the agent up with launchd's run count unchanged, and the next job over the deployed ChatGPT path started a fresh server and completed. The suite passes 150 tests.

## Connector 0.4.4 / runtime 1.6.0-rc.5 installed and verified live

Runtime 1.6.0-rc.5 was published, installed into Claude Desktop from the downloaded release asset, and deployed across the personal ChatGPT connector on 21 September 2026. The [live verification record](../evidence/rc5-live-verification-20260921.json) measures each operation that failed on rc.4 in the same host: the pipe worker now completes in 167 ms instead of failing in 70 ms, search and three-worker batches run, the XLSX write that never returned now takes 90 ms, DOCX 81 ms and a two-page PDF 1.39 s, `commander_list_sessions` answers in 51 ms over 1,688 records, a failed edit reports its closest match, and a browser workflow no longer needs `expectedUrl` repeated. A direct protocol probe of the installed server confirms 35 tools, `commander_ping`, `commander_reconcile`, the raised inline waits and multi-file budget, and that `sudo` is refused before any launch.

That deployment also found and repaired a live outage: the Mac agent had been failing `CHANNEL_CONNECT_FAILED` since about 10:25 because the channel worker's `AGENT_TOKEN` no longer matched the agent configuration rotated at 00:18, so the ChatGPT path was already down before this work began. After restoring the pairing and redeploying, a complete owner OAuth/PKCE flow against the deployed HTTPS endpoint returned 36 tools and verified a ping, an exact write with independent readback, and a pipe worker completing through the connector.

No new hosted RDC throughput comparison was run for this candidate, so the recorded ratio remains the 0.4.1 result of 2.079x median with a 95% interval of 1.988-2.165x, which still fails the strict lower-bound gate. OpenAI's automatic safety review remains outside Commander's control.

## Connector 0.4.3 / unchanged runtime 1.6.0-rc.4

Fixes a reproduced delivery deadlock: a valid 700,000-byte interactive result generated a 1,401,286-byte MCP response, exceeding the channel limit. Two upload attempts failed while the mutation ran once. The fix preserves the original local journal and delivers a bounded notice with status, identity, size and hash. Isolated real-MCP/SQLite-channel tests cover lost upload, reconnect, duplicate suppression, complete bounded output recovery and a drained queue. The full local suite has 143 tests. The [deployed endpoint confirmation](../evidence/connector-0.4.3-output-recovery.json) recovered all 700,000 bytes in 11 bounded reads, verified exactly one side effect, preserved the full journal, stopped its owned worker and confirmed zero pending requests. No new hosted RDC throughput or unattended ChatGPT certification claim is made for this connector revision.

## Historical 1.6.0-rc.4 / connector 0.4.1

Adds native DOCX, XLSX, PDF, image and URL workflows. Document writes use staged validation and existing durable call receipts. Large outbound responses are compressed with a bounded decoder; durable records retain their original JSON representation. The full local suite passes 142 tests.

The [actual Latest + Extra High document conversation](CHAT_DOCUMENTS.md) produced and read back a corrected workbook, Word report, two-page PDF and handoff. Independent artifact and arithmetic checks passed. All 41 visible tool calls were exported with no mismatched response identities. Two Word writes were blocked by OpenAI's safety checks; the client subsequently retried those intents despite the connector's instruction to stop. **Artifact completion passed; unattended certification failed.** The owner had selected Allow all actions. No model runner or paid model API was invoked.

After candidate selection, a [predeclared 50-pair confirmation](../evidence/personal-0.4.1-final-plan.json) verified all 400 worker outcomes. Commander measured **808.325 ms** median versus hosted RDC's **1,680.730 ms**, or **2.0793×**, with paired 95% interval **1.9883–2.1652×**. The strict lower-bound-at-least-2 gate **fails**. The [30-workflow delivery comparison](../evidence/personal-0.4.1-delivery.json) passes: **0/30 Commander failures versus 10/30 RDC failures**, all RDC failures being duplicate effects. Both products passed normal delivery and client reconnect. This fixed mixture is not a population reliability estimate.

The 0.4.0, 0.4.1 qualification and rejected 0.4.2 notification-candidate measurements remain in `evidence/`. The notification change was removed after it failed to improve hosted performance. The final confirmation was run once with exactly 50 pairs; no failed sample was dropped, no timing-based rerun replaced it, and selection samples were not pooled into its interval.

Recompute the final records without making a live request:

```sh
node scripts/verify-current-connector.mjs evidence/personal-0.4.1-final-inline.json evidence/personal-0.4.1-delivery.json evidence/personal-0.4.1-final-plan.json
node scripts/verify-chat-documents.mjs
```

The [Claude host installation](../evidence/claude-host-installation-20260920.json) verifies the current extension installed and enabled, all 33 tool permissions persisting, and an identical installed runtime digest. A fresh ZIP extraction passed 49 MCP tests, strict plugin validation, and a real Claude Code MCP connection check without a model call. A Claude model conversation is untested.

A [fresh Latest / Extra High chat](../evidence/chat-natural-recovery-20260921.json) invoked Commander by name without manually selecting a plugin. Its two read-only calls recovered the correct metrics and three artifact hashes, with no mutations or denials. This verifies that specific automatic-routing and recovery path; it does not override the earlier mutation denials.

The deployed personal ChatGPT connection uses the direct Cloudflare MCP route. Public distribution remains self-hosted, and these results do not establish a public directory approval or full unattended certification.

## Historical 1.6.0-rc.3 / connector 0.3.0 core tools

Adds 19 native MCP tools for directory access, multi-file reads, precise text edits, metadata, persistent search, interactive processes, configuration and audit inspection. Four isolated MCP workflow regressions cover edits and replay, search and reconnect, timeout and cancellation, and exactly-once interactive input. The full local suite passes 137 tests. This closes concrete tool-interface gaps; it does not establish full RDC parity or a new performance result. [Capability coverage](RDC_CAPABILITIES.md).

## Historical 1.6.0-rc.2 / connector 0.2.1 architecture correction

The Codex-backed repository executor was removed because consuming Codex allowance contradicts the intended chat-to-tools workflow. ChatGPT or Claude supplies reasoning; Commander provides direct file, process, browser and command-batch execution. No replacement model runner or paid API was added. Historical jobs and all adverse evidence remain recoverable. The rc.1 model-backed results below do not satisfy the chat-only requirement. This correction makes no new throughput or full unattended-certification claim.

## Historical 1.6.0-rc.1 / connector 0.2.0 repository jobs

Commander now accepts a repository goal as one durable job, keeps an isolated
checkout, runs the existing ChatGPT-authenticated Codex client, verifies declared
checks in a managed workspace sandbox, and retains a patch recoverable from
another chat. No paid API fallback was added.

The [real engineering job](../evidence/durable-job-20260920.json) produced the
`navish jobs` and `navish job` CLI and eight focused regressions. It remained
`needs_attention` after incomplete full-suite checks in its sandbox. Its patch
was reviewed and the focused regressions independently passed before integration.
The full resulting suite passed 138 tests on Linux/macOS and Node 22.16/24 in CI.
An actual-CLI preflight now checks the standalone verification interface before
accepting a job; isolated fake-CLI tests alone had not exposed its missing
permission-profile argument.

A [ChatGPT Latest + Extra High job](../evidence/chat-repository-job-20260920.json)
submitted the README improvement, finished as `review_ready` with an independent
check exit of zero, and was recovered by a fresh chat without supplying the job
ID. The original recovery's unsupported assertion about downstream application
is retained as adverse evidence. Job status now explicitly reports those actions
as unobserved. A fresh status call in that same conversation correctly reported
the unknown integration state after the fix. The original 13,619-byte
[patch](../evidence/patches/chat-readme-20260920.patch) is published with its
SHA-256. These observations establish a bounded workflow result, not broad model
reliability, directory approval or independent certification.

The frozen current-source comparison verified all 160 workers. Commander took
914.46 ms median versus RDC's 1,764.50 ms: **1.9296×**, with a paired 95% interval
of **1.8083–1.9865×**. The strict 2× throughput gate **fails**. The controlled
delivery gate passes with **0/30 Commander failures versus 10/30 RDC failures**;
all ten RDC failures were duplicate effects. Normal delivery and reconnect
passed for both products. This fixed fault mixture is not a production failure
rate. No timing-based rerun was used to replace the negative result.

The [frozen protocol](../evidence/personal-0.2.0-protocol.json),
[throughput samples](../evidence/personal-0.2.0-inline.json), and
[delivery samples](../evidence/personal-0.2.0-delivery.json) are public. Recompute
their source binding and predicates with:

```sh
node scripts/verify-current-connector.mjs evidence/personal-0.2.0-inline.json evidence/personal-0.2.0-delivery.json
```

## Historical rc.3 / connector 0.1.3 candidate

The [workflow continuation](WORKFLOW_REMEDIATION.md) attempts all six previously unsubmitted tasks using Latest + Extra High. Four complete their required outcomes, including actual code repair and both four-worker batches; two code tasks remain incomplete. A completed write omitted from the chat export exposed a false no-change report. Connector 0.1.3 adds durable response identity and receipt-recovery guidance, with three regressions reproduced before the fix. The full suite passes 120 tests and the extracted bundle passes 27 tests. New source-bound confirmation evidence is kept separate from the unchanged continuation and historical performance records. Fully unattended certification remains unachieved.

The refreshed 0.1.3 comparison verifies all 160 workers and measures 2.0119× throughput versus hosted RDC, but its paired 95% interval is 1.7668–2.1605×. The strict 2× throughput gate therefore fails for this run. The separately frozen delivery gate passes: 0/30 Commander failures versus 10/30 RDC duplicate-effect failures, with normal and reconnect scenarios passing for both. At commit `321cf94a6dcf608323e73440153215ac217d46b0`, run `node scripts/verify-current-connector.mjs` to verify those source-bound records. This is deterministic execution evidence, not a model productivity comparison.

## Historical rc.3 / connector 0.1.2 reader repair

The [Latest + Extra High conversation evaluation](CHAT_EFFICACY.md) completed ten baseline conversations and two separate repair confirmations, with 116 exported calls. It found a reproducible large-file pagination defect in rc.2. The rc.3 repair passed both fresh read-only conversations, 117 runtime/MCP tests and 24 extracted-bundle tests. Six planned mutation tasks were unrun; UI-export defects and uncorroborated denial reports remain recorded. The rc.2/0.1.1 throughput, delivery, and earlier conversation evidence below remains tied to its original source. It is not comparative acceptance of this changed candidate. Current package integrity and historical performance predicates are separate CI checks. Fully unattended certification remains unachieved.

## Historical rc.2 / connector 0.1.1 acceptance

**Earlier full-access ChatGPT gate:** the owner selected Allow all actions, and the setting was applied. The fresh 33-call conversation verified the exact write and parallel artifacts but incurred nine platform safety blocks; the deliberate failure worker remained unsubmitted. A six-call fresh-chat recovery passed with independent journal and file verification. Full unattended certification remains blocked. [Detailed record and export limitations](CHAT_ACCEPTANCE.md#full-access-personal-chatgpt-check-20-september-2026).

The local runtime 1.5.0-rc.2 and personal connector 0.1.1 pass their defined execution throughput and controlled delivery gates. Version 1.5.0-rc.2 also passes the authorized local-client conversation checks. Claude Code loaded the plugin and connected; the user-authorized alternative, Codex with its existing ChatGPT login, completed the packaged-server conversation and a separate reconnect conversation. The release remains an evaluation candidate: broad production chat reliability, independent certification, and ChatGPT directory approval are not established.

## Comparative evidence

The earlier local-stdio result was negative: 0.843× throughput versus Desktop Commander 0.2.51. Consolidating batch metadata alone also failed, at 0.772×. Those reports remain in `evidence/`.

The actual hosted RDC service was then authenticated through its normal OAuth flow. Its selected Mac device advertised version 0.2.48; the hosted MCP server advertised 1.0.0. An isolated nonce file read through RDC verified that both products reached the same machine. No controller, research job, or device pairing was replaced.

The first 20-round pipe-worker checks measured 2.56× throughput with separate launch/collection and 3.24× with bounded inline completion. Both products verified every worker outcome. A separate 30-workflow controlled delivery suite observed zero Commander failures versus ten RDC duplicate effects; both products passed normal delivery and client reconnect cases. The fixed fault mixture is not an estimate of naturally occurring failures.

Final release results are recorded against source revision `55e71d443d003a1c65ef785911411f559550391b` and runtime SHA-256 `761967b356bb30dc7610b3f3ad5092b5523157696fd36da32fca1ef58e942615` in the `hosted-rdc-rc2-*` reports. Twenty paired rounds measured **2.8007×** staged throughput (95% interval **2.6295–2.8982×**) and **3.1088×** inline throughput (**2.9476–3.3892×**). All 80 product-workflow observations verified, covering 320 worker executions. The benchmark protocol requires all outcomes to verify and the lower bound of a paired 95% bootstrap interval to exceed 2× before its throughput gate passes. The interval describes these repeated trials, not all future workloads.

## Gates and limits

| Gate | Evidence/status |
| --- | --- |
| Real hosted RDC comparison | Executed through OAuth and Streamable HTTP |
| Historical rc.2/0.1.1 2× throughput in the defined execution workload | PASS for those older bytes: personal HTTPS connector 2.067× (95% interval 2.010–2.186×); local plugin 2.80× staged and 3.11× inline. Current 0.1.3 result is above. |
| At least 50% fewer failures under the defined delivery faults | PASS for both personal HTTPS and local routes: 0/30 versus 10/30 failures in each fixed suite (all RDC failures were duplicate effects) |
| Duplicate suppression, caller loss, output draining, artifact verification, cancellation | Automated runtime/MCP regressions |
| Claude Code recognizes the plugin and connects to its MCP server | Observed through `claude --plugin-dir … mcp list` |
| Actual authorized-client conversation using the packaged server | PASS: Codex, eight initial calls and four calls after a new client process connected; all fixture predicates verified |
| Claude model conversation | Not observed; Desktop quota prompted the user-authorized client substitution |
| Actual Claude Desktop extension installation | Not observed |
| Personal authenticated ChatGPT connector | Implemented and connected; fresh ordinary ChatGPT read verified; direct HTTPS write/reconnect/four-worker checks pass |
| Unattended ChatGPT worker conversation | Not passed: with full access selected, nine platform blocks occurred and the deliberate failure worker remained unsubmitted; exact append, four-worker artifacts, and fresh-chat recovery verified |
| Public ChatGPT directory approval | Not submitted or approved |
| Cross-platform CI and extracted final bundle | PASS: six CI jobs; 105 runtime/MCP tests per platform matrix, 17 Chromium fixture tests, extracted-bundle MCP checks |
| Installed Ego Lite and historical Komoot session | Earlier acceptance used a new authorized space; the original uncertain session remains preserved |

The benchmarks use deterministic shell workers, not model-powered agents. The original comparison uses local stdio for Commander and the hosted relay for RDC. The personal connector comparison uses both products' hosted HTTPS routes to the same Mac. Network and scheduling costs contribute to the measured differences. The local-only negative results remain relevant; these results do not show a universal runtime speedup.

Controlled Chromium tests use a real browser and a test-only Ego adapter. They do not certify the installed Ego Lite application or a chat UI. The original rc.1 CI included a Chromium startup timeout; its transient cause was not established. Subsequent passing runs do not erase that observation.

A first rc.2 Linux/Node 24 run failed because a test assumed an acknowledged input would produce shell output within 150 ms. The corrected test sends once, observes durable output with a bounded wait, and always cleans up its owned process. Run `35496170506` remains linked as adverse evidence; run `35496397251` passed all six jobs.

## Personal HTTPS connector evidence

The released connector source is `346ba2324e4427f1e31dda7558646716050175f777525dad97bb2f350fc307e1`. The cloud and pinned Mac installation attested that source during those measurements. The corresponding core runtime digest is `761967b356bb30dc7610b3f3ad5092b5523157696fd36da32fca1ef58e942615`.

The actual personal ChatGPT HTTPS endpoint uses Netlify OAuth/edge routing, a Cloudflare SQLite Durable Object, and an outbound Mac WebSocket. With `ProcessType=Interactive` and precise timers, twenty paired inline rounds measured **2.067×** throughput (**837.415 ms** versus RDC's **1,730.57 ms**; paired 95% interval **2.010–2.186×**). All 40 product workflows and 160 workers verified. The separately frozen delivery suite observed **0/30** Commander failures and **10/30** RDC failures; all RDC failures were duplicate effects. Both products passed normal and reconnect cases. These gates pass for the specified workloads; the fixed fault mixture is not a production failure estimate.

Run `node scripts/verify-personal-connector.mjs` to recompute the reports' predicates and check source/harness hashes. The [throughput report](../evidence/personal-interactive-inline.json), [delivery report](../evidence/personal-interactive-delivery.json), and [acceptance record](../evidence/personal-connector-0.1.1-acceptance.json) preserve the measurements. Verification of a record is not a fresh hosted test or independent certification.

Earlier negative results remain public: the initial polling pilots measured 0.931× and 0.925×; subsequent polling runs measured 1.072× and 0.9361×. The first WebSocket run with default macOS scheduling measured 2.0565× but failed because its lower interval bound was 1.8142×. A standalone Cloudflare run under default scheduling measured 1.8759×. The four-pair interactive-scheduling pilot was exploratory. The final 20-pair result above is the gate-bearing run. Its report records the exact launch profile and verifies it stayed unchanged.

Owner-only OAuth/PKCE, a separate agent credential, immutable intents, durable acknowledgements, and reconnect journals protect the execution path. The installation uses existing Netlify Free and Cloudflare Workers Free accounts, with hard limits rather than paid overages. No paid model API or new subscription was used. Free quotas and the existing ChatGPT account's limits still apply.

The earlier real ChatGPT mutation conversation failed: the model selected the wrong append content, a repeat was denied, and the platform's automatic review blocked worker launches. That adverse record remains unchanged. Protocol and execution benchmark passes do not override the chat result. Fully unattended ChatGPT execution, an actual Claude Desktop extension installation, public directory approval, and independent certification remain unestablished. The connector stays an evaluation candidate.

A connector CI run at `5b2ed2a` failed in the local Wrangler proxy immediately after an unauthenticated request: OAuth registration received HTTP 500 with `Network connection lost`. The same revision's push workflow passed. The negative probes now consume their response bodies and close their client connections; the test also reports the registration status/body explicitly and never retries it. The full 102-test suite passed after this test-only change. Two additional focused comparisons passed under both connection modes, so these observations do not prove a unique root cause. [Run 35510018056](https://github.com/KumarNavish/navish-commander/actions/runs/35510018056) remains adverse evidence. Cloudflare has documented related dev-proxy stream failures, but equivalence to [issue 15203](https://github.com/cloudflare/workers-sdk/issues/15203) is an inference, not established. The deployed connector code was not changed to hide this test failure.

Final cross-version validation exposed a separate reentrant WebSocket error handler on Node 22.18: calling `close()` from the handler could emit another synchronous error and overflow the stack. The listener now removes itself before closing. A bounded regression fails on the prior implementation and passes after the fix; real local workerd tests pass on Node 22.16 and 22.18, and the full suite passes 103 tests. See the [regression record](../evidence/channel-node22-close-regression.json). Remaining jobs in the prior CI runs were cancelled after local reproduction. The final cloud/agent source was redeployed and both hosted benchmark suites rerun. The earlier successful 2.304× source and its reports remain in the `before-node22-fix` records; they are not used to certify changed bytes.

At revision `4099f0a`, all four runtime/platform combinations passed in the push workflow, but its isolated Chromium process did not publish `DevToolsActivePort` within ten seconds. The fixture now allows thirty seconds for startup without retrying any browser action; all 17 browser checks passed locally. The parallel PR workflow's Linux/Node 22 channel test hit its 120-second deadline, and its remaining job was cancelled to retrieve diagnostics. Local emulator requests and shutdown phases now have explicit bounds, phase diagnostics, and teardown that stops the owned server before awaiting its socket close handshake. Both adverse runs (`35511484884`, `35511486692`) remain public. These harness changes do not alter the deployed source or benchmark workload.

Version 0.1.0's post-merge Linux/Node 22.16 run reached `TEST_TIMEOUT: agent shutdown` ([run 35512073992](https://github.com/KumarNavish/navish-commander/actions/runs/35512073992)). The bounded harness exposed that the agent could still await a missing socket close event. Version 0.1.1 settles the connection once on error, stop, or a closed socket, clears timers and acknowledgements, and ignores late messages. Both missing-close regressions fail on 0.1.0 and pass on 0.1.1; the full suite passes 105 tests. See the [shutdown regression record](../evidence/channel-shutdown-regression.json). The final hosted reports were rerun against the new deployed source. Version 0.1.0's 2.528× result remains in `personal-0.1.0-inline.json`; the current 0.1.1 result is 2.067×. Historical measurements are not reused for changed source.

The 0.1.1 extracted test initially reproduced the earlier local dev-proxy HTTP 500 immediately after a body-bearing unauthorized request. Local proxy authentication probes now omit a body, since authentication rejects before parsing it. The in-process handler test still checks an unauthorized body, and fresh unauthenticated JSON-RPC requests to both deployed endpoints returned 401; these checks are recorded in the 0.1.1 acceptance file. All 23 extracted-package tests then passed. No request replay or retry was added to hide an uncertain mutation.
