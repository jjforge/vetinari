# vetinari reference

The exhaustive lists. The [README](../README.md) is the pitch, the
[user guide](user-guide.md) is the operator's model, and [design.md](design.md) is
current implementation truth — this document is where every CLI mode, config
field, on-disk file, environment variable, event kind, and Telegram routing rule
is enumerated. Where a rule needs a *why*, it points back to a design section.

## CLI modes

The one exhaustive command list. It is **generated from `MODES` in
[`src/help.ts`](../src/help.ts)** — the same source `vetinari --help` renders — so
this table and `--help` cannot drift (design §13.3). Add, rename, or remove a mode
in `src/help.ts`, then run `npm run gen-reference`; `help.test.ts` fails until the
block below matches. Do not hand-edit between the markers.

The global option `--config <path>` (default `vetinari/config.mts` in the cwd)
applies to every mode and is not itself a mode. It goes **before the mode**
(`vetinari --config <path> <mode> [args]`); after the mode it is not read as a
config, but left to the mode's own arguments like any other token.

<!-- BEGIN GENERATED MODES — from src/help.ts (MODES); regenerate with `npm run gen-reference`, do not hand-edit -->
| Mode | What it does |
| --- | --- |
| `build [--no-baseline]` | build the agent image (cfg.image from vetinari/Dockerfile, neither repeated on the CLI) by running `docker build` directly — passing the host uid/gid as AGENT_UID/AGENT_GID build args — then run baseline on success. --no-baseline builds only. A build or baseline failure exits non-zero with docker's output shown. Needs no .sandcastle/ |
| `baseline` | prove the image runs every gate green — no agent, no cost |
| `run <task> [--agent <name>] [--model <m>] [--effort <e>]` | the TDD loop: agent turn → gate → resume on red. Banks its commits on agent/<task> and MERGES NOTHING — integration (the merge onto the base and the merged-base gate) is the campaign's, so a green run leaves work on its branch, not on the base; `campaign <task>` is the one-issue campaign that lands it. --agent picks the provider (claude \| pi \| codex \| copilot, default claude or cfg.agent.provider; cursor \| opencode are experimental — non-resumable, so a parked question needs postComment to be answered); --model/--effort override that provider's defaults, effort in the provider's own vocabulary. A bad provider/effort or missing provider credentials fails fast before the container (ADR 0016). --json streams the raw event log to stdout for tooling; without it the terminal shows human-readable lines only and no JSON reaches stdout (design §11) |
| `campaign [--dry-run] [--override] [--supersede] [--include-merged] [--name "…"] [--auto-prune] [--agent <name>] <ids-or-labels…>` | select issues, plan them into dependency-ordered file-disjoint waves, then run them (run a wave, merge greens → gate base → next). A numeric token is an issue id; a NON-numeric token is a label expanded to the open issues carrying it (needs a listByLabel resolver — githubIssuesByLabel(repo) — else a label fails fast). --dry-run plans only, printing the wave plan + provenance (closing with a lower bound on the wave count — the longer of the dependency chain and the largest group of tickets sharing one file, naming which sets it — and the most-shared files: each cited by at least a quarter of the scheduled tickets, with its count; a live campaign prints the same plan before it runs) + suggested --name, an estimate of the base-gate time the plan will spend (its wave count × the median past merged-base gate, naming the median and how many it was taken over — or that there is no history yet), then each selected ticket's resolved file-set and `confident` verdict (even when the plan refuses), and running nothing. --override skips the planner and runs each positional as one literal wave (labels inside still expand). Planning skips — and names in the plan — any selected issue whose campaign merge commit (`campaign: merge agent/<id>`) is already on the base, since its label may not have caught up; --include-merged plans it anyway (a reopened issue). A fresh campaign refuses while the last one is parked on a red merged base, naming the wave and pointing at `vetinari redrive`; --supersede archives that park and starts fresh. --on-underspecified=drop\|fail pre-decides the planner's not-confident halt for non-interactive runs. --name labels the run; --agent (with --model/--effort) selects the provider for the whole campaign and every child wave (claude \| pi \| codex \| copilot; cursor \| opencode experimental; ADR 0016). If a merge conflict parks an issue whose dependents sit in later waves the campaign pauses for a human by default; --auto-prune prunes the stranded closure and runs on (ADR 0013). The terminal shows human-readable lines — the plan, per-wave progress with each closed wave's time split (agent · branch gates · integration + base gate · post-merge, `—` for a phase the log cannot show), the one-line stop reason and the exact recovery command, and at the end the total merged-base gate time and count; --json streams the raw event log to stdout for tooling instead, and without it no JSON reaches stdout (design §11) |
| `redrive` | pick an unfinished campaign back up on the current base — the umbrella verb (ADR 0020): reconstructs the plan from the event log and re-enters the first wave that did not close, reconciling it before running (design §7) — a green-but-unmerged member is integrated without a rerun; an answered park re-runs, consuming the answer in its record; a park whose record is gone (a crash) also re-runs, resuming its recorded session where it can and otherwise running fresh; an unresolved park re-parks the wave; and a failed member stops the campaign as failed again unless --override re-runs it. Redoes no already-merged issue. Takes no issue args; use it after a prune, graft, fix-forward, crash, failure, or stop — after a stop it lands the stopped wave's banked greens without a rerun and re-runs the members a `--now` stop interrupted. Nothing left to run reports so and exits clean (`campaign --resume` is a one-release alias). --json streams the raw event log to stdout for tooling; without it the terminal shows human-readable lines only (design §11) |
| `stop [--now]` | stop this project's running campaign. By default it stops gracefully: the wave in flight finishes — its members run to their verdicts, then integration, the merged-base gate, the changelog fold and the labels run as normal — and the campaign parks `stopped` before the next wave and exits 2. --now stops it at once: every run in flight stops and parks itself `stopped`, keeping its branch and worktree (a run killed before it can park itself is parked `stopped` by the campaign; a run that already reached a verdict keeps it), and the wave skips integration. Ctrl-C on the campaign is a graceful stop, a second Ctrl-C (or closing its terminal) is --now. A second `stop` while one is pending says so and sends nothing. `vetinari redrive` resumes it. Refuses when no campaign is running for the project |
| `prune [<project>] <issue>` | prune <issue> + everything blocked by it from the RUNNING campaign: appends a prune event the loop honors at the next wave boundary (the in-flight wave finishes; only future waves shrink). Leads with what it acts on — the project, the derived owner/repo and the issue title (`vetinari · owner/repo#42 — "…"`). Banked work stays — a merged/green member is kept, only parked/not-yet-started ones leave — except the target itself when a merge conflict parked it: it leaves too, its branch kept unless --purge. While the campaign is live, the in-flight wave's not-yet-started members stay too (that wave finishes as-is, so they still run) and are reported as still running in that wave, not dropped. A dropped member's parked record is cleared as it leaves (the record only NAMES the work — its branch, worktree and session survive, so it stays resumable); --purge is the rare true-drop that additionally deletes each dropped member's branch + worktree, disclosing per member the branch, its commit count not reachable from the base, and the worktree path before acting (--purge --dry-run previews exactly that, deleting nothing). An optional <project> qualifier (the spelling the gateway accepts) asserts which project you mean and refuses if it names a different one or the repo identity can't be derived — it never dispatches across projects. Needs a running campaign (--dry-run to only preview). |
| `graft [<project>] <ids…>` | add issues to a RUNNING (or paused/parked/redrivable) campaign — the additive mirror of prune (ADR 0014): appends a graft event the loop honors at the next wave boundary. Leads with what it acts on — the project, the derived owner/repo and each id's title — so an id from the wrong repo is recognizable. The in-flight wave finishes untouched; the added issues re-layer into future waves (after their blockers, file-disjoint), leaving already-planned waves stable. Rejected whole — naming the offenders — if any id is malformed (not an issue id), unknown/closed, or already in the campaign. An optional <project> qualifier asserts which project you mean and refuses if it names a different one or the repo identity can't be derived. Needs a campaign that has not finished (--dry-run to only print the resulting placement). |
| `replan [--dry-run]` | recompute the remaining waves of a RUNNING (or paused/parked/stopped) campaign from the current config and tracker (ADR 0022) — e.g. after a `fileSet` fix or a new `waivedFiles` entry — without stopping and relaunching. Only unstarted waves are re-planned: every wave that has started (completed, in flight, parked or failed) keeps its number, and the new waves number after them. Reads each unstarted issue's current file marker and blockers (a blocker that has started in the campaign counts as satisfied), places them after their blockers and file-disjoint, and appends a replan event the loop honors at the next wave boundary (or the next `redrive`). Never adds or removes an issue — that is `graft` and `prune`. Refused whole, logging nothing, if any unstarted issue has no confident file set or an open blocker outside the campaign (naming each, with the `graft`/`prune` that fixes it), or a blocker cycle among them, or if the campaign changed while re-planning. Prints the current and new remaining waves and every issue whose wave changed; an unchanged result prints `plan unchanged` and logs nothing. Needs a campaign that has not finished (--dry-run to only print both plans). |
| `init [--dry-run]` | scaffold a NEW project onto the layout: create the committed vetinari/ (a config + a Dockerfile template), the excluded .vetinari.local/, and add .vetinari.local/ to .gitignore. The config spreads `...githubTracker()` when the project's origin is on github.com (git@github.com: or https://github.com/ — not an SSH host alias or GitHub Enterprise), and is otherwise a defineConfig skeleton with TODO stubs. With the githubTracker() config it also checks for the GitHub labels that preset relies on (ready-for-agent, pending-verify, needs-triage): on a terminal it reads the repo's labels with gh and offers to create any missing ones (or prints the `gh label create` commands if you decline or gh can't read them); off a terminal, or with --dry-run, it makes no gh call and prints the commands. Idempotent and non-clobbering — an existing vetinari/ config is never overwritten (--dry-run to print the plan, including which config and why, and write nothing). Installs and vendors nothing |
| `install [--dir <d>] [--force] [--dry-run]` | put the CLI on PATH for every project on this host: write a `vetinari` wrapper script to --dir (default ~/.local/bin) that runs this checkout's cli with PATH's node and the absolute tsx loader — no npx, so it works in a project with no node_modules. Idempotent: a wrapper it wrote before is rewritten; any other file there refuses unless --force. Installs even when the dir is off PATH, then prints the profile line that adds it. Re-run after moving the checkout (a node upgrade needs none; --dry-run to print the wrapper and write nothing) |
| `migrate [--dry-run]` | move this project onto the vetinari/ + .vetinari.local/ layout: config → vetinari/, old .sandcastle/ state → .vetinari.local/, .gitignore updated, and the host-side orchestrator.env renamed to host.env. A one-time layout move — it carries no other rename shims (--dry-run to print the plan and change nothing) |
| `changelog collect [--title "…"]` | fold this repo's changelog.d/*.md fragments into CHANGELOG.md under today's milestone (append to the top milestone only if it is a milestone of the same title dated today, otherwise start a new one above it, so a release milestone is never added to; a milestone's intro text is kept), then delete the consumed fragments. What the orchestrator runs per wave at merge; a human may run it directly. --title names the milestone to fold into, or to start (default: "Collected changes") |
| `tidy [--apply] [--all]` | reconcile the drift a by-hand fix-forward or merge leaks (ADR 0013): fold orphaned changelog.d/ fragments whose issue is merged, GC agent/<id> branches + worktrees that are PROVABLY reachable from the base, and clear parked records for issues now merged. Never touches an unmerged, parked, or conflicted branch. Dry-run by default (prints what it would do); --apply acts. --all sweeps every registered project, not just this one, and drops duplicate-projectRoot registry pointers (keeping the canonical .vetinari.local one) |
| `answer <task> <text>` | resume a parked task with a human answer |
| `gateway` | the host daemon fronting every registered project: the sole Telegram consumer and sender — announces parked questions, routes replies to the right project+task, and resumes them concurrently via the shared install. Also recognizes `prune <issue>` (and `prune <project> <issue>` when several campaigns run on one bot): previews the closure and prunes the resolved project on a `yes` reply to the preview |
| `gateway install [--dry-run]` | write the host-level systemd unit for THIS install to ~/.config/systemd/user/vetinari-gateway.service, with a fully absolute node + tsx-loader + cli ExecStart — no bash -lc, env, npx, or PATH dependency, so it starts under systemd's clean environment (fixes the nvm/fnm/mise/asdf crash-loop). Re-run after a node/tsx upgrade (--dry-run to print the unit and write nothing). On macOS it writes a launchd LaunchAgent instead, ~/Library/LaunchAgents/vetinari-gateway.plist — the same absolute command, started at login and kept alive, carrying this shell's PATH and gateway settings (VETINARI_STATUS_ALLOWED_HOSTS, the dashboard bind/port, MAX_CONCURRENT_CONTAINERS), logging to ~/Library/Logs/vetinari-gateway.log |
| `gateway status` | show whether the host gateway service is running — wraps `systemctl --user status vetinari-gateway --no-pager` and propagates its exit code. A missing/uninstalled service (or absent systemctl) points you at `gateway install` rather than a raw failure. On macOS it wraps `launchctl print gui/<uid>/vetinari-gateway` |
| `gateway start` | start the host gateway service — `systemctl --user start vetinari-gateway` (the unit `gateway install` wrote); on macOS `launchctl bootstrap` of the LaunchAgent |
| `gateway stop` | stop the host gateway service — `systemctl --user stop vetinari-gateway`; on macOS `launchctl bootout`, which unloads the agent until the next `gateway start` or login |
| `gateway restart` | restart the host gateway service so it serves the current code (tsx compiles at startup, so a restart is how merged changes go live) — `systemctl --user restart vetinari-gateway`, then reports is-active; on macOS `launchctl kickstart -k` |
| `host log [-n <count>] [--tail] [--json]` | read the persistent host log (<gatewayConfigDir>/logs/host.jsonl) at the terminal — the host/gateway diagnostics that land nowhere a per-project feed shows. Prints the most recent events newest-first, one human-readable line each; -n bounds the window (default 50). --json passes the raw JSONL through untouched (for jq/grep); --tail (or -f) follows live, printing new events as they append. Reads the file directly, so no daemon need be running — a missing host.jsonl prints "no host log yet" and exits clean |
| `parked` | list parked tasks and their questions. When the campaign has stopped (no campaign process is running), it says so first: for a parked campaign, its reason, the wave that holds it, the move that resumes it, the issues holding it and the stop's detail; for a failed campaign, the wave it failed at, then each failed issue with its failure cause (`run` or `merge`), its error line and the move that recovers it |
| `clear` | archive the run log (parked records are kept), resetting the dashboard/status line to idle (automatic on clean campaign completion; this forces it now) |
| `status [--port <port>] [--host <host>]` | one dashboard over the host registry: campaign/wave and parked status for every registered project, a dropdown to switch between them (a single project is one entry). Reads the registry, so no gateway daemon is required |
| `registry remove <name>` | remove one project's pointer from the host registry, so the dashboard stops listing it (the explicit counterpart to the auto-register every run performs — not container slots). A name that is not registered is a clean no-op |
| `statusline` | one compact line for the Claude Code status bar (reads Claude Code's JSON on stdin; wire into settings.json) |
| `statusline install [--run-command "<cmd>"] [--dry-run]` | wire the status line into the project's committed .claude/settings.json. A status line already configured there is kept as line 1 with the 🏰 campaign line added under it (never replaced). Idempotent. --run-command sets how the CLI is invoked (default: vetinari statusline — the wrapper `vetinari install` puts on PATH, the same on every machine) |
| `statusline uninstall [--dry-run]` | remove it, restoring whatever status line it wrapped |
| `tg-test` | prove the Telegram round-trip |
| `tg-connect [--token <t>] [--chat <c>] [--no-verify] [--force]` | collect this project's Telegram bot connection — its bot token and default chat — into its own .vetinari.local/host.env (host-side, never the container gate; ADR 0002/0011). On a terminal with no flags it prompts for the two values; --token/--chat supply them for a scripted run and then it never prompts (non-interactively, a missing value exits non-zero naming it). Before writing it sends one message to verify the token and chat; on failure nothing is written (a terminal re-prompts, non-interactive exits non-zero) — --no-verify skips the send. A host.env that already carries a connection is left alone unless you confirm (terminal) or pass --force; re-running is safe and other keys in the file are preserved. `init` offers this same step after its scaffold |
<!-- END GENERATED MODES -->

## Exit codes

| Code | Meaning |
| --- | --- |
| `0` | green / done — or a no-op (a request already satisfied, or one someone else will carry out), or `--help` |
| `1` | failed — a run or campaign that failed: the agent could not make a run green, or a green could not be merged; also a genuine **defect**, which still prints its stack trace |
| `2` | parked — a run or campaign stopped on a question or a stall, awaiting a human; also a run a human stopped with SIGINT/SIGTERM, which parks `stopped` and exits `2`, and a run whose agent CLI is too old for the model, which parks `outdated-agent` and exits `2` |
| `4` | refused — a **refusal**: the command understood the request and declined it on purpose (e.g. "not a git repository", an unknown mode, a missing required argument, a project qualifier that names another project). The message is printed **alone on stderr**, never wrapped in a stack trace |

`--help`, `-h` and `help` print the usage text on **stdout** and exit `0` — help is
not a refusal. An unknown mode prints the usage text on **stderr** and exits `4`.

**Exception:** `gateway status|start|stop|restart` pass the service manager's own exit code
straight through: `systemctl`'s on Linux (which can be `3`), `launchctl`'s on macOS. So those verbs do not follow this table — which is
why a refusal is `4` and not `3`.

## Configuration fields

Declared in the committed `vetinari/config.mts` via `defineConfig`. Placement of a
value across the config *files* (which layer holds a secret, which crosses into the
container) is the on-disk layout below and design §9; this table is the fields of
the config object itself.

On GitHub, spread the **`githubTracker()` preset** in to wire all seven tracker
seams at once — `fetchTask`, `blockedBy`, `listByLabel`, `postComment`,
`onIssueMerged`, `reportFinding`, `findOpenIssue` — as `...githubTracker({ repo?, findingLabels? })`.
With no `repo` each seam derives it from the project's `origin` on first call (a
refusal when it cannot); `findingLabels` defaults to `["needs-triage"]`. A field set
after the spread wins (`onIssueMerged: undefined` turns that hook off). Every `gh`
call is capped at 60 s and 64 MB of output, and the four read seams (`fetchTask`,
`blockedBy`, `listByLabel`, `findOpenIssue`) retry a failed call up to 3 times with
backoff, while the write seams never retry — though the orchestrator itself retries
a failing `onIssueMerged` call (see the table below). The
individual factories named in the table below are the preset's building blocks,
exported for custom wiring.

| Field | Purpose |
| --- | --- |
| `project` | this project's name in the host registry, dashboard, and notices |
| `image` | the agent image name — built from `vetinari/Dockerfile`, used by `build`/`baseline`/`run`/`campaign` alike. Required unless `sandbox` is set |
| `sandbox` | optional factory `(cfg, { mounts }) => SandboxProvider` building the sandcastle sandbox provider every agent turn, gate, `baseline` and integration gate runs in; `mounts` are this run's bind mounts (`mounts`, the worktrees dir, and a copilot agent run's Copilot directory). Default: the Docker provider for `image` with those mounts. With it set, `image` is optional, `build` refuses (there is no image to build), and the stale-image and mount-parent checks at `campaign`/`redrive`/`run`/`answer`/`baseline` start are skipped. The host slot (`containerShare`, the host container ceiling) applies unchanged. `hostSandbox()` (exported from `vetinari`) is the shipped alternative for toolchains only macOS has: it runs the agent and gates directly on the host in each run's worktree, unsandboxed (ADR 0028). Every start says so on stderr and refuses when GNU `timeout` is not on PATH. Its campaigns run one issue at a time; `hostSandbox({ parallel: n })` raises that to n, once each run has its own simulator and caches (the user guide's recipe) |
| `baseBranch` | the branch merges land on (the base a campaign advances) |
| `gates` | the test commands that decide green; `{ cmd, label?, when?, budgetSeconds?, timeoutSeconds?, perMerge? }` — `when` scopes a gate to branches that touched matching files; `timeoutSeconds` (default 3600) is how long the gate may run: past it the gate is red and its report says it timed out — gates run under the image's `timeout` (GNU coreutils, present in the shipped `node:22-bookworm` base), so the image must provide it; `budgetSeconds` is how long the gate should take, and a run over it (green or red) is flagged as a [slow gate](user-guide.md#where-you-see-things) — information only, never a verdict; `perMerge: true` also runs the gate on the base after each wave member's merge, and a red result undoes only that member's merge and retries it once like a merge conflict (then parks it `conflict`) instead of parking the whole wave `red-base` — flag a fast check, such as a typecheck or lint that compiles the tests (design §6) |
| `setup` | commands run once per sandbox, before the agent starts (e.g. `npm ci`) |
| `mounts` | host paths mounted into the container — shared package caches, never build outputs. A mount under `/home/agent` needs every parent dir in the image, agent-owned (docker creates a missing one as root): `campaign`/`redrive`/`run`/`answer`/`baseline` refuse to start when one is missing from the image or not agent-owned there, naming the `RUN mkdir -p` line to add after the Dockerfile's `USER` line. The check is skipped (the command proceeds) when the image is not available locally — it is never pulled — or Docker does not answer in time |
| `agent` | the default provider selection (`provider`, `model`, `effort`); a per-invocation `--agent`/`--model`/`--effort` overrides it |
| `maxTurns` | turn budget per task before a `stalled` park (default 6) |
| `idleTimeoutSeconds` | idle-stall ceiling before a `stalled` park (default 600) |
| `parkGraceSeconds` | grace before a no-commit turn parks `stalled` (default 0) |
| `containerShare` | this project's cut of the container ceiling when projects contend — `high` \| `medium` \| `low` (default `medium`; weights 7:2:1); any other value is refused at config load |
| `hostEnv` | host-only, non-secret env values (e.g. a `GIT_TERMINAL_PROMPT` override) — set host-side, never crosses into the container |
| `promptFile` | override the TDD prompt handed to the agent |
| `fetchTask` | tracker seam: fetch an issue's title/body/comments/labels **and** state/closedAt (`githubFetchTask()`) |
| `blockedBy` | tracker seam: an issue's blockers, for wave layering (`githubBlockedBy()`, closed blockers filtered at the edge) |
| `listByLabel` | tracker seam: expand a label token to its open issues (`githubIssuesByLabel()`) |
| `fileSet` | seam: the files an issue touches/creates, for keeping a wave file-disjoint |
| `waivedFiles` | repo-relative paths co-wave issues may both edit (a large, sectioned doc most issues update) — a fileKey exactly equal to an entry is left out of collision checks (no globs, no basename matching), and the plan prints `` `<path>` waived for N tickets ``; issues still cite it on `Touches:`. An entry that is a directory refuses `campaign`, `campaign --dry-run`, `graft` and `replan`; an entry starting with `./` refuses config load, since entries are file keys, not cites (write `docs/x.md`, not `./docs/x.md`); one the tree lacks is ignored. A repo-root entry waives only that file; an ambiguous cite is kept as the bare key `*/<name>`, which only an entry spelled `*/<name>` waives. Under `packageScopedFileSet` a fileKey is the package directory, so waiving a single `.go` file has no effect (default: none) |
| `fileOverlap` | whether co-wave issues may share a file — `strict` \| `allow` (default `strict`); any other value is refused at config load. `strict` keeps each wave file-disjoint. `allow` lays out the waves of `campaign`, `graft` and `replan` by dependencies alone: `campaign --dry-run` prints `overlap allowed: #<a> and #<b> share <file>` for each co-wave pair and bounds the wave count by dependency depth, and a real collision is retried once at merge, then parks `conflict` (ADR 0025) |
| `reportFinding` | hook: file a finding harvested from a green run (`githubFindingReporter(undefined, opts)`); absent → no harvest turn |
| `findOpenIssue` | seam: the open issue whose title matches a harvested finding by word similarity — the Jaccard score of the two titles' words, stop words dropped, best match at 0.35 or above, so a reworded title still matches (`githubFindOpenIssue()` lists up to 200 open issues per call); a match — or a finding this campaign already filed — gets a "seen again" comment via `postComment` instead of a new issue, quoting the new finding's summary (and its location, if any); a failed search counts as no match (logged `finding-search-failed`), so the finding is still filed or digested |
| `maxFindingsPerRun` | most new issues one run's harvest files, most severe first (default 2); the overflow goes into one digest comment on the run's issue via `postComment` — with no `postComment` wired the digest is not posted and the run logs `finding-digest-dropped` with its count and summaries; a digest comment that throws is logged `finding-digest-failed` with its count, summaries and error, and the harvest carries on (filed findings still get their FINDING notice) |
| `findingSeverityFloor` | least severe agent rating (`P0`–`P3`) still filed (default `"P2"`; an unrated finding counts as P2); below it, a finding goes into the run's digest comment (logged `finding-digest-dropped` when no `postComment` is wired, `finding-digest-failed` when the comment throws) |
| `onIssueMerged` | hook: advance a merged issue's label (`githubMarkPendingVerify()`); absent → no-op. A failing call is tried up to three times with backoff, then logged `issue-merged-hook-failed`, so a handler must be idempotent |
| `postComment` | hook: post a comment to the tracker (`githubIssueComment()`, used to answer a non-resumable provider's park) |
| `destinations` | named Telegram targets `{ chat, thread? }` on the project's one bot |
| `notify` | routing rules mapping a `category` / `category:event` / `*` to a destination name |

Each `github*` resolver's `owner/repo` argument is optional: called with no
argument it derives the repo from the project's git `origin` (the default), so a
config stops repeating it per resolver. Pass an explicit `"owner/repo"` only when
the tracker is **not** the project's `origin` — a resolver whose repo can be
neither passed nor derived refuses, naming the factory and telling you to pass it.

## On-disk layout

Every file vetinari reads or writes, and which files cross into the agent
container. The **container-boundary invariant**: the only file that crosses into
the container is `.vetinari.local/.env` (design §9, ADR 0011).

| Path | Contents |
| --- | --- |
| `vetinari/config.mts` | committed, no secrets — the config object above |
| `vetinari/Dockerfile` | committed — the agent image's toolchain |
| `.vetinari.local/.env` | **the container gate** — only the agent provider's credential; the one file injected into the container |
| `.vetinari.local/host.env` | host-only secrets — this project's Telegram bot token and chat; never crosses into the container |
| `.vetinari.local/copilot/<task>/` | the issue's Copilot session state, mounted read-write at `~/.copilot` into its Copilot agent containers; holds no credential; removed when the issue merges or is purged (ADR 0024) |
| `.vetinari.local/parked/<task>.json` | parked record: `taskId`, `parkedAt`, `reason`, `detail`, `branch`, `sessionId?`, `question`, `tgMessageId?` (design §2.5) |
| `.vetinari.local/outbox/<id>.json` | a category-tagged outbound record a run enqueues for the gateway to send (design §2.6) |
| `.vetinari.local/routing.json` | this project's `destinations`/`notify` materialized for the gateway to read |
| `.vetinari.local/logs/orchestrator.jsonl` | the event log — one JSON object per line, append-only for the life of a run (design §2.1) |
| `.vetinari.local/logs/gate-<ts>-<n>.log` | full stdout/stderr of one gate run (deleted when a run is archived once unwritten for 30 days) |
| `.vetinari.local/logs/agent-<task>.log` | the runner's human-readable transcript of the issue's agent run (deleted when a run is archived once unwritten for 30 days) |
| `.vetinari.local/logs/activity-<task>.jsonl` | the issue's live-tail activity stream, one event per line, truncated each run (deleted when a run is archived once unwritten for 30 days) |
| `.vetinari.local/logs/dashboard/<verb>-<ts>.log` | full stdout/stderr of one `redrive` or `answer` the dashboard started — a 202 "started" response names the file (deleted when a run is archived once unwritten for 30 days) |
| `.vetinari.local/logs/archive/orchestrator-<ts>.jsonl` | a finished run's log, moved aside on clean completion or `clear` (kept, never deleted) |
| host config dir | the registry, the container lease, the `max-concurrent-containers` file, and the host log — beside each other, not per-project (e.g. `~/.config/vetinari/`) |
| `<host config dir>/logs/host.jsonl` | host-level diagnostics: the `gateway`/`status` daemon's own events, appended across restarts |

## Environment variables

| Variable | Where | Meaning |
| --- | --- | --- |
| `MAX_CONCURRENT_CONTAINERS` | host env, or a `max-concurrent-containers` file in the host config dir | caps live containers across **all** projects; unset resolves to a machine-derived default (never unbounded); a value that is not a positive integer is warned about on stderr and ignored |
| `CLAUDE_CODE_OAUTH_TOKEN` | `.vetinari.local/.env` | Claude Code credential (from `claude setup-token`) — runs on your subscription |
| `ANTHROPIC_API_KEY` | `.vetinari.local/.env` | Claude (drop-in alternative, per-run cost attribution) or `pi` credential |
| `OPENAI_API_KEY` | `.vetinari.local/.env` | Codex credential |
| `COPILOT_GITHUB_TOKEN` / `GH_TOKEN` / `GITHUB_TOKEN` | `.vetinari.local/.env` | GitHub Copilot CLI credential |
| `CURSOR_API_KEY` | `.vetinari.local/.env` | Cursor credential (experimental provider) |
| `OPENCODE_API_KEY` | `.vetinari.local/.env` | OpenCode credential (experimental provider) |
| `VETINARI_TELEGRAM_BOT_TOKEN` | `.vetinari.local/host.env` | this project's Telegram bot token — host-only, never crosses into the container |
| `VETINARI_TELEGRAM_CHAT_ID` | `.vetinari.local/host.env` | this project's default Telegram chat |
| `VETINARI_TELEGRAM_ALLOWED_SENDERS` | `.vetinari.local/host.env` | comma-separated Telegram user ids allowed to send into a group chat (a negative chat id); unset refuses every group-chat message, logged as `telegram-sender-refused`. Unioned across the projects sharing a bot, read live. Private chats are never gated |
| `VETINARI_TELEGRAM_THREAD_ID` | `.vetinari.local/host.env` | optional forum thread (topic) for the default chat, read alongside the bot token and chat id; unset posts to the chat itself |
| `VETINARI_STATUS_ALLOWED_HOSTS` | host env (`status` and the gateway) | comma-separated, case-insensitive DNS names the dashboard admits as a `Host` beyond IP literals and `localhost` — a MagicDNS or reverse-proxy name; any other name is a 403 (see the operations guide's exposure section) |
| `VETINARI_STATUS_PORT` / `VETINARI_STATUS_HOST` | host env (`status`) | the port and bind address `status` serves on when `--port` / `--host` are not given; default `8765` / `127.0.0.1` |
| `VETINARI_GATEWAY_STATUS_PORT` / `VETINARI_GATEWAY_STATUS_HOST` | host env (the gateway) | the port and bind address of the gateway's aggregated dashboard; default `8765` / `127.0.0.1` |
| `VETINARI_GATEWAY_ANNOUNCE_MS` | host env (the gateway) | the gateway's tick, in milliseconds — how often it announces parked questions, drains the project outboxes, and re-reads the registry for its Telegram pollers; default `5000`, floor `1000`; a non-numeric, empty or blank value falls back to `5000` |
| `VETINARI_GATEWAY_HOME` | host env | overrides the host config dir; default `$XDG_CONFIG_HOME/vetinari`, or `~/.config/vetinari` |
| `VETINARI_SYSTEMD_UNIT` | host env | overrides the gateway's systemd unit path; default `$XDG_CONFIG_HOME/systemd/user/vetinari-gateway.service`, or under `~/.config/systemd/user/` |
| `VETINARI_LAUNCH_AGENT` | host env | overrides the macOS gateway LaunchAgent's plist path; default `~/Library/LaunchAgents/vetinari-gateway.plist` |
| `XDG_CONFIG_HOME` | host env | the base of the host config dir and the gateway unit path defaults when the two overrides above are unset; unset falls back to `~/.config` |
| `GIT_TERMINAL_PROMPT` | set to `0` by vetinari on its own process when the config loads (host-side only) | host-side git — sandcastle's fetch before worktree creation — fails fast when it needs a credential instead of prompting on the terminal until the worktree timeout; set it in `hostEnv` to override |
| `TZ` | process env | the zone the CLI renders timestamps in (the log stores ISO-8601 UTC only; the dashboard uses the browser's zone) |

### Internal

Plumbing between vetinari's own processes — set on the child processes it spawns (or by the
dashboard and the gateway on the `vetinari answer` they spawn) — plus the demo fixture's root.
None is project or host configuration; do not set the plumbing ones yourself.

| Variable | Set by | Meaning |
| --- | --- | --- |
| `VETINARI_CHILD` | a queue/campaign, on every child `run` it spawns (`encodeChildStart`, `src/child-run.ts`) | marks the run as a campaign child: it does not archive the parent's in-flight log as a leftover, is exempt from `run`'s live-campaign refusal (its parent holds the lease), and leaves the resume hint to its parent |
| `VETINARI_JSON` | `--json` on `campaign`/`run`/`redrive`, set to `1` on the CLI's own process (`enableJsonOutput`, `src/child-run.ts`); child `run`s inherit it | streams the raw event JSONL to stdout; unset, stdout carries the human lines only |
| `VETINARI_RESUME_SESSION` | a campaign redrive of a crashed member (`encodeChildStart`, `src/child-run.ts`) | the crashed session id the child `run` resumes on the existing branch instead of starting fresh |
| `VETINARI_RESUME_PROMPT` | a campaign's merge-conflict retry (`encodeChildStart`, `src/child-run.ts`) | the conflict prompt the child `run` resumes with — or, on a non-resumable provider, re-enters fresh on the kept branch with it added to the issue text |
| `VETINARI_AGENT` | `run`/`campaign` with `--agent`/`--model`/`--effort` (`stampAgentOverride`, `src/child-run.ts`) | the CLI agent override, re-stamped so every child `run` drives the same agent as its parent; layered over the config's `agent` |
| `VETINARI_ANSWER_SOURCE` | the dashboard (`ui`) and the gateway (`telegram`) on the `vetinari answer` they spawn | the `source` the `answered` event records; unset or unrecognised reads as `cli` |
| `VETINARI_DEMO_DIR` | nothing in vetinari — whoever runs the `make demo-create` / `make demo-remove` dev tool and wants the fixture elsewhere | the root the demo dashboard fixture's projects seed under, and the only root `demo-remove` deletes; default `~/.cache/vetinari-demo` |

## Event kinds

The event log (`logs/orchestrator.jsonl`) is one JSON object per line,
`{ ts, event, … }`, `ts` in ISO-8601 UTC. The state-bearing vocabulary
(design §2.1); the reducer folds these into issue/wave/campaign state:

| Event | Fields | Emitted by |
| --- | --- | --- |
| `campaign-start` | `waves`, `slots`, `name?`, `titles?` (id → title, recorded once), `waived?` (waived file → how many scheduled issues cited it; absent when nothing was waived), `fileKeys?` (id → that issue's resolved file keys before the waiver, for replays; absent when the plan resolved no file-sets) | campaign |
| `wave-start` | `index`, `tasks` | campaign |
| `spawn` | `taskId` | campaign (queue) |
| `turn` | `taskId`, `turn`, `summary`, `signal?`, `sessionId?`, `commits?` | run |
| `green` | `taskId`, `branch`, `commits` | run |
| `parked` | `taskId`, `reason`, `detail?` | run (question/stalled/stopped/outdated-agent), campaign (conflict — only when a green's retried merge collides again). A red base is carried only by `campaign-parked` |
| `answered` | `taskId`, `source` (`cli`/`ui`/`telegram`, from `VETINARI_ANSWER_SOURCE`, default `cli`) | the `answer` command, only once it delivers into the parked record — never for a not-parked no-op or a refused answer. Under a live campaign the issue then reads `running` in the `answered` phase until the re-admit's `spawn` |
| `failed` | `taskId`, `detail?` | whichever process observes it: the run loop on a throw, the campaign on a child's non-zero exit, the integrator on a merge that fails with no unmerged paths (a dirty tree, a held `index.lock`) |
| `merged` | `taskId`, `alreadyMerged?` (set on a redrive's re-log of a green already on the base, which made no merge) | integrator |
| `base-gate` | `index?`, `green`, `detail?` | integrator |
| `wave-done` | `index`, `merged?` | campaign — only when every member is `completed` |
| `grace-wait` | `seconds`, `tasks` | campaign |
| `re-admit` | `taskId`, `reason` (`conflict`), `paths`, `base`, optional `gate`, `detail` | campaign — a green whose merge collided with the base, re-admitted into its wave for one retry by its own agent, just before the retry's `spawn` (design §6). `gate` and `detail` are set only for a failed per-merge check: `gate` the failing gate's label or command, `detail` its output tail, `paths` empty — except the built-in `vetinari-paths` check (a merge changing a `vetinari/` path the issue's marker line does not declare, ADR 0026), whose `paths` are those undeclared paths. Not a park; the issue reads in flight and the live tail follows it |
| `campaign-parked` | `index?`, `reason?` (`red-base`/`question`/`stalled`/`conflict`/`stopped`/`outdated-agent`), `detail?` | campaign — a stop marker; `stopped` is an operator stop (`vetinari stop`, Ctrl-C); `outdated-agent` outranks every other member reason |
| `campaign-failed` | `index?`, `detail?` | campaign — the other stop marker |
| `campaign-done` | `waves`, `name?` | campaign |
| `prune` | `target`, `removed`, `dropped`, `keepInFlight?` (set when issued against a live campaign's in-flight wave, whose not-yet-started members it kept), `dropTarget?` (set by the `prune` command, never by `--auto-prune`: a conflict-parked target was dropped too, ADR 0005) | the `prune` command; the campaign under `--auto-prune` |
| `graft` | `ids`, `blockedBy`, `fileKeys`, `titles?` | graft |
| `replan` | `waves` (the new waves for the unstarted remainder), `was?` (how many unstarted waves it replaced) | replan — the reducer keeps every started wave at its index and replaces the tail (ADR 0022) |
| `redrive` | `fromWave`, `landed?`, `skipped?` | campaign |
| `stop-requested` | `index` (the wave in flight) | campaign — an operator asked it to stop; the reducer ignores it, `vetinari stop` reads it to tell a stop already pending |
| `gate-result` | `taskId?` (absent on the merged-base gate), `cmd`, `exitCode`, `seconds`, `outFile`, `budgetSeconds?` (the gate's budget, when it sets one), `perMerge?` (`true` on a per-merge check's rows, which the merged-base gate total skips) | the gate — a diagnostic row (below): the reducer ignores it; slow-gate detection reads `seconds` and `budgetSeconds` off it |

Diagnostic rows — `gate`, `gate-check`, `gate-result`, `commit`, `tool`, `sandbox-exec`,
sandbox setup, hook failures — are activity, not state: the reducer ignores them;
the issue sheet and live tail read them. A `sandbox` row (`taskId`, `branch`, `mounts`) also
carries `sandbox: "host"` when the run is on the host sandbox (ADR 0028).
Among them, `finding-redacted` (`taskId`, `summary` — already scrubbed — and `redactions`, a count per
env key or token kind) records that a harvested finding was scrubbed of secrets before triage; it
never carries the matched text.

**Park reasons** (design §2.3) — the one enum on the parked record, the `parked`
event, and the dashboard: `question | stalled | conflict | red-base | crash | stopped | outdated-agent | cleared`.
`detail` carries the specifics. `question` and `stalled` are resumable by an
answer; `conflict`, `red-base`, `crash`, `stopped`, `outdated-agent`, and `cleared` need a redrive after a human
move (a `stopped` or `outdated-agent` standalone run also continues with `vetinari run <id>`). A `stopped`
or `outdated-agent` record is never announced and cannot be answered. A `conflict` record is
announced but cannot be answered either: resolve the conflict on the base, then `vetinari redrive`.
`cleared` is never logged: the dashboard folds it onto the next unrun wave of a stopped campaign
whose hold a prune removed. A `failed` member carries a failure cause instead — `run` (the run ended
without a green) or `merge` (it went green, but the green could not land for a non-conflict reason).
An answer to a campaign member whose last outcome is a `run` failure is delivered but starts no
redrive — a plain redrive refuses it — so re-run it with `vetinari redrive --override`; a plain
redrive lands a `merge` failure's kept green once the checkout is fixed. `outdated-agent` is the
agent CLI too old for the model (its `detail` is the CLI's error line): update the agent CLI in the
project's sandbox (`vetinari build` for the default Docker image), then redrive.

## Telegram routing

One host daemon, the `gateway`, is the single Telegram consumer and sole sender;
a run never talks to Telegram — it writes an outbound record and the gateway
sends it (design §10).

- **Categories** — four, the `category` on every outbound record: `success`,
  `failure`, `progress`, `finding`. A record may carry an event name too, e.g.
  `progress:wave-start`; the event names are the §2.1 words (`wave-start`,
  `wave-done`, `campaign-parked`, `campaign-failed`, `campaign-done`, `prune`,
  `graft`, `redrive`). A question is not an outbound record — it is a parked
  record announced under the `question` routing key.
- **Destinations** — one bot per project (its token read from `host.env`);
  `destinations` names `{ chat, thread? }` targets on that bot.
- **`notify` rules** — map a `category`, a `category:event`, or `*` (default) to a
  destination name. With no `notify` map, every category falls back to the
  project's default chat (`VETINARI_TELEGRAM_CHAT_ID`). `question` **must** resolve
  to exactly one destination, because the gateway watches it for the reply.
- **Replies and commands** — a reply to a question message routes by
  `(bot, chat, messageId)` to the project and issue, and the gateway shells `answer` in
  that project's root. `/status` (a live summary) and `prune <issue>` (preview,
  then `yes`) are the only recognized commands.
- **Notice skeleton** — every notice is header (`<emoji> <project> · <STATE> ·
  <context>`), one signal line, and the exact recovery command where there is one.
