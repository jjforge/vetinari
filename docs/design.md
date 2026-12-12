# Vetinari — design

This is the current design: the one document the implementation is meant to match. It is written from the operator's model in [`user-guide.md`](user-guide.md) — each section says what the user sees and then what implements it. ADRs under [`adr/`](adr/) record _why_ a decision was taken and stay as history; when an ADR and this document disagree, this document wins and the ADR gets a one-line superseded note. Dated specs are build-time artifacts and are not current truth; they are kept for provenance under [`archive/`](archive/) and are not linked from current docs.

The document has three parts: the system as it should be (§1–§11), the surface inventory that says what is core and what is not (§12), and the consolidation this design asks for — vocabulary, schema, documentation — with the places the implementation diverges today (§13–§15).

---

## 1. Shape

One process per CLI invocation; the working directory selects the project. A campaign is a parent process that spawns one child `run` per issue. Two long-lived host processes exist: the gateway (Telegram) and the dashboard (HTTP), and neither holds state of its own — both read every project live from a pointer registry. A project's config imports `vetinari`, and the CLI resolves that import to the running install, so a project needs no install of its own or any link to it.

The CLI reaches PATH through the wrapper `vetinari install` writes once per machine: a `/bin/sh` script that runs `node` from PATH with the install's absolute tsx loader and `src/cli.mts` — the `gateway install` launch, minus the pinned node — so `vetinari …` works in any directory and needs no `npx`, `npm link`, or global prefix. `src/cli.mts` keeps its `#!/usr/bin/env -S npx tsx` shebang as the in-repo convenience only; it resolves `tsx` from the calling project, so it is not how another project reaches the CLI.

```
                    ┌─────────────── host (~/.config/vetinari/) ───────────────┐
                    │  registry/   (project pointers)     slots  (lease file)  │
                    │  logs/host.jsonl                                          │
                    └────────▲───────────────────────────────────▲─────────────┘
                             │ reads pointers                     │ reads pointers
  ┌──────────────┐   ┌───────┴────────┐                  ┌───────┴────────┐
  │  Telegram    │◄──┤    gateway     │                  │   dashboard    │◄── browser
  └──────────────┘   │ poll · route · │                  │ SSE · pages ·  │
        replies ────►│ drain outboxes │                  │ actions        │
                     └───────┬────────┘                  └───────┬────────┘
                             │ shells `answer` / `prune`          │ shells CLI
                             ▼         in the project root        ▼
  ┌────────────────────────── project (<root>/.vetinari.local/) ───────────────────┐
  │  logs/orchestrator.jsonl   ← the event log: single source of truth for a run   │
  │  parked/<id>.json          ← durable park records (question, session, branch)  │
  │  outbox/<uuid>.json        ← outbound messages the gateway drains              │
  │  worktrees/, logs/agent-*, gate-*, activity-*   ← live-only scratch           │
  │  .env (→ container)   host.env (host only)   routing.json (materialized)      │
  └──────────────────────────▲──────────────────────────────────────────────────────┘
                             │ appends events, writes records
                   ┌─────────┴──────────┐        spawns        ┌──────────────────┐
                   │  campaign (parent) ├─────────────────────►│  run <issue>     │
                   │  plan → waves →    │                      │  (child, 1/issue)│
                   │  integrate → gate  │                      │  container via   │
                   └────────────────────┘                      │  sandcastle      │
                                                               └──────────────────┘
```

Components and the one job of each:

| Component | Job | Lives in |
| --- | --- | --- |
| CLI | parse a mode, run a host command or load the project config, dispatch | `cli.mts`, `cli-dispatch.ts`, `cli-host.ts`, `help.ts` |
| Run loop | one issue in one container: turn → gate → fix → … → green / parked / failed | `loop.ts`, `gate.ts`, `sandbox.ts` |
| Planner | selection → dependency layers → file-disjoint waves | `plan.ts`, `fileset.ts`, `prune.ts` |
| Campaign loop | run waves; integrate; enforce the wave gates; stop or continue; redrive | `modes.ts` |
| Integrator | merge greens one by one; gate the merged base; post-merge hooks | `merge.ts` |
| Wave integration | a wave's whole integration: first pass, the one conflict retry, the late-answer re-admit, conflict parks, merge failures | `wave-integration.ts` |
| State store | event log, parked records, outbox, archive | `event-log.ts`, `state.ts`, `archive.ts` |
| Reducer | event log → issue / wave / campaign / card state — one fold, used everywhere | `campaign-fold.ts` (`reduceCampaign`) |
| Host registry + lease | project pointers; the container-count lease | `registry.ts`, `lease.ts` |
| Gateway | sole Telegram consumer and sender; routes replies and commands to projects | `gateway.ts`, `gateway-service.ts` |
| Dashboard | HTTP over the registry; renders the reducer's output; actions shell the CLI | `dashboard-*.ts`, `status.ts` |

Two rules hold this shape together:

- **The event log is the only durable truth about a run.** The campaign loop decides its next wave by folding the log; the dashboard renders by folding the log; a redrive reconstructs the campaign by folding the log. There is no plan file, no in-memory plan that outlives a wave boundary, and no state the dashboard has that the loop does not.
- **The host processes are dumb.** The gateway and the dashboard hold pointers, not state; any action they offer is the same CLI verb shelled in the project's root. Every recovery is therefore reachable from the terminal, and the host processes are reconstructable from the registry alone.

## 2. Data model

### 2.1 Event log

`logs/orchestrator.jsonl`, one JSON object per line, `{ ts, event, … }`, append-only for the life of a run, moved to `logs/archive/orchestrator-<ts>.jsonl` when the run finishes clean (or on `clear`). Archived logs are kept, never deleted, and render in the dashboard read-only through the same reducer. Gate, agent, activity and dashboard-action logs unwritten for 30 days are swept when a run is archived (not on `clear`), and the `archived` row counts them in `sweptLogs`. `ts` is ISO-8601 UTC; nothing on disk holds a local time. Display converts to the viewer's zone — the browser's for the dashboard, the process `TZ` for the CLI.

The event vocabulary after consolidation (§13.2) is small and uses the user's words:

| Event | Fields | Emitted by |
| --- | --- | --- |
| `campaign-start` | `waves`, `slots`, `name?`, `titles?` (id → title, recorded once), `waived?` (waived file → how many scheduled issues cited it; absent when nothing was waived), `fileKeys?` (id → that issue's resolved file keys before the waiver, for replays; absent when the plan resolved no file-sets) | campaign |
| `wave-start` | `index`, `tasks` | campaign |
| `spawn` | `taskId` | campaign |
| `turn` | `taskId`, `turn`, `summary`, `signal?`, `sessionId?`, `commits?` | run |
| `green` | `taskId`, `branch`, `commits` | run |
| `parked` | `taskId`, `reason`, `detail?` | run (question/stalled/stopped/outdated-agent), campaign (conflict — a retried merge that collided again, §6). A red base is the *wave's* reason and is written, not inferred: `campaign-parked` carries `reason: red-base` for that wave index; no per-member `parked` event is written |
| `failed` | `taskId`, `detail?` | whichever process observes it: the run loop on a throw, the campaign on a child's non-zero exit, the integrator on a merge that fails with no unmerged paths (§6) |
| `merged` | `taskId`, `alreadyMerged?` (set on a redrive's re-log of a green already on the base, which made no merge) | integrator |
| `base-gate` | `index?`, `green`, `detail?` | integrator |
| `wave-done` | `index`, `merged?` | campaign — only when every member is `completed` |
| `grace-wait` | `seconds`, `tasks` | campaign (§5 step 3) |
| `re-admit` | `taskId`, `reason` (`conflict`), `paths`, `base`, optional `gate`, `detail` | campaign (§6) — a green whose merge collided, re-admitted into its wave for one retry by its own agent; logged just before the retry's `spawn`. `gate` and `detail` are set only for a failed per-merge check: `gate` the failing gate's label or command, `detail` its output tail, `paths` empty — except a failed `vetinari-paths` check (§6), whose `paths` are the undeclared `vetinari/` paths. Not a park: no parked record, no notice. The reducer clears the issue's pending green, so it reads in flight and the live tail follows it |
| `campaign-parked` | `index?`, `reason?` (`red-base`, `question`, `stalled`, `conflict`, `stopped`, `outdated-agent` — the wave's reason, written by the code that stopped; `stopped` is an operator stop, §5; `outdated-agent` outranks every other member reason), `detail?` | campaign — a stop marker |
| `campaign-failed` | `index?`, `detail?` | campaign — the other stop marker |
| `campaign-done` | `waves`, `name?` | campaign |
| `prune` | `target`, `removed`, `dropped`, `keepInFlight?` (set when issued against a live campaign's in-flight wave, whose not-yet-started members it kept), `dropTarget?` (set by the `prune` command, never by `--auto-prune`: a conflict-parked target was dropped too, ADR 0005) | the `prune` command; the campaign under `--auto-prune` |
| `graft` | `ids`, `blockedBy`, `fileKeys`, `titles?` | graft |
| `replan` | `waves` (the new waves for the unstarted remainder — the result, not the inputs), `was?` (how many unstarted waves it replaced, for narration) | replan (§5) |
| `redrive` | `fromWave`, `landed?`, `skipped?` | campaign |
| `stop-requested` | `index` (the wave in flight) | campaign (§5) — the first stop request it took; the reducer ignores it, `vetinari stop` reads it to tell a stop already pending (one after the later of the latest `campaign-start` and the latest `wave-start`, with no stop marker after it — a redrive logs no `campaign-start`, so its `wave-start` drops a request from a process that died) |

Diagnostic rows (`gate`, `gate-check`, `gate-result`, `commit`, `tool`, `sandbox-exec`, sandbox setup, hook failures) are activity, not state: the reducer ignores them, the issue sheet and live tail read them. Two rules:

- **An event records what happened, not how to render it.** Titles are recorded once on `campaign-start`; a single-event reader that wants a name looks it up. No presentation state (theme, cosmetic naming offsets) is ever written to the log.
- **State is emitted by the transition that caused it.** The park reason is written by the code that parked, never inferred later from surrounding events.

### 2.2 The issue lifecycle

One state machine, fed by the log, with the five states of the user guide:

```
unstarted ──spawn──► running ──green+merged──► completed
                        │
                        ├──parked(reason)──► parked ──answer / redrive──► running
                        │
                        └──failed──────────► failed ──redrive (after prune/fix)──► running
```

`completed` means merged onto the base. A green that is not yet merged (an answered park that went green outside its wave, or a green pulled out of integration by a conflict) is **`running` with a pending green**, not `completed` — the word for banked work is reserved for work on the base.

Membership is an orthogonal axis — `member | grafted | pruned` — so a chip shows its lifecycle as the dot and its membership as a badge, with no precedence between them.

The fold keeps one record per issue while it runs and hands its readers the per-issue facts as maps derived from those records (ADR 0028). The campaign read is the one reader that assembles a whole issue: it builds each issue's lifecycle from those maps. The campaign queue re-admits an answered park by its parked record, the thing the re-admitted run consumes, not by its lifecycle.

**Phase** is a sub-axis of `running`, never a sixth state, so the five words and the `failed > parked > running > completed` roll-up are untouched. One word ("running") otherwise collapses every distinct thing a running issue can be doing, so an operator cannot tell an agent mid-gate from a green waiting for its wave to integrate. The phase — `starting` (`spawn`), `coding` (`sandbox`/`turn`), `testing · <cmd>` (the `gate` command running now, advancing with each `gate-result`), `filing findings` (the post-green harvest), `waiting to merge` (a pending green), `answered` (an `answered` event: an answer delivered to a park, awaiting the live campaign's re-admit — shown only while the project holds a live campaign lease; with none the issue stays `parked`) — is derived at render from the issue's latest event (§2.1 forbids storing presentation state), shown on the issue row and sheet **in place of** the word `running` (never beside it). The other four states keep their word and carry no phase. It is issue-only: a wave has no single phase, so it is never rolled up, and an archived run renders none.

### 2.3 Park reasons — one enum

`question | stalled | conflict | red-base | crash | stopped | outdated-agent | cleared`. This is the reason on the parked record, the reason on the `parked` event, the reason the reducer exposes, and the reason the dashboard and the docs use. `detail` carries the specifics (which budget, idle vs no-commit, the conflict output, the gate tail, or the stop signal name). The reason selects the recovery affordance:

| Reason | Set by | Resumable by an answer | Needs a redrive |
| --- | --- | --- | --- |
| `question` | run loop on BLOCKED | yes | no — the answer continues |
| `stalled` | run loop on turn budget, idle timeout, or an empty COMPLETE | yes (an answer is guidance) | no |
| `conflict` | campaign when a green's retried merge collides again (§6) — the first collision is retried, never parked | no | yes, after the human resolves it |
| `red-base` | campaign on a red merged base — the wave's reason, carried by `campaign-parked` | no | yes, after fix-forward or prune |
| `crash` | reconciliation (dead process, no stop marker since the latest wave-start) — an in-flight member, or, for a campaign that died between waves (or after `campaign-start`, before its first `wave-start`) with unrun waves left, the next unrun wave | no | yes |
| `stopped` | run loop on SIGINT/SIGTERM/SIGHUP before a verdict (its work is kept) | no | yes — a redrive, or `vetinari run <id>` for a standalone run |
| `outdated-agent` | run loop when the agent call throws the provider's "CLI too old for this model" error (`detail` is that line; only `claude` has a pattern) | no | yes — after updating the agent CLI in the project's sandbox (`vetinari build` for the default Docker image); a redrive, or `vetinari run <id>` for a standalone run |
| `cleared` | the reducer, on the next unrun wave of a stopped campaign (a `campaign-parked`/`campaign-failed` since its latest `wave-start`) whose hold a prune removed — no wave still folds `parked` or `failed` — with unrun waves left. Never logged, never announced; a prune that leaves nothing unrun leaves the campaign `completed` | no | yes |

A `failed` issue carries a **failure cause** instead of a reason, derived from the log with no event field: `merge` when it failed while its green was still pending with no `spawn` since that green (the green could not land for a non-conflict reason — a dirty checkout, a held lock), else `run` (the run ended without a green: it errored or exited non-zero; a `spawn` after a `failed` — a `redrive --override` re-run — starts fresh). The issue's explanation is its latest `failed` event's: `Failed (<cause>): <line>`, where the line is the `detail`'s first `error:`/`fatal:` line, else its first non-empty line. A `run` failure asks the human to read the run log, then `vetinari prune <id>` or `vetinari redrive --override`; a `merge` failure to fix the checkout, then `vetinari redrive`, which lands the kept green.

### 2.4 Roll-ups

Wave, campaign and card states are pure folds of the level below, never stored:

- wave: `failed` if any member failed; else `parked` if any parked; else `running` if any running; else `completed` if all completed; else `unstarted`.
- campaign: the same fold over its waves.
- card: campaign state, with `completed`/`unstarted`/no-campaign folding to `idle`.

One roll-up answers these for every surface that summarises a campaign (the statusline, Telegram's `/status`, the landing card, the v1 API and the project page): the campaign fold over its live waves, the counts per issue state, the wave in flight (the first live wave `running`), the next wave to run (the first live wave not `completed`) and the plan size. A wave a prune emptied is out of the plan, so it folds and counts nowhere, but every surface **numbers** waves the same way: wave _N_ of _M_ is the wave's position among all the plan's waves, the pruned-empty ones included. So with wave 1 pruned empty and wave 2 running, every surface says wave 2 of 3.

A parked record of the **current** campaign's plan keeps the card out of `idle`. When the live log is empty or archived (out of band, say) there is no plan to check against, so every surviving record does. A record outside the current plan, in a closed wave, or from a campaign a newer `campaign-start` superseded does not, and nor does a merged member's record — merged is terminal, so a record that outlived the merge is a stale straggler. The landing card, its cross-repo parked queue and the project page all count by this one rule, so they always agree.

### 2.5 Parked record

`parked/<id>.json`: `{ taskId, parkedAt, reason, detail, branch, sessionId?, question, tgMessageId? }`. Written by whatever parks; never cleared at a wave boundary or at archive; cleared when the issue goes back to `running` (answer, redrive), when the integrator merges it, when `tidy` finds its issue now merged, or when a `prune` drops it (the record only names the work — its branch, worktree and session survive the record's deletion, so a plain prune stays resumable; `--purge` is the rare true-drop that additionally deletes the branch and worktree). `tgMessageId` is stamped by the gateway when announced and is the announce-once guard across restarts; it also lets the gateway rebuild its reply index from disk.

### 2.6 Outbound record

`outbox/<uuid>.json`: `{ id, category, event?, text, enqueuedAt, sentAt?, destination? }`, `category` one of `success | failure | progress | finding`. A question is never an outbound record — it is the parked record (§2.5), which the gateway announces. A run writes; the gateway drains, routes by the project's notify map, and stamps `sentAt`. The stamp follows the send, so delivery is at-least-once: a gateway that dies between the two re-sends the record on restart, because a duplicate is preferred over a lost message. The same holds for a parked record's `tgMessageId` (§2.5): a question announced but not yet stamped is announced again. Unsent records survive a gateway outage and an archive; sent ones are cleared at archive.

## 3. The run loop

`run <issue>` is one container, one branch, one agent session, and returns exactly one of green / parked / failed as its exit code (0 / 2 / 1) — or, when it is refused before it runs (a live campaign owns the issue, the task id is missing, the credentials preflight fails), a **refusal**'s exit `4` (the exit codes are in [`reference.md`](reference.md#exit-codes)). A run **merges nothing**: it banks its commits on `agent/<id>` and stops there — the merge onto the base and the merged-base gate are the campaign's (§6), never the run's. So a green run is banked work on a branch, not a finished issue; its terminal banner says as much (§11) and names `campaign <id>` as what integrates it (suppressed for a campaign's own child run, which is already inside integration).

1. Preflight: the provider's credential key is present in `.env`; the working tree is not already checked out on `agent/<id>` (one run per issue, enforced by git).
2. Create the sandbox: branch `agent/<id>` cut from the base (or reused with its commits if it exists), worktree, container from the `sandbox` provider (by default Docker on `cfg.image`), `setup` commands, the mounts. With `sandbox: hostSandbox()` there is no container: the agent and gates run on the host in the run's own worktree, `hostSandbox({ parallel })` issues at a time, default one (ADR 0028).
3. Prompt: the bundled TDD prompt with the issue text substituted. The prompt tells the agent it does not decide "done", that it ends every turn with a one-line summary, and that BLOCKED-with-a-question is a correct outcome.
4. Turn: run the agent until it emits COMPLETE or BLOCKED, or the idle timeout fires. Log `turn` with the summary and session id.
5. On BLOCKED: write the parked record (`question`), log `parked`, tear the container down, exit 2. On neither COMPLETE nor BLOCKED (the turn hit its iteration limit mid-work): resume once with a prompt to commit and signal — on the same session for a resumable provider, as a fresh run with the prompt appended to the issue text for a non-resumable one — and go to 4. The nudge counts against `maxTurns`; it is sent at most once per run and never on the last turn, after which a no-signal turn takes steps 6–8 like a COMPLETE.
6. On COMPLETE with no commits ahead of the base: park as `stalled` (`detail: no-commit` — an agent that says done and changed nothing is not green). The park's question reads the worktree (`git status --porcelain`) and names its uncommitted changes (the first five paths) rather than calling them no change, and says COMPLETE only when the turn signalled it.
7. On COMPLETE: run the gates (`when`-scoped by the branch's diff; the scoping is logged). Each gate runs under its `timeoutSeconds` (default 3600), and a gate that runs past it is red. Green → log `green`, run the optional findings harvest, exit 0. Red → go to 4 with the gate report attached: on the same session for a resumable provider; as a fresh run with the report and the prior summary appended to the issue text for a non-resumable one. A red gate that exited 126 or 127 adds one sentence to the red-feedback prompt (not the gate report): the gate's command isn't on the member's branch, or isn't executable there — typically a gate the base gained after the branch was cut — so merge the base branch in rather than recreate it.
8. After `maxTurns` red cycles (`config.mts`, default 6 — §9): park as `stalled` with the budget in `detail` (`budget:6`), so `detail` carries the specifics as §2.3 says.
9. On idle timeout (`idleTimeoutSeconds` in `config.mts`, default 600 — §9): park as `stalled`, `detail: idle`. On anything else thrown: log `failed`, exit 1. `answer <issue> "<text>"` re-enters step 4 on the parked session with the answer as the prompt (resumable providers), or posts the answer as an issue comment and re-enters step 3 fresh (non-resumable providers, which re-read the issue).

## 4. Planning

`campaign <selection>` turns a selection into waves before anything runs:

1. **Expand**: numeric tokens are ids; a non-numeric token is a label expanded through `listByLabel` to the open issues carrying it that are *work* — an issue whose tracker type is `Epic` (a container that owns no work, `docs/issue-conventions.md`) is never scheduled, even when it carries the label. Then any selected issue that is **already merged** is skipped: one whose campaign merge commit (subject exactly `campaign: merge agent/<id>`) is reachable from the base. The label cannot be trusted at a campaign boundary — a red-base park never relabels, and a green relabel can race the next launch — and the agent branch is gone once merged, so the merge commit is the proof. Each skip is named in the provenance (`#N looks already merged (merge commit <sha>) — skipped`), never silent, and counts as a satisfied blocker for the rest of the selection, exactly as a `pending-verify` one (step 2). `--include-merged` plans such an issue anyway (one reopened after a failed verify). `--override` does no planning, so it does no skip.
2. **Restrict and layer**: fetch each issue's _open_ blockers through `blockedBy`; keep only edges inside the selection; topologically layer. An issue with an open blocker outside the selection is unreachable — reported, and dropped with its dependents. A closed blocker does not gate, and neither does a `pending-verify` one: its work is already on the base (`docs/issue-conventions.md`), so it is treated as satisfied and named as such in the provenance.
3. **Partition**: resolve each issue's file-set (`fileSet`, default: the `Touches:`/`Creates:` marker line → fileKeys — a `Touches:` cite resolved to its tree path and validated, a `Creates:` cite's directory resolved against the tree's directories), and drop every fileKey exactly equal to a `waivedFiles` entry before partitioning — a waived file never collides, and the plan names each one with how many issues cited it; then place the issues one at a time, with no layer barrier. Each step takes, among the issues whose in-selection blockers are all placed, the one whose fileKeys collide with the most other issues in the selection (ties keep selection order), and puts it in the earliest wave after its last blocker's wave that shares no fileKey with it, appending a wave when none fits — so a dependent can join a wave its blocker's layer-mates spilled into. Placing the most-colliding first keeps them from each claiming a wave of their own late in the walk. The walk decides placement only; each wave lists its issues in selection order. FileKeys are resolved paths, compared exactly as paths — a key with no `/` is a repo-root path, so it collides only with itself. A cite that names no one path (an ambiguous cite, a bare `Creates:` cite, or a `Creates:` cite whose directory matches several tree directories) keys to a **bare key**, marked in its spelling as `*/<name>` ("this name in any directory", ADR 0023), which collides with any key of that name. This file-disjointness is the default (`fileOverlap: "strict"`); a project that opts in with `fileOverlap: "allow"` (ADR 0025) still resolves every file-set — so the under-specified halt is unchanged — but skips the placement walk: its waves are step 2's dependency layers alone, and the plan lists each co-wave pair whose fileKeys collide (`overlap allowed: #<a> and #<b> share <key>`) and bounds the wave count by dependency depth. A real collision is left to integration's retry (§6), and a clean merge that breaks the build to the merged-base gate.
4. **Under-specified halt**: an issue whose file-set is not confident stops the plan and asks — drop it (and dependents) or fail so the issue can be fixed. A non-interactive run pre-decides with `--on-underspecified`.
5. Print the plan with per-issue provenance (`--dry-run` stops here); record it on `campaign-start`.

The planner is pure over injected resolvers, and `graft` places with the same rule (earliest wave after its blockers that shares no fileKey) into the earliest unstarted wave. Under `fileOverlap: "allow"` a graft drops the fileKey check — the earliest unstarted wave after its blockers — and its event carries `fileOverlap: "allow"` so the fold replays it the same way; a graft event without the marker replays file-disjointly.

## 5. The campaign loop

The loop runs on the checked-out base branch and refuses to start anywhere else. At every wave boundary it re-folds the log to get the remaining waves, which is how prune, graft and replan events take effect without a mutable plan.

**Re-planning.** `vetinari replan` recomputes the waves of the campaign's *unstarted* members from the current config and tracker (ADR 0022) — a fixed file marker, a better `fileSet`, a new `waivedFiles` entry — without a stop and relaunch. Started is wave-level: every member of a wave that has had a `wave-start` is started, so completed, in-flight, parked and failed members keep their waves; a graceful stop's parked wave never started and is re-planned. It reads each unstarted issue's current file set (less waived files) and open blockers — a blocker that has started or merged in the campaign is satisfied, a closed or `pending-verify` one too — and places them with the planner's rule (§4 steps 2–3). It never adds or removes an issue. It refuses whole, logging nothing, if any unstarted issue has no confident file set or an open blocker outside the campaign (naming each, with the `graft`/`prune` that fixes it) or a blocker cycle among them, and if a `graft`, `prune`, `wave-start` or `replan` was logged while it computed. An unchanged result logs nothing; `--dry-run` prints both plans and logs nothing. Otherwise it logs `replan { waves }`, which the fold applies by keeping every started wave at its index and replacing the tail — skipping a named member that has started or left since, and putting an unstarted member it does not name (grafted since) in a trailing wave. A pruned member of a replaced display wave moves to a trailing display-only wave, and a graceful-stop hold is recomputed from the new wave it names. A live loop runs the new waves from its next boundary; a stopped campaign's next redrive runs them.

For each wave:

1. Log `wave-start`; notify.
2. **Drain.** Spawn a child `run` per issue as the host lease allows (§8). A park or failure frees its slot at once and never aborts a sibling. The wave is drained when every member has an outcome.
3. **Re-admit.** An answer is *delivered*, not run: `answer` writes the text into the parked record and marks it answered. While a campaign process is live, it is the campaign that re-admits the member — re-queued with the answer as its prompt, spawning when a slot frees, its earlier outcome discarded — so no second process ever runs the issue beside the campaign. With no live campaign, `answer` runs the redrive (§7), which does the same. A parked member may be re-admitted more than once; a second park is a park, not a loop. At the end of the drain, a member parked as `question` or `stalled` holds the wave open for up to `parkGraceSeconds` (`grace-wait` is logged; an `outdated-agent` member never does — it has nothing to answer); an answer in that window re-admits it into *this* wave, expiry falls through. Whatever `parkGraceSeconds` is, the campaign re-checks once more after integration, before it parks: a parked member answered since the drain — after the window, say, during integration — re-runs with its answer in *this* wave, and its green goes through one more integration pass, as a merge-conflict retry's does (§6). A member answered after that last check is left to `answer`'s own path.
4. **Integrate** the greens (§6), including the one in-wave retry of a merge collision.
5. **Resolve.** The wave is done only when every member is `completed`, in this order:
   - any member `failed` → log `campaign-failed`, notify, exit non-zero (failure outranks a red base or a park, §2.4);
   - the merged base red → log `campaign-parked` (the wave's reason `red-base`), notify, exit non-zero;
   - any member `parked` (question, stalled, conflict, stopped, outdated-agent) → log `campaign-parked`, notify, exit non-zero. An `outdated-agent` member outranks every other member reason: the wave's reason is `outdated-agent` and the notice says to update the agent CLI in the project's sandbox (`vetinari build` for the default Docker image), then `vetinari redrive`. A conflict that strands dependents in later waves is named in the notice; `--auto-prune` prunes the stranded closure instead of stopping — it decides what happens to the *dependents*, never whether the conflicted member itself holds the wave;
   - otherwise log `wave-done` and continue.
6. On the last wave: log `campaign-done`, notify, archive the run, exit zero. Once the campaign is running, every exit code is set by its outcome: zero only for `campaign-done`. A campaign refused before it runs (no ids, the interactive under-specified stop, a missing resolver) has no outcome and exits `4`.

**Stopping.** An operator stops a running campaign with `vetinari stop` (which signals the campaign process the project's lease names) or a signal on the campaign itself; the campaign's handler decides, and each child `run` sits in its own process group so a terminal's Ctrl-C or hang-up reaches only the campaign. The first stop request logs `stop-requested`.

- **Graceful** (`stop`, a first SIGINT): no wave starts after the one in flight. That wave drains, integrates (a merge-conflict retry runs to its verdict as part of the drain, §6), gates and resolves exactly as above (skipping only the grace wait), so a failure, red base or member park stands with its own reason. If the wave closes and was the last, `campaign-done` as normal; otherwise log `campaign-parked { index: <next wave>, reason: stopped }` before its `wave-start`, notify, exit `2`. A request outside a drain is handled the same way.
- **Now** (`stop --now` → SIGTERM, a second SIGINT, or SIGHUP): spawn and re-admit nothing more, SIGTERM every child `run` (each parks itself `stopped` with its worktree kept, exiting `2`) and wait for them all — a run the signal kills before it can park itself (still booting, or exiting after its verdict) is parked `stopped` by the campaign, unless it already reached a verdict (`green`, `parked`, `failed`), which it keeps; skip the grace wait, integration, the changelog fold and the labels (a now-stop during a merge-conflict retry stops that retrying child the same way, and the second integration pass is skipped); then log `campaign-parked { index: <in-flight wave>, reason: stopped }`, unless a member `failed`, which still outranks it (`campaign-failed`). A now-stop never breaks into integration — outside a drain it is a graceful one.

A `campaign-parked{stopped}` is a wave-level hold on the wave it names (like `red-base`), so the campaign reads `parked`, not idle or crashed; that wave's next `wave-start` clears it. A `vetinari redrive` resumes it (§7).

The exit is deliberate: a paused campaign holds no container budget and no state that is not on disk, so keeping a process alive to wait for a human buys latency, not correctness. The durable path (§7) is the mechanism; the grace window (`parkGraceSeconds`, §9) is an optimization on top of it — a fast answer means the wave never parked at all — and is part of this plan, not a maybe.

## 6. Integration

For a wave's greens, in order:

1. `git merge --no-ff agent/<id>` onto the base. A failed merge aborts **that merge only** (any merge in progress is aborted; merged work stays merged) and integration continues with the next green. The unmerged paths, read before the abort, say what it was:
   - **A conflict** (unmerged paths present): the issue is a collision — its branch, worktree and session intact, nothing parked yet.
   - **Any other failure** (no unmerged paths — a dirty tree, a held `index.lock`): not something the agent can resolve. The member is logged `failed` with the merge output and the wave resolves as for any failed member (§5 step 5). It is never retried and never parked.

   **The per-merge check.** When a gate is flagged `perMerge`, a merge that succeeds is checked before it counts: the flagged gates run on the base (in a sandbox, logging `gate`/`gate-result` but not `base-gate`; its `gate-result` rows carry `perMerge: true`, so the merged-base gate total never counts them). Red → the member's merge is undone with `git reset --keep` to the commit recorded just before it — the merge is the newest commit then, so the undo takes out only the member being integrated and never resets past it; `--keep`, not `--hard`, so unrelated edits in the operator's checkout survive (it refuses rather than clobber them). Members already merged stay merged, and integration continues with the next green. The member is a collision like a conflict, with no paths and the failing gate (its label, else its `cmd`) and the tail of its output. `merged` is logged only after a green check, so the log never says merged for an undone merge. This attributes a co-wave break that each green passes alone (a redeclared identifier, a stale caller of a changed signature) to the member that brought it, instead of parking the wave `red-base`. A green already on the base (a redrive after a crash between a merge and its check) gets no check and no undo — its merge may no longer be the newest commit — but forces the full gate of step 2, so that tree is still checked. Flag only fast checks (a typecheck or lint that compiles the tests); with no flagged gate, integration is as described without this paragraph.

   **The vetinari-paths check** (ADR 0026). Built in and always on, it runs on every merge that succeeds, just before the `perMerge` gates: `git diff --name-only --no-renames` from the pre-merge commit lists the paths the merge changed (with `--no-renames`, a move out of `vetinari/` still shows its `vetinari/` side), and every one under `vetinari/` must be **declared** — matched, the way the planner matches fileKeys, by a key the issue's file-set resolves to. `vetinari/config.mts` is imported on the host by every later CLI process, campaign children included, so an agent's change there is host code execution that only a human-written brief may authorize. The issue is fetched **live** on each pass that needs it (only a merge touching `vetinari/` does), never taken from the plan, and always resolved with the default resolver, whatever the project's `fileSet` — the check is about files, and a package-scoped resolver's keys are directories — without `waivedFiles`; if the issue can't be read, the merge is undone before the error ends the campaign, so a redrive checks it again; only an explicit `Touches:`/`Files:`/`Creates:` marker line declares — with none, the issue declares nothing, never the whole-body fallback's prose cites. An undeclared path is a failed per-merge check: the merge is undone with `git reset --keep` exactly as above, the `perMerge` gates do not run on it, and the member is a collision with the gate `vetinari-paths` and the undeclared paths as its `paths`. Paths outside `vetinari/` are not checked. A green already on the base is not checked either.
2. When all greens are merged, run every gate on the base. Red → the wave is parked as `red-base`: everything stays merged, the base sits red and is never pushed or built on, and the campaign stops. The machine never guesses a culprit — none is knowable when every branch was green alone. A red base outranks a collision: no retry starts.
3. **Retry each collision once** (base green, or nothing merged to gate). Each collided issue is re-admitted into the same wave by its own agent: log `re-admit { taskId, reason: conflict, paths, base }` (`base` is the base commit once this pass's merges have landed; a failed per-merge check adds `gate` and `detail`, the output tail, with empty `paths` — a failed vetinari-paths check carries its undeclared paths), then spawn it — a resumable provider resumes the green's last session with a conflict prompt, a non-resumable one re-enters fresh on the kept branch with the prompt added to the issue text. The prompt names the paths and the base commit: merge the base into the branch, resolve the conflicts, keep the issue's acceptance criteria satisfied. A failed per-merge check gets its own prompt — the merge into the current base fails `<gate>`; merge the base into the branch and fix it — naming the gate, its output tail and the base commit; a failed vetinari-paths check's prompt instead names the undeclared `vetinari/` paths and tells the agent to drop those changes from its branch, since its brief does not declare them. A retry is not a park — no parked record, no `parked` event, no notice. The retry's own verdict stands (a question parks `question` with the usual grace wait, a stall `stalled`, an error is `failed`); a green retry goes through a second pass of steps 1–2. Only a **second collision** parks the issue as `conflict` (the parked record, `parked{conflict}`, the notice, the `redrive` path and the stranded-dependents handling of §5) — for a failed check, with the gate's output as the `detail` and the question ``Merge of <branch> fails <gate> — fix it on the base, then `vetinari redrive`.``, or for a failed vetinari-paths check ``Merge of <branch> changes <paths>, which #<id>'s brief doesn't declare — declare them on the issue's marker line and `vetinari redrive`, or merge it by hand.`` — and a red base on the second pass parks the wave `red-base`. There is one retry per integration and no config switch. A crash mid-retry leaves the issue's green work on its branch, unmerged; the redrive reconciles it as a crash (§7) — the `re-admit` put it back in flight — resuming its session on that branch, and integrates the green it reaches, where a fresh collision gets its own single retry.
4. Green → post-merge steps on the green path only, once, after the last integration pass: delete merged branches and worktrees, run the configured post-merge hooks (advance a tracker label; fold changelog fragments — §12 makes both optional hooks; a failing `onIssueMerged` call is tried up to three times with backoff, then logged `issue-merged-hook-failed`, so a handler must be idempotent), log `merged` per issue. A retried issue that merged gets them like any other.

## 7. Redrive

Redrive is the umbrella act of picking an unfinished campaign back up: reconcile what the log says, then continue. `answer` triggers it implicitly for a `question` or `stalled` park; `vetinari redrive` triggers it explicitly after a prune, graft, fix-forward, crash, failure, or stop (§5). Resume-from-here is one path through it, not a separate concept — the CLI, dashboard, notices and glossary all say _redrive_.

Reconciliation, per member of the first wave that is not fully `completed`:

| Member state | Redrive does |
| --- | --- |
| `completed` | nothing — never respawned, never re-merged |
| green but unmerged (answered park, conflict-parked green) | integrate it (§6) without an agent |
| `parked(question)` / `parked(stalled)` with an answer (record marked answered) | re-enter the run loop with the answer as the prompt |
| `parked(conflict)` after the human resolved it on the base | integrate |
| `parked(red-base)` after a fix-forward | re-gate the base — even when nothing new merges — then continue; when the re-gate is green, every member of the wave merged onto the base (including those merged before the park) gets the merged hook (`onIssueMerged`) once |
| `parked(crash)` | treat as unstarted if no commits, else resume the session |
| `parked(stopped)` | re-run — a stopped record never holds the wave; the child consumes it, resuming the session when it can |
| `parked(outdated-agent)` | re-run, exactly as `parked(stopped)` — without updating the agent CLI it parks `outdated-agent` again |
| `failed` | refused — prune it or fix it first; redrive names it. `redrive --override` re-runs it instead (the only meaning `--override` has on redrive) |
| `pruned` membership | skipped |
| `unstarted` / `grafted` | run |

A redrive also re-gates the merged base when a real `merged` (one not marked `alreadyMerged`) has no `base-gate` after it — the campaign died between a merge and its base gate, so the merged work was never proven. The forced gate behaves as any merged-base gate (green completes the wave and fires the merged hook for its already-merged members, red parks it `red-base`), and the terminal prints a re-gating line before it.

Then the loop continues from that wave as in §5. Redrive is idempotent against a human who answers twice or answers something a prune already removed: an answer for an issue that is not parked is reported and ignored. A redrive refuses to start while a campaign process for the project is live (the lease says so); an answer then only delivers (§5 step 3). Whichever process finishes the last wave archives the run. A fresh `campaign` (not `--dry-run`) over a leftover campaign parked `red-base` refuses, naming the parked wave and pointing at `vetinari redrive`: launching fresh would archive the park out from under the redrive and plan its merged members again. `--supersede` archives it and starts fresh anyway; every other leftover (failed, crashed, question/conflict-parked) is still superseded by a fresh campaign. Crash is recognised by liveness — a campaign process that is gone with no `campaign-*` stop marker since its latest `wave-start` — and is reconciled to `parked(crash)` on the next read, never stored as a separate status.

## 8. Concurrency

- **`MAX_CONCURRENT_CONTAINERS`** is a property of the host: an env var or a file in the host config dir; unset resolves to a machine-derived default, never unbounded.
- **`containerShare: high | medium | low`** is a project's declared cut when projects contend: a floor of one per active project while the ceiling has a slot for each, a weighted share of the remainder, never preemptive. When more projects contend than the ceiling has slots, the heaviest are seated and the rest wait — the ceiling is never exceeded to honour the floor. A lone project fills the ceiling.
- **The lease** is a file under the host config dir that every run reads and writes directly: what each run holds, its share, its liveness, and its kind (a campaign or a standalone run). A run takes a container only when under its share; it releases on park, finish or death (a dead holder's containers are reclaimed on contention). A busy run drains to a smaller share as turns finish rather than being killed. The campaign-liveness guard (§5 step 3, §7) matches only a live *campaign* lease, so concurrent standalone runs share the ceiling without one being read as a campaign. A campaign holds its lease from start to finish, at zero demand between waves (so the slots free for other projects while it integrates, gates and plans) — the campaign-liveness guard therefore covers integration and gating too, and a fresh campaign launch is refused while one is live.

The gateway is not the allocator; a gateway-spawned `answer` takes a slot like any run.

## 9. Configuration

Every item is placed by three questions — scope (host / project / run), secret or not, and whether it crosses into the container — and the answers name the file:

| Home | Holds |
| --- | --- |
| host env / host config dir | `MAX_CONCURRENT_CONTAINERS`; the registry; the lease; the host log |
| `vetinari/config.mts` (committed, no secrets) | `project`, `image` (required unless `sandbox` is set), `sandbox` (the sandbox provider factory, default Docker on `image`), `baseBranch`, `gates`, `setup`, `mounts`, `agent`, `maxTurns` (default 6), `idleTimeoutSeconds` (default 600), `parkGraceSeconds` (default 0), `containerShare`, `hostEnv`, `promptFile`, `branchPrefix`, `stateDir`, `setupTimeoutMs`, `toolchainProbe`, `festiveWaveNames` (cosmetic, optional); the tracker seams `fetchTask`, `blockedBy`, `listByLabel`, `fileSet`; `waivedFiles` (files co-wave issues may both edit); `fileOverlap` (`strict`, the default, keeps waves file-disjoint; `allow` layers them by dependencies alone, ADR 0025); the hooks `reportFinding`, `onIssueMerged`, `postComment`; comms `destinations`, `notify` |
| `.vetinari.local/.env` | **the container gate** — only the agent provider's credential |
| `.vetinari.local/host.env` | host-only secrets — this project's Telegram bot token and chat (per project; projects may share a bot or not) |

`vetinari/tsconfig.json` (committed) extends `.vetinari.local/tsconfig.json` (machine-local, kept pointing at the running install by the CLI), so a project's config type-checks with no install of its own.

Invariants: the container gate is exactly one file; the gateway persists none of the project layers; `hostEnv` values are non-secret. A Copilot agent run also mounts its issue's `.vetinari.local/copilot/<task-id>/` read-write at `~/.copilot`: the agent's own session state, like its worktree, holding no credential (ADR 0024). It is removed when the issue's branch is dropped (merged, or purged by `prune --purge` / `tidy --apply`). `init` scaffolds the layout; `migrate` moves a pre-layout project once and does not accumulate shims for later renames (§13.1).

## 10. Communications

- A run never talks to Telegram. It writes an outbound record (§2.6) in one of four categories — `success`, `failure`, `progress`, `finding` — optionally with an event name (`progress:wave-start`). A question is a parked record; the gateway announces it under the `question` routing key.
- One bot per project: its `host.env` names the token; `destinations` choose chats and threads on that bot. The gateway is the one process that consumes each bot (Telegram allows one consumer per bot) and the sole sender, so any number of projects and bots share one gateway. Each tick it reads every registered project live: credentials from `host.env`, routing from the materialized `routing.json`, the outbox, the parked records. It announces new parks once (stamping `tgMessageId`), drains outboxes, and runs one poll loop per distinct bot, which hears every chat that bot's projects use — each default chat and every named destination.
- A project's `notify` map routes `category` or `category:event` to a named destination `{ chat, thread? }`, with `*` as default; with no map everything goes to the project's default chat. `question` must resolve to exactly one destination because the gateway watches it for the reply, and the park announcement goes there — not unconditionally to the default chat. A project with no credentials is skipped and its outbox simply fills.
- A reply to a question message routes by `(bot, chat, messageId)` (a Telegram message id is unique only within a chat) to the project and issue, and the gateway shells `answer` in that project's root. `/status` and `prune <issue>` (preview, then `yes`; `prune <project> <issue>` when several projects share the bot) are the only commands.
- Every notice uses one skeleton: header (`<emoji> <project> · <STATE> · <context>`), one signal line, and the exact recovery command where there is one.

## 11. Dashboard

The dashboard is a read-mostly HTTP server over the registry (no gateway needed):

- **Exposure**: the dashboard is **unauthenticated by design** and binds loopback by default. Remote access is supported only over a private overlay network (Tailscale, WireGuard) or behind an authenticating reverse proxy the operator runs; there is no token or login. What the server guards against is the browser-borne request and the agent container on the same host, with checks at its single request entry, ahead of every route. First, a request whose remote address is inside a subnet of the Docker network agent containers run on (the default `bridge`, listed live from `docker network inspect`) is a 403 whatever its headers — an agent is a script that can forge them — while a proxy or sidecar on its own Docker network is admitted, and when Docker cannot be listed nothing is refused. Then the `Host` (port ignored) must be an IP literal, `localhost`, or a name in `VETINARI_STATUS_ALLOWED_HOSTS` — defeating DNS rebinding — and a present `Origin` (`null` included) must be `http://<Host>` or `https://<Host>` — defeating a cross-site POST; either failure is a 403, and a request with no `Origin` passes. A non-loopback bind prints a one-line warning and is never refused.
- **Landing**: counters, a card per project (its card state, its wave — the wave in flight, else the next wave to run, numbered as §2.4 numbers it — counts — an idle card shows the last run's outcome, campaign name and finish time, and opens the project page with that run first), the cross-project parked queue, a recent-events feed.
- **Project page**: the campaign's waves and issue chips; parked cards lifted to the top; archived runs listed beneath, opening read-only. A stopped campaign (the same answer the `parked` listing and `/status` read, with liveness off the page's lease probe) heads the page with one line: that it stopped, at which wave (numbered as §2.4 numbers it), why, and the move that resumes it — for a park, its reason, its holding issues and its detail's first line (a longer detail expands from it); for a failure, each failed issue with its cause, its error line (expanding to the whole detail) and its move. Each issue it names opens that issue's sheet. While a campaign process holds the lease the line never shows.
- **Issue sheet**: state and reason, elapsed, the turn log (the agent's one-line summaries), and exactly the issue-level moves the reason allows: reply (question/stalled) and prune. A `running` issue reads its **phase** (§2.2) in place of the word, on the row and the sheet alike; every other state keeps its word. Each action POSTs to a route that shells the CLI verb in the project root; nothing is decided in the server.
- **Campaign controls** live on the project page, never on an issue: **graft** while the campaign is unsettled, and **redrive** — a risky, whole-campaign action — rendered greyed-out with the reason unless it is safe (the campaign is stopped: `campaign-parked`, `campaign-failed`, crashed, or stopped between waves — a wave completed and a later wave, one not wholly pruned, not yet entered, as a prune of a wave's last unfinished member leaves it — and no campaign process for the project holds the lease) and confirmed in a dialog before it POSTs; and **stop** — available while a campaign process holds the lease (greyed with the reason otherwise), offering a graceful stop (the wave in flight finishes and merges) or **stop now**, confirmed in a dialog before it POSTs; a stop already pending reads as pending until the campaign parks `stopped`.
- **Risky controls read risky.** A control that discards or re-runs work — prune, redrive and stop now — wears the risky-action coral (appendix A): prune and redrive on their enabled button and confirm surface, and Stop on its Stop now button alone. The Stop button and Stop's confirm dialog stay neutral (the plain accent and a neutral border), because that dialog is shared with the graceful "Stop after this wave" it normally offers, which loses no work — and it stays neutral even while a stop is already pending, when only Cancel and Stop now remain. An additive control (graft) wears the plain accent. Colour is never the only channel: the confirm dialog and the disabled-with-reason state remain the load-bearing guards.
- **Live tail**: per-agent activity projected from the agent's run stream, live-only.
- **External API**: an outside consumer reads `GET /api/v1/projects`, `GET /api/v1/campaign?project=<name>` and the `GET /api/v1/events` change doorbell — read-only, in the orchestrator's status vocabulary, built by its own mappers, path-prefix versioned and additive-only within v1, its shapes pinned by a contract test ([ADR 0027](adr/0027-external-consumers-read-a-versioned-api-v1.md), [`docs/api.md`](api.md)). The dashboard's own `/api/*` routes are not a contract and change with the UI.
- **Terminal output** (the CLI's own view): human-readable lines only — plan, wave progress, stop reason, resume command. JSONL goes to the log file and to `--json`; it is never the default screen output.
- **Live updates**: the server watches each project's logs directory and pushes SSE; the client patches in place. Each connection tails each project's log from a byte offset, reading only what was appended, and reads it from its start when it shrinks or is replaced (an archive). Every connection also rings the client once — an unnamed frame emitted on connect, after the offsets are seeded and the watchers armed, so the client re-fetches without waiting for the next append. This heals any gap the client was not listening across (a reconnect after a drop, or events landing between the page render and the stream opening); an offset seeded to the log's end covers only what arrives after, so without the ring a reconnect would seed past the gap and leave the grid stale until the next append. The ring is unconditional (first connect included) and one per connection, not per project. Because a backgrounded tab can have its stream silently closed by the OS with no error event and a lying `readyState`, the client does not trust the stream to notice: a page re-shown after being hidden longer than a short threshold forces a fresh connection, whose own ring then re-fetches and re-seeds — so the grid, tail and host pane all come back live without a manual reload; a briefly-hidden page does not reconnect. The live-bar's freshness readout promises **page liveness** — it reads `last activity Ns ago`, counting from the last moment any live surface (a soft-refresh, the live-tail, the host log) visibly appended — not that the wave grid is current; before the first activity it shows a quiet `—`. State → visual mapping is a set of pure reducers with node tests; colour follows state by one rule set (appendix A). Nothing animates except the running dot and the live indicator.

## 12. Surface inventory — core, optional, and not ours

The user guide names three properties as the value. This table sorts every current surface by whether it serves them. "Optional" means it stays, off by default or out of the primary docs; "retire" means the design asks for its removal; "hook" means it becomes a config seam rather than built-in behaviour.

| Surface | Verdict | Reason |
| --- | --- | --- |
| `init`, `install`, `build`, `baseline`, `run`, `answer`, `campaign`, `redrive`, `prune <issue>`, `graft`, `replan`, `stop`, `parked`, `clear` | **core** | the loop, the six moves, and re-planning the unstarted waves |
| `gateway` (+ `install/status/start/stop/restart`), `tg-test`, `status` | **core** | where the user sees and answers things |
| `campaign --dry-run`, `--name`, `--on-underspecified` | core | planning is the safety net |
| `--auto-prune` | optional | a policy flag on one park reason |
| `campaign --override` (hand-typed waves, invariants skipped) | optional, advanced | an escape hatch; out of the guide |
| `prune <issue> <batch…>` (launch a fresh reduced campaign) | **retire** | a second meaning on one verb; `campaign --dry-run` + editing the selection covers it |
| `fileset-check` | **retire** as a mode | `campaign --dry-run` now reports every selected issue's resolved file-set and `confident` verdict (not only NOT-confident ones), through the same function |
| Festive wave names (`festiveWaveNames`, cookie, host cursor, `festiveOffset` on the event) | **optional**, rework and remove bugs | cosmetics that reached the durable log and the host lease |
| `demo create/remove` | **retire** as CLI modes | a dev fixture; becomes `make demo-create` / `make demo-remove` calling the same `demo.ts` functions — out of `--help` and the Modes table |
| `host log` | optional | diagnostics; reference only |
| `registry remove`, `tidy` | optional | reconciliation tools; reference only |
| `statusline`, `statusline install/uninstall` | optional | an editor integration; its own doc |
| `changelog collect` + fragment fold at merge | **core** | the merge-conflict fix for a shared changelog: agents write `changelog.d/<id>.md`, the integrator folds a wave's fragments in one commit; enabled when the project has a `CHANGELOG.md`. The separate section-lint and its shell tests are what can go |
| `onIssueMerged` (label hop), `reportFinding` (harvest), `postComment` | hook (as today) | tracker workflow stays behind seams |
| Agent providers: `claude`, `pi`, `codex`, `copilot` | core seam | resumable; park → answer works. Copilot keeps its session in the issue's `.vetinari.local/copilot/<task-id>/`, mounted at `~/.copilot` (ADR 0024); its setup is in the guide |
| Providers `cursor`, `opencode` | optional, **experimental** | non-resumable; a park cannot be answered without `postComment`; they stay out of the guide until the loop is whole |
| Telegram `destinations`/`notify` routing | optional | the one-chat default is the documented path; routing is reference |
| Live tail / activity stream | core | answers "what is it doing right now" — the question every operator asks first; live-only |
| Archived runs | core | "come back and see what happened" |
| `.out-of-scope/` decisions | fold into the non-goals here | decisions belong in one place |

## 13. Consolidation this design asks for

### 13.1 One vocabulary, then stop renaming

The codebase carries every layer of its own history: `carve`→`prune`, `campaign-plan`→`campaign --dry-run`, `queue` (removed as a mode, kept as an event prefix), `dispatch`/`attend`→`gateway`, `QUEUE_SLOTS`→`MAX_CONCURRENT_CONTAINERS`, `hostWeight`→`containerShare`, `orchestrator.env`→`host.env`, `batch` (events) vs `wave` (everything else), `quarantined`/`wave-parked`/`interrupted`→`parked`+reason, `resume` vs `redrive` — and three different park-reason enums (`blocked | budget | idle-timeout | no-commit` on the record, `question | conflict | red-base | stalled` in the reducer, `question | conflict | red-base | crash` in the glossary). The README still explains quarantine and wave-parks in the retired words; the specs are written in `carve`; `migrate` knows six renames.

The ask: adopt the user guide's words everywhere — **wave, parked + one reason enum, failed, completed, prune, graft, redrive** — in one pass across code, log, dashboard, notices, glossary and docs, with a single alias table in the log reader for archived logs. Then treat a rename as a breaking change that needs a stated user-facing benefit, and stop adding compatibility shims to `migrate`.

### 13.2 One event schema

Rename the events to §2.1's set (`campaign-batch`→`wave-start`, `queue-*`→`spawn`, the three `wave-parked` sites and the `quarantined` event→`parked` with a reason, an explicit `failed`, `campaign-parked`/`campaign-failed` as the two stop markers). Record `name` and `titles` once on `campaign-start` and drop them from every wave event. Remove `festiveOffset`. Retire the `quarantined` and `wave-parked` events.

### 13.3 One documentation set

Today the current design is spread over the README (5.7k words, half of it a modes table and operating prose), a 60-term glossary that includes dashboard widgets, seven guides, twenty ADRs that amend each other in chains (0013 → 0017 → 0019 → 0020), ten dated specs in retired vocabulary, two out-of-scope notes, a normative colour spec, and design rules recorded only in issue comments. A reader who wants "the current rule for what stops a wave" must read four ADRs and an issue.

After consolidation:

| Document | Role | Rule |
| --- | --- | --- |
| `README.md` | the pitch and the first hour: what it is, quickstart, pointers | ≤ 1,500 words; no modes table |
| `docs/user-guide.md` | the operator's model (this design's source) | the words here are the vocabulary |
| `docs/design.md` | this document — current implementation truth | updated in the same change as a behaviour change |
| `docs/reference.md` | CLI modes (generated from `help.ts`), config fields, files on disk, env vars, event kinds, Telegram routing | the only exhaustive list; the README/help drift test points here |
| `docs/operations.md` | gateway as a service, upgrading, status line, tidy | the "how do I run it on a host" material from `gateway.md`, `upgrading.md`, `statusline.md` |
| `CONTEXT.md` | glossary of _domain_ terms only | terms that appear in the user guide; no UI widgets, no retired entries, no testing terms |
| `docs/adr/` | history: why a decision was taken | frozen; a superseded ADR gets a one-line pointer to the design section; a new ADR only for a genuinely new decision, and the design doc changes in the same commit |
| `docs/specs/` | build-time artifacts | moved under `docs/archive/`; not linked from current docs |
| `docs/issue-conventions.md`, `docs/changelog-conventions.md`, `CLAUDE.md` | process for working on this repo | unchanged in role; retired names fixed |
| `docs/dashboard-color-rules.md` | appendix A of this document | shortened to the palette, the edge rule and the precedence |
| `.out-of-scope/` | folded into §14 | removed |

### 13.4 Depth before breadth

Two weeks of commits added six agent providers, festive names, a demo fixture, a host log viewer, a status-line wrapper, a changelog subsystem with its own lint and shell tests, three dashboard log views and a normative colour spec — while the core promise has an open hole: an answered question does not rejoin its campaign, a failed issue does not hold its wave, and a resume steps over the wave it parked in (§15). The design's ordering is: the loop in §3–§7 is correct end to end and integration-tested through the local sandbox before any surface in §12 marked optional grows.

## 14. Non-goals

- Pushing to a remote, opening pull requests, or acting as a merge queue.
- Reviewing code. Green is the gate; review is a human's.
- Owning issue state. The tracker is the source of truth; vetinari reads it and, via hooks, may advance a label.
- Guessing. No culprit for a red base, no silent drop of an under-specified issue, no auto-answer, no un-parking without a human move.
- A quarantine verb. A conflict is resolved on the base by a human and picked up by a redrive; there is no "release" or "retry the merge" command.
- Making `host log`'s two outputs agree on order: humans get newest-first (no scrolling to the latest); `--json` is chronological for jq/tail. That difference is intended.
- Retention of archives, killing in-flight containers on prune, reverting merged work.

Deferred — wanted, not now:

- A bake-off harness across providers.

## 15. Where the implementation diverges today

Described by behaviour; the tracker holds the numbers (`gh issue list --label campaign:audit`). Re-audited 2026-08-31 claim by claim against §2–§11 after the audit campaign landed; everything not listed here was verified to hold, including the whole of §5–§7 resolve/redrive, §10 comms, §11 dashboard and appendix A.

No divergence is currently known.

---

## Appendix A — dashboard colour rules

Six states, one accent, and one action colour; colour is derived from state by one rule set, never authored per element (`stateColor` and the one palette in `src/dashboard-assets.ts`, the `cardState` roll-up in `src/dashboard-model.ts`, the pure reducers in `src/dashboard-visual-state.ts`) — with the single exception of the **risky-action** coral below, the one meaning-bearing colour attached to a *control* rather than a state.

**The palette.** Every colour that carries meaning is one of these.

| State          | Hex       | Note                                               |
| -------------- | --------- | -------------------------------------------------- |
| running        | `#6cb6ff` | blue; dot pulses while work is in flight — a `running` phase where nothing executes (`waiting to merge`, `answered`) holds it steady (the existing `.dot.running.idle` rule), no extra channel |
| parked         | `#c8a24e` | amber; the only colour a "needs you" left edge takes |
| failed         | `#f85149` | red (Primer `danger.fg`); distinct from the risky action's red |
| unstarted      | `#5f6b78` | grey; also `idle`                                  |
| completed      | `#3fb984` | green                                              |
| pruned (badge) | `#a371f7` | purple; membership, not lifecycle                  |
| risky action   | `#f79287` | coral; a control, never a state                    |
| accent         | `#3fb9b0` | teal; buttons, links, focus — never a state        |

**The risky-action rule.** A risky action is one that discards or re-runs work — prune (drops an issue and its dependents), redrive (re-runs a whole stopped campaign) and stop now (interrupts running agents mid-turn; a redrive re-runs their work) — and its enabled button and its confirm surface wear the risky-action coral. Stop is the one exemption: only its Stop now button wears the coral, while the Stop button and Stop's confirm dialog stay neutral (the plain accent and a neutral border), because that dialog is shared with the graceful "Stop after this wave" it normally offers, which loses no work — and it stays neutral even while a stop is already pending, when only Cancel and Stop now remain. An additive action wears the plain accent instead: graft is additive (a mis-graft is recoverable by pruning the grafted issue), so it stays teal. Colour is never the only channel — the confirm dialog and the disabled-with-reason state are the load-bearing guards.

Neutral surfaces carry no meaning: card fill `#10151b`, panel/chip fill `#0b0e12`.

**The edge rule.** A card carries state on exactly one edge — the 2px top edge for "this has a state", the 3px left edge (always amber `#c8a24e`) for "this needs you", the full 1px outline for a chip or a confirmation. Never two coloured edges, never a coloured bottom or right border.

**The precedence.** When a card could claim two states its colour is the §2.4 roll-up fold — `failed > parked > running > completed > unstarted` — the most human-blocking state wins.
