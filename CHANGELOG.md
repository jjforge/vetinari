# Changelog

_**v0.3.0** — November 1, 2026: the latest tagged release, marking a known-good
working version; it ships every milestone from **v0.2.0** (October 21, 2026) up to
it, and v0.2.0 ships everything back to **v0.1.0** (August 16, 2026, the first
tagged release). Every change is grouped into a dated
`### <what changed> — <date>` milestone below, newest first; a tagged release marks
its place with a `### vX.Y.Z — <date>` heading._

**Reading this file.** Every change that ships is logged, internal work included,
and each entry opens with a tag saying who it reaches:

| Tag | Visible to |
| --- | --- |
| `[user]` | someone **using** Vetinari — the CLI and its output, the status line, the dashboard, observable behaviour |
| `[ops]` | someone **running** it — config surface, env vars, `migrate`, the host gateway, systemd |
| `[api]` | a **programmatic contract** — exported functions, the event-log schema, the dashboard's HTTP/JSON endpoints |
| `[internal]` | nothing externally observable — refactors, tests, docs, plumbing |

`**Breaking changes:**` sorts first in a milestone and names the contract it broke.
Within a milestone each bold section label appears at most once.

### Collected changes — November 28, 2026

**Bug fixes:**
- [ops] A `hostSandbox()` run no longer adds its worktree to `safe.directory` in the operator's global git config before the setup steps. Parallel runs used to race on that config's lock and fail ("could not lock config file … File exists"), a read-only global config (home-manager) failed every run, and the file gained a line per run. The operator owns the worktree, so git needs no exception. Stale entries left by earlier runs can be removed with `git config --global --unset-all safe.directory '/.vetinari.local/worktrees/agent-'` (#761).
- [ops] A `hostSandbox()` run also no longer copies the host repo's `user.name` and `user.email` into the operator's global git config. That write raced on the same lock ("could not lock config file ~/.gitconfig"), and a repo-local identity could overwrite the operator's global one. On the host, git already finds the identity that step copied (#761).
- [user] The `/review-logs` digest's hotspot list now counts a file across host-sandbox tasks. It used to show each worktree's absolute path as a separate file, so every row read one task. A second hotspot list counts the files each task's campaign merge commit changed, which catches edits made through the shell. The digest also no longer stops after its first section in a project with no archived orchestrator log (#762).

### Collected changes — November 27, 2026

**Improvements:**
- [user] A new operator skill, `/score-repo`, scores a repo against the review rubric pinned in it, records the round in the rubric's score history, and files what it finds. vetinari's own rubric is `docs/review-rubric.md`, and its automated checks are `scripts/review.sh`. The script's exit code fails only on a regression against `scripts/review-baseline.txt` (#746).
- [ops] `hostSandbox({ parallel: n })` lets a host-sandbox project's campaign run up to n issues at once (default one). The `⚠ unsandboxed` start line names the number, and the user guide gains a recipe for giving each run its own simulator and DerivedData, with a cleanup command and sizing guidance (ADR 0028) (#742).
- [ops] On macOS, `vetinari gateway install` now writes a launchd LaunchAgent (`~/Library/LaunchAgents/vetinari-gateway.plist`) that starts the gateway at login and keeps it running, carrying the installing shell's PATH and gateway settings. `gateway status|start|stop|restart` drive it through `launchctl`, and it logs to `~/Library/Logs/vetinari-gateway.log`. These commands used to refuse on macOS (#744).

### Collected changes — November 26, 2026

**Improvements:**
- [ops] `sandbox: hostSandbox()` runs a project's agent and gates directly on the host, unsandboxed, for toolchains only macOS has (Xcode, `xcrun`, the iOS simulator). Every start prints an `⚠ unsandboxed` line and refuses when GNU `timeout` is not on PATH, and its campaigns run one issue at a time (ADR 0028) (#492).
- [api] `hostSandbox` is exported from `vetinari`, and a host-sandbox run's `sandbox` event row carries `sandbox: "host"` (#492).

### Collected changes — November 2, 2026

**Breaking changes:**
- [api] The package no longer exports the gateway's reply-index helpers (`pendingAnnouncements`, `rebuildIndex`, `newReplyIndex`, `recordSend`, `resolveReply`, `ReplyIndex`) (#693).

**Improvements:**
- [ops] After a project's question chat is re-pointed or its bot token rotated, the running gateway routes replies the way a restart would, without needing one (#693).
- [user] `vetinari answer` on a park that can't be answered (`stopped`, `outdated-agent`, `conflict`) now gives one consistent refusal that names the reason and the move to make, e.g. "`42` is parked (`stopped`) and can't be answered. `vetinari redrive` to resume the campaign, or `vetinari run 42` for a standalone run." (#685).
- [user] `vetinari parked` and Telegram's `/status` now always name the same hold for a parked campaign with no parked record — a red-base or crash hold beside an out-of-plan parked record is no longer hidden from `vetinari parked` (#685).
- [user] A campaign's stop line and its Telegram notice now give the same recovery for every way a wave ends, and a wave held on a question no longer says to `vetinari redrive` after answering — the answer resumes the campaign on its own (#688).
- [user] `vetinari parked` now says when a campaign failed and at which wave — a `campaign failed at wave <N>` line, the same wave `/status` names — before the per-issue lines (#719).

**Bug fixes:**
- [ops] The changelog fold (`vetinari changelog collect`, and a campaign's per-wave fold) no longer adds entries to a release milestone dated the same day, or deletes a milestone's intro text: it adds only to a milestone of its own title dated today, and otherwise starts a new "Collected changes" milestone above it (#697).
- [user] The dashboard's project page no longer answers `500 internal server error` when one of the project's archived runs predates `wave-start` naming its members; that run's closed waves simply show no time split (#702).
- [user] `prune <issue>` of a **failed** issue now takes it out of the campaign, as the failure notice and the dashboard's Prune control advise. Before, the prune dropped only its dependents, and the next `redrive` retried the failed issue and failed again. A prune already logged against a failed issue now replays correctly too (#703).
- [user] The dashboard's activity feed and log view no longer say an issue merged when it only passed its gates: a green now reads "passed its gates — waiting to merge", "merged" appears once it's on the base, and a passing gate check shows the running colour (#695).
- [ops] The gateway no longer re-sends a parked question every announce tick when it can't record the question's message id (for example while the parked directory's lock is held); it logs `gateway-announce-persist-failed` instead, the reply still routes, and one such failure no longer holds up the other projects' announcements and the outbox in that tick (#700).
- [user] Closing the terminal of a running `vetinari run` now stops it like Ctrl-C: the issue parks `stopped` with its work kept, and its container is closed. It used to leave the container and its agent running with nothing parked (#701).
- [user] `vetinari answer` now runs the same pre-launch checks as `vetinari redrive` and `vetinari run` before it resumes a campaign or starts a standalone run, so it refuses unwritable mount parents instead of starting (#690).
- [user] The statusline now shows a crashed campaign's in-flight issues as `parked (crash)`, matching the dashboard; it showed them `running` (#686).
- [user] An issue's detail sheet now matches its chip: a crashed or archived run's in-flight issue shows `parked (crash)`, and an issue with a parked record shows parked with that record's reason (#686).
- [user] The dashboard's landing card now numbers its wave the way the project page, the statusline and Telegram's `/status` do — out of every wave in the plan, one a prune emptied included — so after a prune empties a wave the card no longer shows a different wave number. With no wave in flight, the card names the next wave to run (#687).
- [user] A stopped campaign no longer reads `idle` on the dashboard. One whose hold a prune removed, with waves left to run, holds its next wave `parked` with the new reason `cleared` (redrive to continue). One that died between waves, or after it started and before its first wave, with no stop recorded, holds its next wave `parked` `crash` (#704).
- [user] A `failed` issue now says why: its failure cause, `run` (the run ended without a green) or `merge` (it went green but the green could not land, for a reason other than a conflict), then the `error:`/`fatal:` line from its failure. A merge failure no longer keeps its stale "pending merge onto the base" text. The activity feed and the landing card's last-event line read `#<id> failed: <that line>` and no longer claim every failed issue "could not be made green" (#704).
- [api] `ParkReason` gains `cleared`; the issue lifecycle gains `cause?: "run" | "merge"` on a `failed` issue (#704).
- [user] When a wave fails, the Telegram notice and the terminal stop line now name each failed issue's failure cause (`run` or `merge`), the notice shows the line worth reading from why it failed, and the recover line gives each issue its cause's move — a green whose merge failed on a dirty checkout now says to fix the checkout, then `vetinari redrive`, instead of a fix-forward-or-prune move that does not apply (#707).
- [user] `vetinari parked` and Telegram's `/status` now say when a campaign has stopped, for parked and failed campaigns alike: a parked one names its reason, the wave that holds it (numbered as the dashboard numbers it, a pruned wave included), the move that resumes it, the issues holding it and the first line of the stop's detail; a failed one lists each failed issue with its failure cause, its error line and its move. The answer shows beside any listed parked record, and only once no campaign process is running — a live campaign reads `nothing parked` until it stops (#709).
- [user] The project page now says when a campaign is stopped: one line at the top names the held wave, why it stopped, and the move that resumes it — a park's reason, holding issues and detail, or each failed issue's cause, error line and move — with each issue linking to its sheet (#710).
- [ops] A parked record holding JSON that isn't an object (`null`, a number, an array) is now skipped and logged `parked-record-unreadable`, rather than crashing the dashboard, `tidy` or the CLI (#716).
- [user] `vetinari host log -n 0` now prints no lines rather than the whole host log (so it says `no host log yet`), and `host log --tail -n 0` prints no backlog before following fresh lines (#717).

**Architecture:**
- [internal] `campaignHold` (`src/park-reasons.ts`) is one pure answer to whether a campaign is stopped, why, and what next: the held wave and its 1-based number, `parked` with its reason by precedence (the wave's own, else the first parked member's), its holding issues, campaign move and stop detail, or `failed` with each failed issue's cause, detail line and move. No surface reads it yet; `vetinari parked`, `/status` and the project page move onto it in follow-ups (#706).

**Documentation:**
- [user] The `redrive` help no longer says an answered park's record is gone: an answered park re-runs consuming the answer in its record, and a park whose record was lost in a crash re-runs resuming its recorded session where it can (#720).
- [user] The exit-code reference now says code `1` covers a merge failure too — a green that could not be merged — not only a run the agent could not make green (#720).

### Collected changes — November 1, 2026

**Bug fixes:**
- [ops] sandcastle's host git guard now protects vetinari's worktrees too. It refuses to run git on the host in a worktree whose `.git` no longer leads to its own repo, but it recognised only `.sandcastle/worktrees/`, so worktrees under `.vetinari.local/worktrees/` skipped that check. The fork is now at `v0.12.0-statedir.4`; upstream PR #961 carries the same fix (#680).
- [ops] `vetinari baseline` (and `build`'s baseline) now gates the base branch's current tip. It used to reuse whatever `agent/baseline` the first baseline had cut (#681).
- [user] An answer given while a campaign is running is now picked up by that campaign before it parks, even with no grace window (`parkGraceSeconds` unset or `0`) or when the answer lands after the window, during integration. Before, the campaign could park listing the answered issue as awaiting a human (#683).

### v0.3.0 — November 1, 2026

Tags a known-good working version: typecheck and lint clean, the full suite
green, and sandcastle synced to upstream (`v0.12.0-statedir.3`). It ships every
milestone below, back to v0.2.0, including **Breaking changes** to the exported
Telegram reply helpers (#660).

**Improvements:**
- [internal] `package.json` version bumped to `0.3.0` to match the tag.

### Collected changes — November 1, 2026

**Breaking changes:**
- [api] The exported `recordSend`, `resolveReply` and `PendingConfirms.record`/`resolve` take a `{ token, chat }` connection in place of a bare bot token, because a Telegram message id is unique only within a chat (#660).

**New features:**
- [ops] Projects can opt in with `fileOverlap: "allow"` to let tickets that share a file run in the same wave — `campaign`, `graft` and `replan` lay out waves by dependencies alone, `campaign --dry-run` lists each overlap it did not enforce (`overlap allowed: #<a> and #<b> share <file>`) and bounds the waves by dependency depth, and a collision is retried at merge; the default stays `"strict"`, unchanged, and any other value is refused at config load (#623).
- [api] A new optional `sandbox` config field, a factory `(cfg, { mounts }) => SandboxProvider`, picks the sandcastle sandbox provider that agent turns, gates, `baseline` and integration gates run in. It defaults to Docker on `image`, which is now required only without it; with it set, `build` refuses (there is no image to build) and the stale-image and mount-parent checks are skipped (#491).
- [api] A stable, documented read-only API under `/api/v1/` (`projects`, `campaign`, `events`) on the `status` and gateway dashboards, in the orchestrator's status vocabulary and additive-only within v1; see `docs/api.md` (#493).

**Improvements:**
- [api] `campaign-start` now records each scheduled issue's resolved file keys (`fileKeys`), so a replay of an archived campaign reads the keys the planner used (#658).
- [ops] Gate, agent, activity and dashboard-action logs not written for 30 days are now deleted when a run is archived (not on `clear`), the `archived` row counts them in `sweptLogs`, and run archives are still kept forever (#536).
- [ops] A stale registry pointer logs `registry-stale` once per process instead of on every gateway tick, and the dashboard stops re-reading unchanged run archives and the whole event log on each update (#669).
- [user] The `outdated-agent` recovery advice now says to update the agent CLI in the project's sandbox, naming `vetinari build` for the default Docker image, so it holds for a non-Docker sandbox too (#672).
- [ops] Harvested findings dedupe at a word-similarity score of 0.35 instead of 0.5, which catches rewordings the old threshold missed, and a "seen again" comment now quotes the new finding's wording (#673).
- [ops] The gateway's systemd unit now sets `KillMode=process`, and the gateway exits cleanly on SIGTERM, so `vetinari gateway restart` no longer kills the campaigns, answers and prunes it launched. Re-run `vetinari gateway install` and `systemctl --user daemon-reload` to pick it up (#533).
- [user] On native Windows, every `vetinari` command now refuses at once (exit 4) with a pointer to WSL2 + Docker Desktop, in place of failing later (#670).
- [ops] `@ai-hero/sandcastle` is synced to current upstream `main` (the fork tag `v0.12.0-statedir.3`, replacing the `8da12d1` pin), bringing upstream fixes including keeping sandboxed agents from running code through host-side git. Fork pins are now sync tags, `v<upstream version>-statedir.<n>`, and `docs/operations.md` describes the sync procedure (#679).
- [user] An agent turn that exits cleanly but reports an error in its output stream (an API error from Copilot, pi or opencode, or a Claude result marked as an error) now fails the run, naming the agent's error, where it used to read as a turn that ended without signalling completion (#679).

**Bug fixes:**
- [ops] A lock holder killed mid-write no longer wedges the host-slots or findings lock (a later run used to give up after about ten seconds), and two processes reclaiming a dead holder's lock can no longer both end up holding it; a lock's release now removes only its own lock (#569, #655).
- [ops] The gateway's in-memory reply index no longer grows without bound: each announce tick drops questions whose parked record is gone or was re-parked, as a restart would (#587).
- [user] A campaign member whose run could not be spawned, or whose stop handling threw, now fails with an `error(…)` outcome and frees its slot, instead of an unhandled rejection that killed the campaign mid-wave (#592).
- [user] Pruning issues out of a live campaign's current wave no longer skips the next wave when those issues hadn't started yet. Members of the current wave that are already set to run are now reported as still running (in the CLI line, the prune notice, the dry-run closure's new `keptInFlight` list and the dashboard's prune confirm) rather than "dropped", and the `prune` event gains a `keepInFlight` marker so the plan replays the same way (#651).
- [ops] Every parked-record write now goes through one lock per parked directory (`parked/.lock`), so an answer can no longer be lost to a concurrent announce, and an answered parked record that was already consumed can no longer be written back and re-run. An answer whose record is cleared just before delivery now reports `<id> is not parked — nothing to answer.` and logs no `answered` (#570).
- [user] An answer given while the wave is still running is no longer ignored when the parked issue was resuming from a crash or retrying a merge collision: the re-admitted run now picks up the answer instead of resuming with the crash or conflict prompt, and the answered record no longer stays on disk (#629).
- [ops] A parked record left unreadable by a crash or power loss now stops vetinari with a message naming the file and how to recover (delete it, then `vetinari redrive` or `vetinari run <id>`), instead of a raw JSON parse error (#574).
- [user] `prune <issue>` on an issue parked on a merge conflict now removes it from the campaign (its branch is kept unless `--purge`), as the conflict notice already suggests. Before, it did nothing and a redrive retried the conflicting merge (#559).
- [user] A member whose gate exits 126 or 127 is told the gate's command isn't on its branch and to merge the base branch in, rather than recreate it (#501).
- [user] A member pruned and then grafted back now shows once on the dashboard, as grafted, rather than twice as pruned (#662).
- [ops] A failed issue read during the vetinari-paths check no longer leaves the agent's `vetinari/` change merged on the base: the merge is undone before the error ends the campaign, so a redrive checks it again (#663).
- [user] The dashboard's prune confirm no longer says "no dependents" while listing members it keeps: when the prune drops nothing besides its target it reads "drops nothing else" (#665).
- [ops] The `/review-logs` config lens no longer suggests waiving a package directory: a waive candidate that is a directory (a `packageScopedFileSet` key) is listed under "Not waivable (package keys)" instead, since `waivedFiles` takes only single files (#667).
- [user] The gateway now hears replies and commands from every chat a bot's projects use, including a separate `question` destination or a second project's chat on a shared bot, instead of silently dropping all but one chat's; it answers a command in the chat it came from. Replies are matched per chat (#660).
- [ops] A gate now times out after its `timeoutSeconds` (default 3600 s) and reads as a red gate whose report says it timed out, instead of hanging its run and the wave (#531).
- [ops] The vetinari-paths check reads the brief's declared files with the default resolver, whatever the project's `fileSet`, so a project on `packageScopedFileSet` can declare a `vetinari/` change (#664).
- [ops] A failed `pending-verify` relabel after a green merge is now retried up to three times, with backoff, before it is logged as `issue-merged-hook-failed` — so one network blip no longer leaves a merged issue on `ready-for-agent` (#604).
- [ops] A dashboard or gateway no longer exits when a run is archived while a browser is tailing its log, and an archive removed by hand is skipped (with a `status-archive-skipped` row) instead of breaking the landing page (#674).

**Security:**
- [ops] The dashboard's Content-Security-Policy no longer allows inline scripts or styles without a per-response nonce: every response carries a fresh nonce, every inline `<script>`/`<style>` the pages render carries it, and the no-JS project picker's dead inline `onchange` is gone — so an injected inline script can't run (#600).
- [ops] In a Telegram group chat, the gateway now acts only on messages from `VETINARI_TELEGRAM_ALLOWED_SENDERS` (shared across projects on one bot) and logs the rest as `telegram-sender-refused`; private chats are unchanged (#606).
- [ops] The dashboard (`vetinari status` and the gateway's) now refuses every request from the Docker network agent containers run on (the default `bridge`, its subnets read live from `docker network inspect`), so an agent cannot drive it whatever the bind address, while a reverse proxy or sidecar on its own Docker network still can; refusals log a `dashboard-docker-peer-refused` host-log row, and an unlistable Docker refuses nothing and logs one `dashboard-docker-peers-unavailable` warning per failure streak. The operations guide's tailnet-bind advice is corrected: binding the tailnet IP does not by itself keep containers out (#603).
- [ops] Harvested findings are now scrubbed of the project's `.env`/`host.env` values and common token shapes before they're triaged or filed, and each redaction is logged as `finding-redacted` without the secret (#608).
- [ops] An agent's change under `vetinari/` now merges only when the issue's file-set marker line declares that path; otherwise the merge is undone and retried once, then parked `conflict` (#607).

**Infrastructure:**
- [internal] eslint now runs `no-floating-promises` and `no-misused-promises` in CI and the campaign gates, as `npm run lint` (#592).

**Documentation:**
- [user] The user guide, README and template Dockerfile now say that the `cursor-agent` and `opencode` CLIs are not in the shipped image: a project selecting `--agent cursor` or `--agent opencode` must add that CLI to its `vetinari/Dockerfile` and run `vetinari build` (#521).
- [ops] `docs/operations.md` now says how to upgrade vetinari when a campaign exists — stop it and wait, or upgrade under a parked one — and how to roll back to an earlier version (#577).
- [ops] The operations guide now says which vetinari state to back up, which is disposable, and how to restore it (#591).
- [ops] `docs/operations.md` and `docs/design.md` now say that Telegram delivery is at-least-once by choice. A gateway that dies between a send and its stamp re-sends on restart, because a duplicate is preferred over a lost message (#605).

### Collected changes — October 31, 2026

**Breaking changes:**
- [api] `agentFor(cfg, taskId)` now takes the task id: a Copilot provider backs its session storage with that issue's `.vetinari.local/copilot/<task-id>/`. A caller of the exported `agentFor(cfg)` passes the issue id it runs (#645).

**New features:**
- [user] The shipped images now install the GitHub Copilot CLI (`@github/copilot`), so `agent: { provider: "copilot" }` runs in a container built from the `vetinari init` Dockerfile, this repo's own, or the jjforge example (#646). Rebuild with `vetinari build` to pick it up.
- [user] GitHub Copilot now keeps its session, like Claude: gate fixes continue the conversation, an answered park resumes it with no `postComment` needed, a crash with commits resumes on its branch, and its findings are harvested and filed. Each issue's Copilot state lives in `.vetinari.local/copilot/<task-id>/`, mounted at `~/.copilot` into that issue's agent container (it holds no credential), and is removed when the issue merges or is purged by `prune --purge` / `tidy --apply` (#645, ADR 0024).
- [ops] `/review-logs` has a config lens that measures how often tickets sharing a file really conflicted, and suggests `waivedFiles` entries and hot spots from that history (#625).

**Improvements:**
- [user] On macOS, `vetinari gateway install` and `gateway status|start|stop|restart` now refuse (exit 4) with a pointer to running `vetinari gateway` in a terminal (or `vetinari status` for the dashboard alone), instead of writing a systemd unit nothing reads or failing on a missing `systemctl` (#647).
- [user] The `copilot` provider's default model is now `auto`, so Copilot picks among the models your org allows instead of failing on an org that disables Claude models; a configured `agent.model` still wins (#646).
- [user] The `copilot` provider's `auto` model now runs with no effort setting unless you set one: Copilot refuses any `--effort` for `auto`, so the default `high` made every out-of-the-box Copilot run fail before its first turn. A named model keeps the default `high` (#646, found verifying it).
- [user] The `copilot` provider accepts the Copilot CLI's full effort list — `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max` — instead of only `low`..`high`; the default stays `high` (#646).

**Bug fixes:**
- [user] The planner no longer serializes tickets whose only overlap is a file at the repo root or a top-level directory. A key with no `/` (a root `NOTES.md` unique in the tree, or `packageScopedFileSet`'s package `pkg`) is now an exact path, so it no longer collides with `docs/NOTES.md` or `internal/pkg`. A cite that names no one path is now spelled as the bare key `*/<name>`, which still collides with every file of that name, and the dry run's file-set listing shows the marker (#486).
- [ops] `waivedFiles` entries match the new spelling: `README.md` waives only the repo-root file, and an ambiguous `README.md` cite is waived only by `*/README.md` (#486).
- [ops] Finish or re-launch a campaign that has grafts before upgrading: a `graft` event logged before this change stores its bare keys without the `*/` marker, and they are now read as exact paths (#486).
- [api] A project's own `fileSet` resolver that emits slash-free bare basenames must now spell them `*/<name>`, or they read as exact paths. A resolver wrapping `defaultFileSet` is unaffected (#486).
- [user] A cite that starts with `./` is now a rooted cite: it names one path from the repository root and matches only that exact path, so `Touches: ./README.md` pins the root `README.md` even when `docs/README.md` exists, and `Creates: ./a/new.ts` keys to `a/new.ts` with no directory suffix matching. A bare `README.md` still means any `README.md`. The `/fileset` skill now writes root files as `./<name>` (#627).
- [ops] `loadConfig` refuses a `waivedFiles` entry starting with `./`, naming it and the file key to write instead, rather than silently waiving nothing (#627).
- [ops] A dashboard host-log write that fails (disk full, an unwritable `host.jsonl`) no longer exits the gateway: the route-error log and the POST access log now drop a failed write instead of throwing, and the client still gets its response (#632).
- [ops] A dashboard live-update connection that fails after it is admitted — for example on a registry pointer that isn't an object — now gives its slot back when it closes, so a bad registry entry can no longer leave the dashboard refusing every live update with `503` until it restarts (#633).
- [ops] The `⏱ base gates` total, the dry-run base-gate estimate and the dashboard's base-gate time no longer count a failed per-merge check on a wave's last member as merged-base gate time: a per-merge check's `gate-result` rows now carry `perMerge: true`, and the total skips them (#637).
- [ops] The gateway's poll supervisor now tidies up after a poll loop that crashes or ends on its own: `/healthz` no longer reports a bot as `stale` forever when its loop died and its token was deregistered before the restart, and a loop that dies on a failed poll restarts from the update offset it had reached instead of an earlier one, so already-routed replies are not routed again (#639).
- [ops] The outbox drain now sends through its own logger, so a failed send's `telegram-send-failed` row is written wherever the drain's other rows go, not always to a fresh default host logger (#639).
- [user] `replan` now refuses a blocker cycle among the unstarted issues in its own words — `replan refused — nothing logged:` then `blockedBy cycle among #…` — instead of the `campaign` planner's message (#641).
- [ops] A non-numeric `VETINARI_GATEWAY_ANNOUNCE_MS` now falls back to the default `5000` ms tick instead of `NaN`; a numeric value still keeps the `1000` floor (#640).
- [user] A redrive after a crash mid-integration — the campaign died after a wave's merges but before its merged-base gate — now gates the merged base before completing the wave, printing a re-gating line; it no longer completes the wave with its merges never gated (#642).
- [api] A redrive's re-logged `merged` row for a green already on the base carries `alreadyMerged: true` (#642).
- [user] A Copilot run with an `agent.effort` (or `--effort`) other than `none` on the default `auto` model is now refused at preflight, naming the fix (pin `agent.model`, or drop the effort), instead of failing inside the container after its setup has run (#650).
- [user] A turn that stalls on the idle timeout now parks with its session id whenever vetinari knows it (a resumed turn, a fresh Copilot turn, a fresh Claude turn), so answering the park resumes the agent's session and the idle findings harvest runs (#650).
- [user] The credential preflight now reads `.vetinari.local/.env` the way the container does: `CLAUDE_CODE_OAUTH_TOKEN = x` counts as set, while `export CLAUDE_CODE_OAUTH_TOKEN=x` no longer passes the check and then fails to authenticate inside the container. The refusal tells you to drop `export` (#634).
- [user] A `replan` after a `prune` empties a started wave no longer skips the next wave's issues: started waves are now decided by which members have started, so the next, unstarted wave no longer reads as started once the emptied wave drops out of the plan (#635).
- [user] A started issue that is pruned and then grafted back no longer makes its new wave, and every wave before it, read as started, which froze those waves out of a `replan` (#635, found verifying it).
- [user] A green parked `conflict` after its retried merge failed a per-merge check now asks you to fix it on the base, then run `vetinari redrive` — the command spelled out as every other recovery hint spells it, instead of a bare "redrive" (#636).
- [user] A `Touches:` cite of a submodule's path no longer resolves as if it were a file, and a project that doesn't gitignore `.vetinari.local/` no longer has its cache indexed, so a directory-qualified cite such as `e2e/README.md` stays resolved instead of degrading to `*/README.md` (#638).
- [ops] An empty or blank `VETINARI_GATEWAY_ANNOUNCE_MS` now falls back to the default `5000` ms tick instead of the `1000` floor (#652).
- [user] The file-set resolver no longer reads a file with an unresolved merge conflict as ambiguous, and an unbackticked cite followed by a sentence period (`Change ./README.md.`) now resolves (#653).

**Security:**
- [user] The preflight now also refuses a `.vetinari.local/.env` that names `VETINARI_TELEGRAM_BOT_TOKEN` or `VETINARI_TELEGRAM_CHAT_ID` with whitespace before the `=` (`VETINARI_TELEGRAM_BOT_TOKEN =`), which the container still read as that key and filled from vetinari's own environment (#634).

**Infrastructure:**
- [internal] CI gains a `gates-macos` job (`macos-latest`, Node 22) running typecheck, format check and the suite, so host-side breakage on a Mac is caught (#647).

**Testing:**
- [internal] The env-var drift guard also sees reads through an injected env object (`env.NAME`, `env["NAME"]`); the blocked-temp-path `markOutboundSent` test now matches the error it expects; a stale `fileset.test.ts` comment and duplicated `pipeline.test.ts` imports are fixed (#640).

**Documentation:**
- [user] The user guide gains "Running with GitHub Copilot": the fine-grained token (Copilot Requests only, and why not `gh auth token`), the org's Copilot CLI policy, the `auto` model, and the config line; the config templates' `agent:` comment names `copilot` (#646).
- [user] The user guide now tells you to `git worktree lock` any worktree you keep outside `.vetinari.local/worktrees`: an agent container sees the host's whole `.git`, so a `git worktree prune` run inside it can delete that worktree's entry (#555).

### Collected changes — October 30, 2026

**Breaking changes:**
- [api] `partitionWaves` is no longer exported — wave placement now happens inside `planCampaign`, which needs the selection order a `layerWaves` plan no longer carries; call `planCampaign` instead (#622).
- [user] `--config <path>` is now read only before the mode (`vetinari --config x.mts statusline`); after the mode it is no longer treated as a config and is never imported. Move any `vetinari <mode> … --config x` invocation — a status-bar command such as `vetinari statusline --config x` included — so `--config` comes first (#524).

**New features:**
- [user] Each wave that closes now prints where its time went — `wave 3/13: 8m24s — agent 5m33s · branch gates 1m19s · integration + base gate 1m31s · post-merge 1s`, with `—` for a phase the event log cannot show — and a campaign's end (completion, park or failure) prints its total merged-base gate time and how many base gates that was. Both are silent under `--json` (#615).
- [user] `campaign --dry-run` estimates the base-gate time the plan will spend — its wave count × the median past merged-base gate from the project's archived and live logs, naming the median and sample size — or says there is no history yet (#615).
- [api] `src/report.ts` exports the pure derivations behind them: `waveTimeSplit` (a wave's phases in seconds, `undefined` for one it cannot derive) with `formatWaveTimeSplit`, and `mergedBaseGateSeconds`/`campaignBaseGates` for the merged-base gate totals (#615).
- [user] A new optional config field `waivedFiles` names files co-wave tickets may both edit — a large, sectioned doc most tickets update. The planner, the `campaign --dry-run` file-set listing and `graft` leave a fileKey exactly equal to an entry out of collision checks, so tickets that share only a waived file can share a wave; the plan prints `` `<path>` waived for N tickets ``. Tickets still cite the file on `Touches:`. An entry that is a directory refuses `campaign`, `campaign --dry-run` and `graft`; under `packageScopedFileSet` a single `.go` file cannot be waived (#621).
- [api] `campaign-start` carries an optional `waived` field (waived file → how many scheduled tickets cited it), absent when nothing was waived (#621).
- [ops] The gateway's dashboard now answers `GET /healthz` with JSON giving the announce loop's last tick, each polled bot's last poll (by bot id, never the token), and a `stale` flag set when a loop has not ticked for over 3× its interval (#583).
- [ops] A gate can be flagged `perMerge: true` (#617). Integration then runs it on the base after each wave member's merge. A red check undoes only that member's merge (with `git reset --keep`, so local edits in the checkout survive), keeps the members already merged, and retries the member once like a merge conflict, with a prompt that names the gate, its output tail and the base commit. A second failure parks it `conflict`, asking `Merge of <branch> fails <gate> — fix it on the base, then redrive.` A co-wave build break, such as a redeclared identifier or a stale caller of a changed signature, is pinned on the member that caused it instead of parking the whole wave `red-base`. The `re-admit` event gains `gate` and `detail`, and the dashboard reads `#<id> retrying failed check — <gate>`. Config load rejects a non-boolean `perMerge`.
- [user] The dashboard shows where each closed wave's time went — the terminal's split, `agent · branch gates · integration + base gate · post-merge`, under its wave card, with a `—` whose tooltip says why for a phase the log cannot split — and the campaign's merged-base gate total (`base gates: N runs, <duration>`) on the campaign line and on each archived run's row (#619).
- [user] `vetinari replan [--dry-run]` re-plans the waves of a running, parked or stopped campaign that have not started yet from the current config and tracker — a fixed `Touches:` line, a better `fileSet`, a new `waivedFiles` entry — without stopping and relaunching (the log is not archived). Started waves keep their numbers and the new waves follow them; the loop runs them from its next wave boundary, or a stopped campaign from its next `redrive`. It never adds or removes an issue, refuses whole (logging nothing) when an unstarted issue has no confident file set or an open blocker outside the campaign, prints the current and new remaining waves and every issue that moved, and logs nothing when the plan is unchanged (#614).
- [api] A new `replan { waves, was? }` event in `orchestrator.jsonl`: the reducer keeps every started wave at its index and replaces the unstarted tail with `waves`; the dashboard, status line and feed show the re-planned waves (`replanned: N waves remaining (was M)`) (#614).

**Improvements:**
- [user] `/check-brief` reports a shared file: one that a third or more of the open `ready-for-agent` issues cite. Planning keeps every pair of those tickets in separate waves, so such a file can put each ticket in a wave of its own (#611). The check reads which files the project's `fileSet` resolver waives, says whether the shared file is probably safe to share (a prose doc edited in different sections) or a real collision (tests appended at the end of a file, a route table, generated code), and never suggests dropping a file from the marker.
- [user] The dashboard now caps concurrent live-update (`GET /api/events`) connections at 16; a connection past the cap is answered `503` with `too many live-update connections (max 16)` instead of arming another set of log watchers. A slot frees as soon as an open connection closes (#565).
- [user] The plan's `spilled` line now names the file a ticket collided on, grouping the colliding tickets by file — `spilled — shares DESIGN.md with #686, #685; internal/web/styles_test.go with #684` — instead of only `shares a file with …` (#620).
- [api] `Placement` gains a `sharedFiles` field: the collisions that spilled a ticket, grouped by the file key they were on (#620).
- [user] A green whose merge collides with the base is no longer parked on the spot: the campaign re-admits it into the same wave for one retry by its own agent, which merges the base into its branch and resolves the conflict. Only a second collision parks it `conflict`; a retry that asks a question or stalls parks for that reason instead (#624).
- [ops] A new `re-admit` event (`taskId`, `reason: "conflict"`, `paths`, `base`) is logged just before the retry's `spawn`; the dashboard narrates it as `#<id> retrying merge conflict — <paths>` and the live tail follows the retried agent (#624).
- [api] A child `run` takes a merge-conflict retry's prompt from `VETINARI_RESUME_PROMPT`: it resumes `VETINARI_RESUME_SESSION` with it in place of the crash prompt, or re-enters fresh on the kept branch with it added to the issue text (#624).
- [user] `campaign` plans can be shorter: the planner places the tickets that share files with the most others first, and a dependent can now join an earlier wave its blocker's layer-mates spilled into instead of waiting behind the whole layer. Each ticket still lands after its blockers and never shares a file with a co-wave ticket; a `spilled` line now blames only the tickets between its earliest possible wave and the one it landed in (#622).
- [ops] The dashboard now writes one `dashboard-request` row to `host.jsonl` for every `POST` it answers — method, path, the status sent, and remote address — so a reply, prune, graft, redrive or stop sent from the dashboard leaves a record readable with `vetinari host log` (#582).
- [user] The campaign plan — printed by `campaign --dry-run` and by a live `campaign` before it runs — now closes with a lower bound on its wave count (the longer of the dependency chain and the largest group of tickets sharing one file, naming which sets it) and a `Most-shared files:` list of each file cited by at least a quarter of the scheduled tickets, with its count, so a plan held back by one heavily cited file says so (#612).

**Bug fixes:**
- [user] Host-slot lease files are now written atomically (temp file, then rename), so a reader can no longer catch a lease half-written and decide a live campaign is gone. Before, that could let a second `run`/`redrive`/`campaign` through, show a live campaign as crashed on the dashboard, or make `stop` say no campaign was running (#528).
- [user] The project page's `N issues · M waves` line no longer counts pruned issues, matching the landing card (#551).
- [user] Archiving a run no longer drops an event another process (the gateway, an `answer`) appended to the live log while it was being moved aside — the fresh live log is created without truncating (#572).
- [user] `vetinari statusline` no longer exits non-zero (blanking the Claude Code status bar) when Claude Code reports a non-string model name; it now omits the model instead (#598).
- [user] A merge that fails with no unmerged paths (a dirty tree, a held `.git/index.lock`) is no longer parked as a `conflict` a human must resolve: the member is logged `failed` with the merge output and the campaign ends `campaign-failed` (#624, #581).
- [user] The Claude Code status line no longer counts an answered issue as parked (⏸, with its `question` reason) while a live campaign owns its re-admit; it counts it as running, as the dashboard does. With no live campaign it still shows the issue parked (#516).
- [ops] `npm test` no longer appends fixture rows (`registry-stale`, `status-project-skipped`, …) naming `/tmp/vetinari-*` paths to the real host log: the `test` script preloads `src/test-setup.ts`, which points each test process's `VETINARI_GATEWAY_HOME` at a fresh temp dir unless one is already set. A single-file `npx tsx --test` run does not get the preload (#539).
- [user] The dashboard no longer blocks on git for every page load: the repo dropdown and landing cards read the `owner/name` captured at registration (a project that changes its `origin` shows the registered value until it re-registers), and the Redrive dialog's base branch is read asynchronously with a 60 s cap (#562).
- [user] The dashboard's prune preview now gives up after 60 s, like the graft preview, instead of waiting forever on a hung child (#562).
- [user] The dashboard's live-update stream now translates legacy event-log rows (retired event kinds and park reasons, such as a `blocked` park now reading `question`) exactly as every other dashboard view does, instead of streaming them untranslated (#579).
- [ops] The gateway now logs a `gateway-skip-no-credentials` row (with `project` and `baseLocation`) for each registered project that has no Telegram connection, once per gateway start, instead of skipping it silently — the skip line `docs/operations.md` already promised (#589).
- [user] A finding that matches an already-open tracker issue is now recorded against that issue's URL, so the "seen again … fix the root cause" notice links the issue, and those sightings count together with the campaign's own filings of the same issue instead of splitting between a bare number and a URL (#549).
- [ops] The gateway no longer holds an unanswered prune-confirm preview in memory for the life of the daemon: expired previews are swept each time a new one is recorded (#586).
- [ops] Read-only git calls on the host (branch and ref checks, commit counts, worktree listings, `origin` lookups, the status line's branch read) are now capped at 60 s and 64 MB of output through a shared `gitRead` helper, so a stalled git read fails like any git error instead of hanging the campaign; mutating git calls (merge, commit, add, worktree add/remove/prune, branch -D) stay uncapped so none is killed mid-write (#561).
- [user] The file-set resolver now indexes the files git tracks or would track (`git ls-files`, tracked plus untracked-not-ignored) rather than walking the whole working directory, so a gitignored cache such as `.vetinari.local/`'s Go module cache no longer degrades a pinned cite like `e2e/README.md` (or a `Creates:` cite under `e2e/`) to a bare basename, and a `Touches:` cite of a gitignored file no longer counts as present. Outside a git repository the walk is kept, now skipping `.vetinari.local` (#498).
- [user] The "#N seen again in 3 runs — fix the root cause" notice now counts distinct runs, not sightings: one run that sees the same issue several times counts once, so it can no longer trip the notice alone (#548).
- [user] `campaign --dry-run` no longer claims the campaign would halt on a NOT-confident ticket when it is the only issue selected; the line now says the file-set check is skipped for a one-issue selection (and would halt beside other tickets) (#557).
- [user] Every surface now gives the same recovery move for each park reason, read from one shared table: a merge conflict is resolved on the base, then `vetinari redrive` — the campaign stop line and the conflict-park notice no longer say "on the branch". Telegram and `vetinari parked` now spell redrive as `vetinari redrive`, the outdated-agent stop line reads "rebuild the image with `vetinari build`, then `vetinari redrive`", and the dashboard's issue sheet notice uses the same wording (#578).
- [ops] `vetinari gateway` refuses to start on a `VETINARI_GATEWAY_STATUS_PORT` that is not a port number (0–65535), naming the variable, instead of binding `NaN`; a `VETINARI_STATUS_PORT` set in the gateway's environment (which it ignores) now gets a startup warning and a `gateway-status-port-env-ignored` host-log row (#584).
- [ops] A `MAX_CONCURRENT_CONTAINERS` env value or `max-concurrent-containers` file that is not a positive integer is now warned about on stderr before falling back, rather than ignored silently (#584).
- [user] `loadConfig` refuses an unknown `containerShare` tier (e.g. `"hgih"`) instead of silently running it as `low` (#584).
- [user] A stalled `gh` call no longer hangs campaign planning, `graft`/`prune --dry-run` or the findings harvest: every `gh` call is killed after 60 s and may return up to 64 MB of output, and the four tracker read seams (`fetchTask`, `blockedBy`, `listByLabel`, `findOpenIssue`) retry a failed call up to 3 times with jittered backoff (about 1 s, 2 s, 4 s). The write seams (`postComment`, `onIssueMerged`, `reportFinding`) never retry, so a finding is never double-filed (#560).
- [api] `src/github.ts` exports `withRetry` and `GH_LIMITS`; `gh` takes optional `execFile` limits, and `githubTracker` takes an optional 4th `sleep` argument for tests (#560).
- [user] A parked member that later merges — a conflict-parked green landing on a redrive, or one recognised as already on the base — now has its parked record cleared, so `vetinari parked` no longer lists it indefinitely (#558).
- [user] `vetinari clear` now points at `vetinari tidy --apply` to drop records whose issue already merged, instead of `prune --purge` (which refuses with no campaign running); `--help` no longer claims `clear` clears parked records (#558).
- [user] Two campaigns can no longer start on one project when launches race — two Telegram answers in one batch, a double-submitted Redrive, or a redrive racing an answer. Taking the campaign lease now refuses a second live campaign for the project under the host lock; a `redrive`, `campaign --resume` or `answer` that loses the race reports the same line its early check gives (and leaves the live campaign's log unarchived), and a fresh `campaign` is refused (exit 4) (#527).
- [user] After a pruned wave, the status line, chat `/status` and gateway `/status` now give a wave the same number the dashboard and event log do — e.g. `wave 2/2`, not `wave 1/1` (#552).
- [user] The mount-parent ownership check at the start of `campaign`/`redrive`/`run`/`baseline` no longer hangs the command when Docker does not answer (it gives up after 30 seconds and the command proceeds) and never pulls the image from a registry — an image missing locally skips the check (#554).
- [ops] A failed Telegram poll is no longer silent: the gateway logs `telegram-poll-failed` with the HTTP status (or `"network"`) and Telegram's `description`, once per distinct failure per 5 minutes per bot, and backs off 5 s doubling to 5 min (at least a 429's `retry_after`), so a revoked token (401) or a second poller (409) shows up in the host log (#535).
- [ops] `telegram-send-failed` now carries Telegram's `description` and, on a 429, `retryAfter`; a failing outbox record is retried on a 5 s → 5 min backoff instead of every tick, and a 429 holds off that bot's other outbox records until `retry_after` has passed (#535).
- [ops] A digest comment that fails to post no longer turns the run's harvest into `harvest-failed`: it is logged `finding-digest-failed` (count, summaries, error), and filed findings still send their 🔎 FINDING notice (#547).
- [ops] The gateway no longer goes deaf when a handler throws: a failing message (e.g. a `/status` whose event-log read fails) is logged as `gateway-handler-error` and the bot keeps polling, and a poll loop that does end is restarted on the next reconcile tick from the offset it reached, so no reply is routed twice (#534).

**Security:**
- [user] The dashboard caps every POST body (answer, graft, prune, redrive, stop) at 64 KiB and answers a larger one with a plain `413` instead of reading it without limit (#564).
- [user] The dashboard landing page escapes `<` in the repo-label JSON it inlines into its script, so a project name or repo containing `</script>` can no longer close the script early and break the page or inject markup (#567).
- [user] `vetinari answer` (and the dashboard's answer form) refuses a task id that could escape the parked directory — empty, `.`/`..`, or carrying `/`, `\` or a NUL — so an id like `../../routing` can no longer rewrite or delete an arbitrary `.json` file; every parked-record read, write and delete is guarded the same way (#566).
- [user] When a dashboard route fails, the client now gets a generic `500` with no stack trace, the failure is logged once to the host log as `dashboard-request-failed` (method, path, error), and a failure after a streamed response has started cuts that response off instead of crashing the gateway hosting the dashboard (#538).
- [user] `run`, `campaign`, `redrive` and `answer` now refuse (exit 4, before any container launches) when `.vetinari.local/.env` names `VETINARI_TELEGRAM_BOT_TOKEN` or `VETINARI_TELEGRAM_CHAT_ID` — even with an empty value, which the sandbox would otherwise fill from the orchestrator's environment and carry into the agent container (#568).
- [user] Every dashboard response now carries a Content-Security-Policy that admits only the dashboard's own inline scripts and styles and same-origin requests (and forbids framing), plus `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`; error bodies are sent as `text/plain; charset=utf-8` (#526).
- [user] The dashboard now sends `X-Frame-Options: DENY` on every response, alongside its CSP `frame-ancestors 'none'`, so no page can frame it and clickjack Redrive, Stop or Prune (#525).
- [user] `run`, `campaign`, `redrive` and `baseline` warn once on stderr when the project's `.vetinari.local/.env` or `host.env` is readable by group or others, naming each file and its mode; the gateway warns the same way at start for every registered project. Warn only — nothing refuses and no file mode is changed (#563).
- [user] The dashboard's graft, prune and answer routes answer 400 to any id that is not an issue number (`12` or `#12`) and spawn nothing, so request text can no longer reach a child's argv as an option (#524).
- [user] The dashboard's graft and prune previews (`GET /graft?preview`, `GET /prune?preview`) refuse with 403 a browser request whose `Sec-Fetch-Site` is not `same-origin`, so a page on another site can no longer start a preview child; curl and scripts, which send no `Sec-Fetch-Site`, are unaffected (#524).
- [ops] Gateway log rows (`gateway-poll-error`, `gateway-handler-error`) name the bot by its id instead of carrying the bot token, which the dashboard's host-log pane served (#534).

**Infrastructure:**
- [internal] A GitHub Actions workflow (`.github/workflows/ci.yml`) runs `npm ci`, `npm run typecheck`, `npm run format:check` and `npm test` on every push and pull request to `main`, across Node 22.x, 24.x and 26.x — so a commit pushed straight to `main` is gated, and the Node version the gateway unit runs is tested (#530).
- [ops] `package.json` now declares the supported Node floor (`engines.node` `>=22.15`, matching the README) and pins `tsx` to the exact version the lockfile resolves (`4.23.12`), so a fresh install no longer drifts to a newer `tsx` (#585).
- [ops] `npm run typecheck` now also compiles the TypeScript under `scripts/` (`scripts/demo.ts`, `scripts/gen-reference.ts`) with the same compiler options as `src/`, so a type error in a script fails the typecheck instead of surfacing only when the script runs (#593).
- [internal] vetinari's own campaigns now gate on `npm run format:check` between typecheck and test, so an unformatted change can no longer go green and merge (#602).

**Testing:**
- [internal] A test collects every environment variable `src/` reads or sets and fails, naming it, when `docs/reference.md` does not document it (#588).

**Documentation:**
- [ops] `docs/operations.md` now says to bind the dashboard to the host's tailnet IP rather than `0.0.0.0` when exposing it over a tailnet, because a `0.0.0.0` bind also listens on the Docker bridge and so exposes the dashboard to every agent container on the host; the `status --host`, gateway env, and systemd drop-in examples use a tailnet-IP placeholder (#590).
- [internal] The `spawnResume` comment in `src/gateway.ts` no longer claims the `answer` child runs detached; it describes the resume as fire-and-forget and un-awaited (#590).
- [user] `docs/ticket-contract.md` now says a cite-less marker line (`Touches: none`) still counts as a marker line: it lets the comments' marker lines be read, but it suppresses the whole-body fallback, so a ticket whose only marker line cites nothing and whose comments carry none resolves no files and is not confident (#556).
- [user] The `/fileset` skill no longer says a backticked non-file word always fails to resolve: that holds on a `Touches:`/`Files:` line, but on a `Creates:` line it becomes a bare `Creates:` key and the ticket stays confident (#556).
- [ops] `docs/reference.md`'s environment-variable table now lists every variable vetinari reads — the `status` and gateway dashboard port/host, the gateway tick, the Telegram forum thread, the host config dir and systemd unit overrides, and `XDG_CONFIG_HOME`, each with its default — and an `Internal` table names the variables vetinari sets for its own child processes (#588).

### v0.2.0 — October 21, 2026

Tags a known-good working version: typecheck clean and the full suite green. It
ships every milestone below, back to v0.1.0.

**Improvements:**
- [internal] `package.json` version bumped to `0.2.0` to match the tag.

### Collected changes — October 20, 2026

**New features:**
- [user] Harvested findings are throttled and deduped (#499): a finding this campaign already filed, or one matching an open issue (new `findOpenIssue` seam, `githubFindOpenIssue()`, included in `githubTracker()`), gets a "seen again" comment instead of a new issue; the harvest prompt asks for a `<severity>` (P0–P3), only findings at or above `findingSeverityFloor` (default `P2`) are filed, at most `maxFindingsPerRun` (default 2) per run, most severe first, and the rest go into one digest comment on the run's issue via `postComment`.
- [api] `vetinari answer` appends an `answered` event `{ taskId, source }` once it delivers, with `source` read from `VETINARI_ANSWER_SOURCE` (`cli` by default; the dashboard sets `ui`, the Telegram gateway `telegram`). `/api/issue` carries the record's `answer` and `answeredAt` (#503).
- [user] Answering a parked question by replying on Telegram is now acknowledged with a reply to the question's message — "answered — #N will resume", or the `vetinari redrive --override` move when the issue failed earlier (#504).
- [api] `OutboundRecord` gains an optional `replyTo` message id: the gateway sends such a record as a reply on the project's question connection, skipping the notify map; `tgSend` takes an optional reply target (#504).

**Improvements:**
- [user] `/verify-pending` skips its gate run when vetinari already gated `main`: if the last `base-gate` event is green, the tree is clean, and every commit after it touches only `CHANGELOG.md` or `changelog.d/`, it cites that run instead of re-running every gate. A fix committed during the verify is still gated before an issue closes on it.
- [user] A wave whose every issue was pruned no longer sits among the live waves on the dashboard: it renders greyed out, after every other wave, collapsed to a ✂️ chip you can open to see what was pruned (an archived run shows it greyed and last, expanded) (#502).
- [user] `campaign`, `redrive`, `run` and `baseline` now refuse to start when a `mounts[].sandboxPath` under `/home/agent` has a parent dir missing from the image, or not agent-owned there — docker would create it as root and the agent could not write beside the mount (e.g. Go's sumdb beside a mounted `~/go/pkg/mod`). The refusal names each mount and parent and the `RUN mkdir -p` line to add after the Dockerfile's `USER` line, then `vetinari build`. A probe that cannot run (no Docker, no `stat` in the image) never refuses (#512).
- [user] Harvested findings are deduped by word similarity, not exact title: separate agents' rewordings of one defect now file one issue and comment "seen again" on it, both within a campaign and against open issues (#509).
- [user] When one issue is seen again in 3 runs of a campaign, the operator gets one `finding` notice, "#N seen again in 3 runs — fix the root cause" (#509).
- [api] `githubFindOpenIssue` lists up to 200 open issues and returns the best match by `findingSimilarity` (score ≥ 0.5), in place of a GitHub title search (#509).

**Bug fixes:**
- [user] The gateway now sends outbox messages a run enqueues within the same millisecond in the order they were enqueued, rather than in random order; each outbound record carries a `seq` tie-breaker, and records written before this change still drain by time (#479).
- [user] The dashboard's slow-gates section no longer pools an archived standalone `vetinari run`'s gate results into the campaign before it: with no `campaign-start` in the live log, only the newest archive's own campaign counts, and the section is empty when that archive has none (#488).
- [user] An answered park saved with no session id (an idle stall) now re-runs fresh with the answer relayed as an issue comment instead of failing the member; `vetinari answer` refuses such a park up front when no `postComment` is configured (#496).
- [user] An answer delivered while a wave drains with nothing queued now re-admits the parked member within a slot-poll interval, instead of waiting for a running sibling to exit (#497).
- [user] `vetinari parked` and the dashboard's parked cards show an answered record as "answered — awaiting re-admit", distinct from an unanswered park (#497).
- [user] The template and example Dockerfiles pre-create `~/go/pkg`, `~/.cache` and `~/.cargo` as the agent user, so a cache mount beneath them no longer leaves root-owned parents; the example Go module mount no longer breaks `go run pkg@version` (#500).
- [user] Running `git worktree prune` inside one agent container no longer deletes every concurrent agent's worktree entry. Each sandbox now mounts the host's `<stateDir>/worktrees` directory read-only at its own host path, so the `gitdir` paths git recorded resolve inside the container. Sibling worktrees stay read-only to the agent (#506).
- [user] `answer` on a campaign member whose last outcome is `failed` now delivers the answer and names `vetinari redrive --override`, instead of starting a redrive that fails the campaign again at once (#513).
- [user] `answer` on a `conflict` park is now refused with the conflict move — resolve on the base, then `vetinari redrive` — instead of the session-less refusal, or, with `postComment` set, a fresh re-run that skipped integration (#513).
- [user] `vetinari init` no longer reports a GitHub label as missing (and offers to create it) when the repo already has it under different case, such as `Needs-Triage` (#490).
- [user] A wave whose every issue was pruned no longer counts in any roll-up: a finished campaign now reads completed on the landing card ("Last run"), the gateway `/status` and the Redrive gate ("settled"), drops the graft input, and the wave counts in the meta line, status line and chat `/status` leave it out; the Stop and Redrive dialogs name the real wave in flight (#502).
- [ops] A harvested finding is no longer lost when the tracker search (`findOpenIssue`) fails: the finding counts as unmatched and is filed or digested as usual, and the search error is logged as `finding-search-failed` (#510).
- [ops] A findings digest with no `postComment` wired is now logged as `finding-digest-dropped` with its count and summaries, instead of vanishing silently (#510).
- [user] An answered parked issue no longer keeps reading **parked** everywhere but its card: while a live campaign owns the re-admit it reads `running` in a new steady `answered` phase — on its wave row, the wave and campaign roll-ups and the landing card — and leaves the parked panel and every PARKED count. With no live campaign it stays parked, noted "answered — awaiting re-admit", with Redrive offered (#503).
- [user] The issue sheet shows a delivered answer read-only in place of the reply box, so an answered issue is not answered twice; `vetinari answer` can still replace it (#503).
- [user] Gate logs are now named `gate-<ts>-<n>.log` and created exclusively, so two gate commands (or two tasks gating in parallel) that finish in the same millisecond no longer overwrite each other's log — each `gate-result` points at its own output (#478).

**Documentation:**
- [user] `docs/ticket-contract.md` no longer says a backticked non-file word always forbids confidence: it does on a `Touches:`/`Files:` line, but on a `Creates:` line it becomes a bare `Creates:` key and the ticket stays confident (#487).
- [user] The GitHub config template, the README, and the user guide catch up with the findings throttle (#511): the `githubTracker()` seam lists name `findOpenIssue` (seven seams), the GitHub template offers commented-out `maxFindingsPerRun` and `findingSeverityFloor` lines, and the user guide's Findings bullet covers dedupe, the severity floor, the per-run cap, and the digest comment.
- [user] The ticket contract and user guide now tell ticket writers to cite a new directory (or new package) in `Creates:` by its full path from the repo root — a partial path such as `newdir/a.ts` keys differently from `src/newdir/a.ts` and does not collide, so both tickets would land in one wave (#489).
- [user] `vetinari help` and the command reference now say `graft` re-layers added issues file-disjoint rather than basename-disjoint, matching how fileKeys are compared as resolved paths; ADR 0014 is updated to match (#485).

### Collected changes — October 5, 2026

**New features:**
- [ops] `githubTracker({ repo?, findingLabels? })` is a config preset that wires all six GitHub tracker seams (`fetchTask`, `blockedBy`, `listByLabel`, `postComment`, `onIssueMerged`, `reportFinding`) in one spread — `...githubTracker()` — so an improvement to the GitHub wiring reaches every project when vetinari upgrades. The repo is derived from `origin` unless given; findings are filed with `findingLabels` (default `needs-triage`); a field set after the spread wins (`onIssueMerged: undefined` turns that hook off). The individual `github*` factories stay exported for custom wiring (#449).
- [ops] vetinari's own config and the jjforge example now spread the preset: vetinari gains `postComment`, and jjforge gains `listByLabel` and `onIssueMerged` (#449).
- [user] `vetinari init` in a project whose `origin` is on github.com (`git@github.com:` or `https://github.com/`) now writes a `vetinari/config.mts` that spreads `...githubTracker()` instead of a `TODO` `fetchTask` stub and commented-out resolvers; any other `origin` (none, an SSH host alias, GitHub Enterprise, another host) still gets the skeleton, and `init --dry-run` says which config it would write and why. An existing config is still never touched (#450).
- [user] `vetinari init` now checks for the GitHub labels the `githubTracker()` config relies on (`ready-for-agent`, `pending-verify`, `needs-triage`) when it writes that config. On a terminal it reads the repo's labels with `gh` and offers to create any that are missing; if you decline, or `gh` can't read the labels, it prints the `gh label create` commands instead. Off a terminal, or with `--dry-run`, it makes no `gh` call and prints the commands for all three (#482).
- [user] Slow gates are flagged: at every wave settle (after the wave-done line, or beside the stop line when a wave parks or fails) the terminal names a gate whose campaign median green run is ≥ 1.5× and ≥ 30s over the median of all its earlier green runs (once per campaign, even across a redrive), and the dashboard project page shows a "Slow gates" section while the latest campaign has one. Information only — no verdict, park or exit code depends on it (#445).
- [ops] A gate can set `budgetSeconds`; any run over it — green or red — is flagged as a slow gate at each settle whose wave had one. The budget is logged on each `gate-result`, so the dashboard reads it without the project config (#445).

**Improvements:**
- [ops] The issue conventions now say a ticket that adds, removes or renames a command or flag, or changes its `--help` text, lists the CLI files on its `Touches:` line: `src/help.ts`, `docs/reference.md` when the `MODES` table changes, and `src/cli-dispatch.ts` (post-config command) or `src/cli.mts` (host-level command, or a new dependency handed to `dispatch`). `/fileset` infers those files for such a change, and `/check-brief` reports a marker missing them under Other findings, so co-wave tickets that both edit the help file no longer collide at merge unannounced (#468).
- [user] `campaign --dry-run` now closes with every selected ticket's resolved file-set and `confident` verdict — one line per ticket, for a one-issue selection too, and printed before the refusal when the plan halts on an under-specified ticket — so a triager can check what the planner will read without running a campaign (#476).
- [user] The planner no longer splits tickets that create same-named files in different directories (`Creates: src/a/index.ts` and `Creates: src/b/index.ts`) into separate waves: a `Creates:` cite now keys to a path, its directory resolved by longest-suffix match against the tree's directories, so it still collides with a `Touches:` of that file. A bare or ambiguous `Creates:` cite keeps colliding by basename (#480).
- [ops] Sandcastle never writes host-side git config — its `safe.directory`, `user.name` and `user.email` writes all run inside the container — so a project's `hostEnv: { GIT_CONFIG_GLOBAL: … }` is unnecessary: remove it. While it stays, the file it points at must `[include]` your real global git config, or host-side git (the fetch before worktree creation) loses your credential helper and prompts. vetinari's own config and the jjforge example no longer set it, and the `hostEnv` docs no longer claim it is needed (#469).
- [user] A run whose agent CLI is too old for the model (Claude Code's "does not support this model; version … or newer is required") now parks `outdated-agent` instead of failing. A campaign parks with that reason, and its notice and terminal line say to rebuild the image with `vetinari build`, then `vetinari redrive`. The redrive re-runs those members. The record is never announced per issue and `vetinari answer` refuses it (#444).
- [user] `campaign`, `redrive`, `run` and `baseline` warn when the image is older than `vetinari/Dockerfile`'s last change (its mtime or last commit, whichever is newer), naming both times and suggesting `vetinari build`. The warning never stops the command (#444).

**Bug fixes:**
- [ops] The per-wave changelog collect no longer throws on a fragment that was staged but never committed; that case broke with the staged-file fix, after the wave had merged (#473, #459).
- [user] `vetinari changelog collect` no longer writes a bare bold label for a fragment section that has no bullets under it (#452).
- [user] `vetinari install --dir` with no value, or with another flag as its value (`--dir --dry-run`, `--dir --force`), now refuses (exit 4) with `install --dir needs a directory, e.g. --dir ~/bin` — it no longer installs into `./--dry-run/vetinari` or silently falls back to `~/.local/bin` (#467).
- [api] `runGates` takes an optional `stopped` check, and `runLoop` passes its own: a gate abandoned by a stop runs no further gate command against the closed sandbox, and records nothing (no gate log, `gate-result` event or activity entry) after the `stopped` park (#474).
- [user] The log-view header (live tail, archived runs, landing event-log feed) no longer wraps its title to two lines at widths just above 640px; the controls drop to a right-aligned second row instead (#475).
- [user] A `Touches:`/`Files:`/`Creates:` marker line now takes every backticked token as a file cite, so an extensionless or dotfile cite such as `Makefile`, `.gitignore` or `Dockerfile` resolves against the tree (or, when absent, makes the ticket not confident) instead of being silently dropped while the ticket still resolved confident. A body marker line that cites only a non-file word now shadows a comment's marker and halts the planner rather than deferring to the comment. The whole-body fallback still ignores backticked prose words (#477).
- [ops] Outbox records are now written atomically, and the outbox listing skips and logs an unreadable record as `outbox-record-unreadable` instead of throwing — one torn record no longer breaks the gateway tick for every project (#442).
- [user] The dashboard issue sheet now shows the "pruning… #N will drop from the plan on the next refresh" note after a successful prune, instead of hiding it with the prune panel; the Prune button and confirm are put away so no second prune starts, and the note no longer carries over to the next issue opened (#448).
- [user] A merged issue whose parked record survived in a still-open wave no longer reads parked on the project page, the landing card, the parked counter or the cross-repo parked queue (#465).
- [user] A campaign wave held by a member whose run was stopped (signalled outside `vetinari stop`, e.g. its container killed) now says to `vetinari redrive` — both the terminal stop line and the operator notice — instead of telling the operator to `vetinari answer` a park that has no question (#441).
- [user] A stop request from a campaign that died before parking no longer reads as pending on every later redrive: `vetinari stop` sends the stop again instead of reporting one already pending, and the dashboard's Stop control no longer shows "Stop pending" on a campaign that is not stopping (#463).
- [user] A ticket body whose cited `Touches:`/`Creates:` line is followed by a cite-less one (`Touches: none`) now shadows comment marker lines and resolves with no files and not confident, as the ticket contract says; a body whose marker lines all cite nothing still falls back to the comments (#483).
- [api] `runGates` also honours its `stopped` check after the changed-files `git diff`: a stop that lands during the diff abandons the gate before its `gate` event and activity entry, so nothing is logged after the `stopped` park (#484).
- [api] `packageScopedFileSet` now ships as a `vetinari` export beside `defaultFileSet` (replacing the `examples/package-scoped-fileset.mts` recipe), and keys every cite by its package: an ambiguous `Touches:` cite and a `Creates:` cite whose directory matches several tree directories key to every directory they may name, rather than `.`, so they no longer share a wave with a same-package ticket; `./x.go` keys to the root package, and a bare `Creates:` cite resolves not confident, since its package is unknowable (#466).
- [user] A `--now` stop (`vetinari stop --now`, a second Ctrl-C, or closing the terminal) now pauses the campaign instead of failing it when the signal kills a run before it can park itself — while it is still starting, or as it exits after its verdict. The campaign parks that run `stopped` itself (or, if it still holds a parked record, keeps that record as it is), a run that already reached a verdict keeps it, and `vetinari redrive` picks the campaign up without `--override` or a prune. A run killed by a signal with no stop requested is still a failure, now named by the signal (`error(SIGKILL)`, not `error(null)`) (#464).

**Documentation:**
- [user] The default TDD prompt no longer sends campaign agents to the README's Modes table, which no longer exists; it points them at the project's command reference instead (in vetinari, `docs/reference.md`, generated from `MODES` in `src/help.ts`) (#437).
- [ops] The config template and the user guide now say to order gates cheapest first (generate/format, lint, then tests) and how to keep a test gate fast (#446).
- [internal] The design doc's risky-control rule (§11 and appendix A) now records that for Stop only the Stop now button wears the risky-action coral; the Stop button and Stop's shared confirm dialog stay neutral, matching the dashboard (#471).
- [api] The event-kind tables in `docs/reference.md` and design §2.1 now match what the event log writes: `taskId` (not `task`), `slots` on `campaign-start`, `merged?` on `wave-done`, `fileKeys` (not `basenames`) on `graft`, `name?` on `campaign-done`, a `grace-wait` row, separate `campaign-parked`/`campaign-failed` rows, optional fields marked `?`, and corrected emitters for `parked`, `failed`, and `prune` (#454).
- [user] New `docs/ticket-contract.md`: the one consumer-facing page on what vetinari reads from a ticket (where the file-set marker is read, its syntax, dependencies, labels read and written, what the agent sees) and how to self-check it with `campaign --dry-run`; `docs/issue-conventions.md` and the `/fileset` and `/check-brief` skills now link to it instead of restating it (#476).

### Agents told how findings reach the host — October 4, 2026

**New features:**
- [user] New `vetinari install [--dir <d>] [--force] [--dry-run]` puts the CLI on PATH for every project on the host: it writes a `vetinari` `/bin/sh` wrapper (default `~/.local/bin`) that runs PATH's `node` with this checkout's absolute tsx loader and `src/cli.mts` — no `npx`, `npm link` or global prefix, so it works on a nix host and in a project with no `node_modules`. A rerun rewrites its own wrapper; a foreign file at the target is refused (exit 4) unless `--force`; a directory off PATH still installs and prints the `export PATH=…` (or `fish_add_path`) line to add. Bootstrap it once per machine with `npx vetinari install` from where the package is installed; re-run it after moving the checkout (#358).
- [user] `vetinari stop` stops a running campaign: the wave in flight finishes and integrates, then the campaign parks `stopped` before the next wave and exits 2; `vetinari stop --now` stops its runs at once (each parks itself `stopped`, keeping its work) and skips that wave's integration. `vetinari redrive` resumes it, landing banked greens without a rerun and re-running interrupted members (#403).
- [user] Ctrl-C on a campaign is now a graceful stop, and a second Ctrl-C (or closing its terminal) is `stop --now`; child runs sit in their own process group, so none outlives the campaign (#403).
- [user] The dashboard and `vetinari parked` show a stopped campaign as parked (`stopped`) with `vetinari redrive` as the move, not idle or crashed (#403).
- [api] The event log gains `stop-requested { index }`, and `campaign-parked` carries `reason: "stopped"` for an operator stop (#403).
- [user] The dashboard's project page gains a **Stop** campaign control beside graft and redrive: while a campaign is running it opens a confirm dialog offering **Stop after this wave** or **Stop now**, and a stop already requested reads "stop pending: finishing wave N" until the campaign parks; greyed with "no campaign running" otherwise (#432).
- [api] New `POST /stop` dashboard route (form fields `project`, optional `now`): shells `vetinari stop [--now]` in the project root — 303 to the board on success, 409 when no campaign is running, 502 when the stop fails or does not finish (#432).

**Improvements:**
- [ops] The TDD prompt every campaign agent gets now says the container has no GitHub login, so the agent shouldn't run `gh`. It says to note defects unrelated to the task and report them as `<finding>` blocks when the final harvest turn asks, which the host files through `reportFinding`. With no harvest turn, they go in the final message. Until now only vetinari's own `CLAUDE.md` said this, so other projects' agents tried `gh issue create`, failed, and buried the finding in their closing account (#440).
- [user] `statusline install` now defaults its run command to `vetinari statusline` (was `npx vetinari statusline`, which failed outside this checkout); `--run-command` still overrides it. A project already wired keeps its existing command (#358).
- [api] `DEFAULT_RUN_COMMAND` is now `"vetinari statusline"` (#358).
- [user] A project's `vetinari/config.mts` now type-checks in the editor and with `tsc -p vetinari`, against the machine's install, with no `package.json`, `node_modules` or symlink in the project: `init` writes a committed `vetinari/tsconfig.json` (also into an existing project that lacks one, without touching its config), which extends a machine-local `.vetinari.local/tsconfig.json` that every vetinari command keeps pointed at the running install (#433).
- [internal] The dashboard's event narration, wave labels, festive helpers, tracker-task and parked-question parsers move out of `dashboard-model.ts` into `dashboard-event-text.ts`, with their tests in `dashboard-event-text.test.ts`; `dashboard-model.ts` re-exports every moved name, so no importer changes (#416, #425).
- [internal] The dashboard's event reduction and lifecycle — `reduceCampaign`, the issue lifecycle, membership and phase readers, issue-detail reconstruction, the wave and campaign folds and the `campaign*` predicates — move out of `dashboard-model.ts` into `dashboard-lifecycle.ts`, with their tests in `dashboard-lifecycle.test.ts`; `dashboard-model.ts` re-exports every moved name, so no importer changes (#416, #426).
- [internal] The dashboard's archived-run listing — `listArchivedRuns`, `summarizeRun`, `archivedRunState`, `parseRunTimestamp` and the `ArchivedRun`/`ArchivedRunState` types — moves out of `dashboard-model.ts` into `dashboard-archived-runs.ts`, with its tests in `dashboard-archived-runs.test.ts`; `dashboard-model.ts` re-exports every moved name, so no importer changes (#416, #427).
- [internal] The dashboard's status assembly — `buildStatus`, `buildStatusWithIssueNames`, `buildAllStatus`, `selectStatus`, `stopPending`, the per-project status config helpers (`logFileOf`, `archiveStatusConfig`, `statusConfigFromPointer`, `baseBranchForProject`) and the `StatusIssue`/`StatusWave`/`ParkedIssue`/`CampaignStatus` types — moves out of `dashboard-model.ts` into `dashboard-status.ts`, with its tests in `dashboard-status.test.ts`; `dashboard-model.ts` re-exports every moved name, so no importer changes (#416, #428).
- [internal] The dashboard's live tail (`buildLiveTail`, `inFlightRunning`, `TAIL_SNAPSHOT_CAP` and the tail types) and the live-update stream's event helpers (`appendedEvents`, `SSE_NOISE_EVENTS`, `viewRelevantEvents`) moved out of `dashboard-model.ts` into `dashboard-live-tail.ts`, with their tests in `dashboard-live-tail.test.ts`; `dashboard-model.ts` re-exports them by name, so no importer changed (#429, split from #416).
- [internal] The dashboard's landing view and cross-project feed (`buildLanding`, `buildFeed`, `cardState` and their types) move out of `dashboard-model.ts` into `dashboard-landing.ts`, with their tests in `dashboard-landing.test.ts`; `dashboard-model.ts` is now a permanent re-export barrel over six modules — `dashboard-event-text.ts`, `dashboard-lifecycle.ts`, `dashboard-archived-runs.ts`, `dashboard-status.ts`, `dashboard-live-tail.ts` and `dashboard-landing.ts` — so no importer changes (#430, #416).

**Bug fixes:**
- [user] The dashboard's Redrive confirm and issue-sheet Reply no longer answer "done" the moment their child is spawned. They wait a short startup window: a clean or parked exit goes back to the board as before, a refusal (exit 4) or a child that dies starting shows its own last line inline — in the redrive dialog or under the reply box, with the typed reply kept — and a child still running answers "started" with the path of its log file. Both controls read busy ("redriving…" / "sending…") while in flight (#369).
- [ops] `redrive` and `answer` started from the dashboard now write their stdout and stderr to `.vetinari.local/logs/dashboard/<verb>-<ts>.log` instead of the dashboard's own console; `POST /redrive` and `POST /answer` answer 303, 409, 502 or 202 accordingly (#369).
- [user] One unparseable (zero-byte or torn) parked record no longer takes a project's dashboard down or crash-loops the gateway: the parked listings skip it, log it as `parked-record-unreadable` naming the file, and return the rest. Parked records are now also written atomically, so a writer killed mid-write can no longer leave a torn record behind (#381).
- [user] A project's `vetinari/config.mts` now loads its `import … from "vetinari"` (and `"vetinari/<subpath>"`) from the running install, so a freshly `init`-ed project no longer fails with `ERR_MODULE_NOT_FOUND` and needs no hand-made `node_modules/vetinari` symlink; the running install always wins over any project-local copy (#421).
- [user] A campaign parked on a member's question or stall now sends its own Telegram notice naming the parked members and pointing at `vetinari answer` (or prune then `vetinari redrive`), instead of wrongly reporting that the base gated red and needs a fix-forward (#423).
- [user] The dashboard's Prune control now reads as working: while the preview computes, the button shows `previewing…` and ignores a repeat click; Confirm shows `pruning…` while the prune runs and reports a failed prune in its own words instead of claiming the issue will drop from the plan (#365).
- [api] `POST /prune` with `confirm` now awaits the prune under the dashboard's child cap: 303 on success, 502 with the child's last stderr line on failure, 202 when the prune is still running at the cap (#365).
- [ops] Host-side git no longer prompts for credentials on a terminal: vetinari sets `GIT_TERMINAL_PROMPT=0` on its own process when the config loads, so a pre-worktree fetch with no usable credential fails fast instead of blocking until `Worktree creation timed out after 30000ms` stops the campaign. A project can override it in `hostEnv` (#398).
- [user] After a redrive re-gates a red base to green, the wave's merged members are relabelled through `onIssueMerged` (to `pending-verify` in a GitHub config), including those merged before the park — they no longer keep `ready-for-agent` and get picked up again by the next campaign (#420).
- [user] A changelog collect (the per-wave fold, `vetinari changelog collect`, and `tidy --apply`) now folds only real fragments — a `changelog.d/*.md` file with a `section:` line at column 0 — and deletes only the files that contributed a bullet. A README (even one with an indented format example) is left in place untouched, and a botched fragment (bullets with no `section:` header, or a header with no bullets) is no longer silently deleted but left in place and named in one line of the collect's output (#357).
- [api] `applyCollect` and `foldFragments` results gain a `nearMisses` list, `applyTidy` returns it, `collectWaveChangelog` returns it as an optional field and records it on its `campaign-changelog-*` event, and `Fragment` gains an optional `nearMiss` reason; the new `FragmentNearMiss` / `FragmentNearMissReason` types are exported. `collected` and `skipped` are unchanged (#357).
- [user] A redriven campaign whose process dies mid-wave now reconciles its in-flight members to `parked (crash)` instead of leaving them reading `running` forever: only a stop marker written since the latest `wave-start` counts as a clean stop, so the earlier run's `campaign-parked`/`campaign-failed` no longer masks the crash (#419).
- [user] A fresh `campaign` now refuses while the last campaign is parked on a red merged base, naming the parked wave and pointing at `vetinari redrive`, rather than archiving the park out from under the redrive; `--supersede` archives it and starts fresh (#405).
- [user] Campaign planning now skips any selected issue whose campaign merge commit is already on the base — even when its label still says ready — and names each skip in the plan and `--dry-run`, so merged work is never re-run as a no-op; a skipped issue counts as a satisfied blocker, and `--include-merged` plans it anyway (#405).
- [user] A run whose turn ends without a completion signal (its iteration limit reached mid-work) is now nudged once to commit and signal instead of being parked `stalled/no-commit` as a no-op; a `no-commit` park names any uncommitted worktree changes instead of saying the agent produced no change, and says COMPLETE only when the agent signalled it (#402).
- [user] The landing card and the cross-repo parked queue now count parked records by the same rule as the project page: a record for an issue outside the current campaign's plan, in a closed wave, or from a superseded campaign no longer makes a finished project read PARKED. When the live log is empty, every surviving record still counts (#379).
- [user] The dashboard's Redrive control and `POST /redrive` now allow a redrive for a campaign stopped between waves — a wave completed and a later wave not yet entered, as pruning a wave's last parked issue leaves it — instead of greying out with "no campaign to redrive" (#366).
- [ops] The per-wave changelog collect commit no longer sweeps in a file the operator had already staged: it commits only `CHANGELOG.md` and the collected fragments, and anything else in the index stays staged (#459, #364).
- [user] On phones the live-tail header's controls row now shrinks to fit the pane: at ~375–400px the download button was still pushed out of view and clipped (#460, #336).
- [user] A `--now` stop (a second Ctrl-C, SIGTERM or SIGHUP) now signals a member re-admitted after the grace window, and the wave parks `stopped` instead of the campaign hanging on that run; a stop requested during the grace wait now ends the wait at once (#461, #403).
- [user] A run that is stopped while its gate is running now parks `stopped` at once instead of waiting for the gate, and a gate that would have gone green no longer swallows the stop; a stopped run also starts no further turn (no nudge, no red-gate resume) (#462, #431).

**Security:**
- [user] The dashboard now refuses browser-borne requests before any route runs: a `Host` that is not an IP literal, `localhost`, or an allowlisted name gets a 403 (closing DNS rebinding), and a request whose `Origin` is not the dashboard's own `http(s)://<Host>` gets a 403 (closing a cross-site POST to `/answer`, `/prune`, `/graft` or `/redrive`). Requests with no `Origin`, such as curl, are unaffected (#361).
- [ops] New `VETINARI_STATUS_ALLOWED_HOSTS` (comma-separated, case-insensitive) admits a MagicDNS or reverse-proxy name for both `vetinari status` and the gateway's dashboard; a reverse proxy must pass the original `Host` through (#361).
- [ops] Binding the dashboard to a non-loopback address now prints a warning line after the URL line that it is unauthenticated and must be reached only over a private overlay network or an authenticating reverse proxy; the bind still proceeds (#361).

**Code quality:**
- [internal] Every copy of the issue-id normalizer now calls the shared `normalize` in `issue-id.ts`, which also gains a shared `hash` (render an id as `#n`). Ids with surrounding whitespace now normalize the same way at every call site. The browser-shipped `humanizeHostLine` keeps its own inlined `hash` (#377).

**Documentation:**
- [internal] ADR 0021 records the dashboard's posture — unauthenticated by design, private network or reverse proxy only — with design §11 and a new `docs/operations.md` section on exposing the dashboard (#361).
- [user] README, user guide and operations guide now teach `vetinari install` as the once-per-machine step and call the CLI as `vetinari …`; design §1 records the wrapper as how the CLI reaches PATH, with the `npx tsx` shebang kept as the in-repo convenience (#358).
- [ops] The README quickstart and `docs/operations.md` now teach only the shared machine install (ADR 0003): clone vetinari once, `npm ci`, `npm run vetinari -- install`; upgrade with `git pull && npm ci` in that checkout, `vetinari gateway restart`, then `vetinari baseline` per project. The per-project `npm install github:…` / `file:` instructions and every `npx vetinari` example are gone, the status line's hand-wired command is `vetinari statusline`, and the README says Node 22.15+ (#422).

### Log-review skill and a code formatter — October 4, 2026

**Breaking changes:**
- [api] The exported `github*` resolvers (`githubBlockedBy`, `githubFetchTask`, `githubIssuesByLabel`, `githubMarkPendingVerify`, `githubIssueComment`, `githubFindingReporter`) now return promises, and their injectable `run` is `(args) => Promise<string>` instead of `(args) => string`. The `VetinariConfig` seams are unchanged — they already accept a promise — so a hand-written synchronous `blockedBy`/`fetchTask` in a project config keeps working (#368).
- [user] The built-in default agent models are now current: the `claude` provider defaults to `claude-opus-5-5` and the `pi` provider to `claude-sonnet-5-5`. A project that sets no `agent.model` picks these up automatically (#400).

**New features:**
- [ops] `/review-logs` operator skill: reads the project's own `.vetinari.local/logs/` (`digest.sh` boils event, activity and gate logs down to per-task outcomes, turns, tool calls, minutes, failing gates and the files agents touch most) and hunts for where agents struggled — stops, recurring red gates, hotspot files, churn, orientation every agent repeats, brief and doc faults agents report in passing — then checks each against today's code and the tracker and reports ranked, evidence-backed changes to the project. It files only the ones you choose (#412–#418 came from its first run).
- [user] A `vetinari run` that gets SIGINT or SIGTERM now stops its container, keeps its work, and parks itself with a new `stopped` park reason instead of dying with no record — it exits `2`. This covers a standalone run and a campaign's child run. A `stopped` park is never announced on Telegram and cannot be answered: `vetinari run <id>` continues a standalone run, a redrive continues a campaign (#431).
- [internal] Added `stopped` to the `ParkReason` enum and every place that lists park reasons (gateway recovery/announce/index, the dashboard sheet's fix-forward map and issue moves, the wave-park fold, and the docs). `runLoop` installs a SIGINT/SIGTERM handler for its own life via a new `LoopDeps.onStop` seam, and `DispatchDeps.exit` lets a stopped `run` exit `2` without waiting on the abandoned agent call (#431).

**Improvements:**
- [internal] The codebase is formatted with Prettier (pinned dev dependency, `.prettierrc.json` with a 140-column width, the closest to the existing style): `npm run format` writes, `npm run format:check` checks, and `CLAUDE.md` names the command, so campaign agents stop hunting for a formatter that wasn't there. The whole tree was reformatted once (#414).
- [ops] The default agent prompt (`prompts/tdd.md`) now lists the valid changelog `section:` labels and the four audience tags inline, instead of pointing at `docs/changelog-conventions.md` — which does not exist in consuming projects, so the pointer led nowhere there and cost an extra lookup on almost every run here. A drift test pins the prompt's label list to `SECTION_ORDER` (#415).
- [ops] `/check-brief` now flags line-number cites in a brief (they go stale before the run, suggesting a symbol-naming rewrite), reports as a blocker a brief that builds on an open issue with no native `blocked_by` edge (read from `gh api .../dependencies/blocked_by`), and names README/`docs/*` files the change must update that the `Touches:` marker leaves out. `docs/issue-conventions.md` and `/fileset` now say doc files a change updates belong on the `Touches:` line like any source file, so co-wave tickets don't collide on an unmarked doc at merge (#418).
- [api] The `github*` tracker resolvers' `repo` argument is now optional and defaults to the project's `origin`-derived `owner/repo` (#338).
- [user] A project config no longer needs to repeat `owner/repo` per resolver; a resolver whose repo can't be derived refuses with a message saying to pass it explicitly (#338).

**Bug fixes:**
- [ops] The wave changelog-collect commit now stages only `CHANGELOG.md` and the fragments it collected, so a campaign running alongside your work can no longer swallow unrelated edits in your checkout (#364).
- [user] `graft`, campaign planning, `prune` and the dashboard's graft/prune previews now make their per-id GitHub calls concurrently. The shipped `gh` resolvers ran synchronously, so a `Promise.all` fan-out over them actually ran one `gh` after another — a 12-id graft took ~7s (24 serial `gh` invocations). The default runner is now promise-based, so the fan-outs overlap as written (#368).
- [ops] vetinari's own project config now wires `reportFinding`, so the harvest turn runs on a green campaign run and incidental findings are filed as `jjforge/vetinari` issues (labelled `needs-triage`, `P2`). It was never set, so the loop skipped the harvest entirely and agents' findings died with the sandbox — the container has no `gh` login for them to fall back on (#413).
- [user] `campaign <label>` now considers every open issue carrying the label. It used to select at most 30, because the label lookup never raised `gh issue list`'s default limit, so a larger label silently lost its oldest issues while the plan still said "0 unreachable". The lookup now fetches up to 1000, and a label that fills that limit prints a line saying some issues may be missing (#434).
- [user] On phones (under 640px) the live-tail header no longer breaks: it now wraps so the title stays on one line and the agent dropdown, filter, pause and download controls move to a full-width row of their own beneath it — nothing is clipped. Every pane sharing the header (live tail, archived runs, landing event-log feed) inherits it; the desktop layout is unchanged (#336).
- [user] A standalone `run`/`answer` that fails now prints a `*** FAILED — <reason>` banner and the re-run command instead of exiting silently; a parked verdict prints a matching `*** PARKED (<reason>) — <question>` banner and its answer command, following the GREEN banner's `--json` and campaign-child rules (#355).
</content>
</invoke>
- [user] The dashboard no longer keeps a member, its wave, and the campaign reading failed after `redrive --override` re-runs a failed member — a spawn for a failed member now promotes it back to running, and the live tail follows it again (#399).
- [internal] Loosened the `graftCarry` wiring assertion in the dashboard project-render tests to tolerate whitespace, so it no longer false-reds under `node --test`'s TypeScript type stripping (#412).
- [user] A campaign now holds its liveness lease for its whole life, not just while a wave drains, so a second `campaign`/`run`/`redrive` is refused — and an `answer` only delivers — during integration and gating too; a fresh `campaign` over a live one is refused with "a campaign is already running for <project> — campaign refused." (#424).
- [ops] Between waves the campaign lease sits at zero demand, so other projects keep every slot while it integrates, gates, and plans the next wave (#424).

**Infrastructure:**
- [ops] Added an `npm test` script matching the test gate's runner (`tsx --test src/*.test.ts`), and a commands line in `CLAUDE.md` naming typecheck, full-suite, and single-file test commands so agents stop guessing runners (#412).

**Documentation:**
- [user] A documented `fileSet` recipe for package-scoped languages (`examples/package-scoped-fileset.mts`, `packageScopedFileSet`) widens each file-set to its directory so same-package tickets land in separate waves, and the agent prompt now asks for unique, feature-specific names for new package-level identifiers so co-wave siblings do not redeclare the same symbol (#404).

### Collected changes — October 4, 2026

**Breaking changes:**
- [user] CLI refusals now exit `4` (refused), distinct from `1` (failed): a deliberate "no" — "not a git repository", an unknown mode, a missing required argument, a project qualifier that names another project, a live-campaign "run refused" — exits `4` with its message alone on stderr. `--help`/`-h`/`help` now exit `0` on stdout (help is not a refusal); a bare `vetinari` and an unknown mode print usage on stderr and exit `4`. `migrate` with conflicts exits `4` (was `1`). The `gateway status|start|stop|restart` systemctl pass-through is unchanged (#354).

**Bug fixes:**
- [user] Deliberate CLI refusals reach you as their one line, not a Node stack trace: "not a git repository", the planner's under-specified halt, the qualifier refusals, a bad `--agent`, and the rest now print the message alone on stderr. Choosing `s` (stop) at the campaign under-specified prompt is delivered as `stopped — add Touches:/Creates: lines to #… and re-run` (no `--on-underspecified` hint), not a crash-looking trace. Genuine defects still print their stack and exit `1` (#354).
- [user] The live-campaign "run refused" line moved from stdout/exit `1` to stderr/exit `4`; the "redrive refused" and "not parked — nothing to answer" no-ops are unchanged (stdout, exit `0`) (#354).

### Operator skills ship with vetinari — October 3, 2026

**New features:**
- [ops] Vetinari now ships its operator skills in `skills/` — `/fileset` (fill in file-set markers before a campaign), `/triage-placement` (place issues under epics and wire native `blocked_by` edges) and `/verify-pending` (check `pending-verify` issues on the base and close the resolved ones) — and `scripts/install-skills.sh` links them into `~/.claude/skills`, so every project on the machine uses one copy that tracks the checkout instead of a per-repo copy that drifts. `/fileset` no longer hard-codes this repo and now warns against citing the changelog fragment (#406).
- [ops] `/unpark` operator skill: diagnoses a parked issue from its parked record, turn log, event log and branch, checks the agent's claim against the code, says whether the brief was at fault, recommends a move and prints the exact command — `vetinari answer` for a question or stall, a fix then `vetinari redrive` for a conflict, red base or crash. It runs nothing that changes campaign state (#408).
- [ops] `/check-brief` operator skill: before an issue goes `ready-for-agent`, a fresh subagent reads its brief against the base branch and reports names the criteria rely on that don't exist, criteria that contradict the out-of-scope list or each other, criteria no test could check, and a file-set marker that doesn't resolve (the changelog fragment, which markers leave out, is not flagged). It changes nothing (#409).
- [ops] `/ask-vetinari` operator skill: a router you invoke by name when you don't remember which vetinari command, move or operator skill fits — it walks setup, the issues → green base flow (`/check-brief`, `/triage-placement`, `/fileset`, `campaign --dry-run`, `campaign`, `/verify-pending`), the move each park reason asks for (via `/unpark`), prune/graft, housekeeping and the host gateway.

**Improvements:**
- [user] `vetinari --help` and `docs/reference.md` no longer carry a tracker issue number in the `build` mode blurb (#410).

**Bug fixes:**
- [ops] `scripts/install-skills.sh` now finds the repo from its real path, so it links the skills when run through a symlink instead of creating a dangling entry named `*`; it fails when it finds no skills, and exits non-zero when a real directory blocked a skill, after linking the rest (#407).
- [user] `vetinari build` now runs `docker build` directly (passing the host uid/gid as AGENT_UID/AGENT_GID build args) instead of shelling sandcastle's `build-image` CLI, so it works in a correctly-configured project with no `.sandcastle/` directory — the stray dir the `stateDir` fork pin exists to eliminate (#396).

### Collected changes — September 4, 2026

**Improvements:**
- [ops] The `fileSet` resolver's `files` now carry resolved repo-relative paths (a bare basename only where a cite is genuinely ambiguous), and an ambiguous bare filename stays confident and collides with any file of that name rather than halting the plan (#386).
- [api] The persisted `graft` event now names its layering input `fileKeys`, matching the resolved-path vocabulary the reducer folds it with; a log written before the rename (carrying `basenames`) still folds correctly — the reducer's reader accepts either, preferring `fileKeys` (#394).

**Bug fixes:**
- [user] `campaign` plans now validate every ticket's file-set against one tree snapshot taken on first resolution, instead of re-walking the repo per ticket — so a plan's tickets can no longer disagree about the tree, and an N-ticket plan walks the tree once, not N times (#385).
- [user] The host slot budget now allocates by demand, not weight alone: a project takes at most the number of slots it actually has work for (its live containers plus its still-queued tickets), so a one-ticket wave no longer reserves its whole weighted cut and leaves the host idling while another project's tickets are refused — the surplus flows to the project with queued work. Under genuine contention the weighted floor still holds (#387).
- [user] A cited path carrying a `:line` or `:line:col` suffix (e.g. `` `src/host-slots.ts:329` ``) now resolves to the real file instead of failing the file-set check — a line-numbered body, or a `Touches:`/`Creates:` marker line whose cite points at a line, no longer halts campaign planning (#388).
- [ops] A red gate's report now selects the failing tests out of TAP output — each `not ok` line with its YAML diagnostic (`error`, `location`, …), capped with a count of any omitted — instead of blindly tailing the log, so a failure above the tail window is no longer invisible and the `campaign-parked` notice names what broke rather than showing only passing tests. Non-TAP output (e.g. `typecheck`) still tails as before (#389).
- [user] A campaign parked on a redrive-only reason (red-base, conflict, crash) — which writes no per-issue parked record — no longer reports "nothing parked". `vetinari parked` and the gateway `/status` now name the park reason and the recovery it needs (fix forward then redrive, or prune), and the "reply to a question message" advice appears only when an answerable question/stall park exists (#391).
- [user] Wave planning no longer treats two distinct files that merely share a basename (e.g. `a/b/c/foo.md` and `a/c/foo.md`) as a collision: each cite now resolves to its real repo-relative path by longest-suffix match against the tree, so tickets touching different files stay in one wave instead of being needlessly spilled apart (#386).

### Collected changes — September 3, 2026

**Improvements:**
- [api] `graft <ids…> --json` on a real (non-dry-run) rejected batch now prints the `graft-closure {json}` line and exits non-zero (a bare `graft` still prints no JSON), so a caller can read the per-id verdicts of a refused graft without re-running a dry-run (#367).
- [user] A `graft` that can't run (no open campaign, the latest campaign settled) now prints its one-line reason to stderr and exits non-zero, instead of a stack trace — the same sentence the dashboard now surfaces inline (#367).
- [user] `prune <issue> --purge` is now the true-drop it was documented as: it additionally deletes each dropped member's `agent/<id>` branch and worktree, disclosing per member the branch, its commit count not reachable from the base, and the worktree path before acting. `--purge --dry-run` prints that same disclosure and deletes nothing (#380).

**Bug fixes:**
- [ops] A zero-byte or otherwise unparseable registry pointer no longer crash-loops the host gateway and blanks the dashboard for every project: `listProjects` now skips a pointer it cannot parse (logging `registry-pointer-unreadable` with the file) instead of throwing, and `register`/`writeRouting` write atomically via a same-directory temp file and `rename`, so an interrupted writer leaves the old pointer or a stray `*.tmp` — never a truncated file (#372).
- [user] The dashboard graft control no longer reads a failed graft as success: a non-ok `POST /graft` (a 502, 400 or 404) now shows the route's own response body inline and keeps the typed ids, instead of silently clearing the input and reporting nothing. An unevaluable blur-time preview discloses its message inline but leaves the button enabled (#373).
- [user] `graft` no longer reads a malformed id (e.g. a quoted `"875"`) as a project qualifier: it now takes a `<project>` qualifier only when a leading non-issue token is followed by an issue token (prune's rule), so a typo'd batch is rejected whole as "not an issue id" instead of erroring about the wrong project or a phantom missing issue (#374).
- [ops] Graft's dashboard and CLI verdicts now name a garbage token "not an issue id" — a new `malformed` rejection decided before any tracker fetch, so a malformed token never costs a tracker round-trip and never renders `undefined` on the board (#374).
- [user] The dashboard graft control no longer reports done seconds before the graft lands: `POST /graft` now shells the project's real `graft <ids…>` and awaits it, so the button holds `grafting…` until the graft is recorded in the log. A batch still running at a 60s cap settles into a persistent "the wave will appear when it lands" note with the input cleared; a graft that breaks surfaces its own last error line inline with the ids retained (#367).
- [user] `prune <issue>` now clears the parked record of every member it drops, so a pruned issue no longer leaves a stale `PARKED` card on a completed campaign; its branch, worktree and session are untouched and stay resumable (#380).
- [user] `prune --dry-run` now previews the parked-record clear in the future tense ("would clear the parked record for …") instead of reporting it as already cleared — a dry-run clears nothing (#382).
- [user] A parked question in the dashboard now renders cleanly whether the agent emitted the XML shape (`<summary>`/`<detail>`/`<options>`) or the older Markdown `options:` shape — the summary reads as the headline, the detail as the body, and each option is a clickable button that fills the reply box; no raw tags leak through (#370).
- [user] The Reply submit button stays reachable no matter how long the parked question is — the reply block now scrolls its own content so the actions row is never pushed off-screen, including on short landscape-tablet viewports (#370).
- [user] A campaign that stops on a `failed` member or a `red-base` merge (neither writes a per-issue parked record) now keeps its log in the live event log instead of archiving it, so `redrive` (or `redrive --override`) can find and continue it with no manual recovery (#383).
- [user] `vetinari parked` and the Telegram park announcement now parse the agent's XML question form (`<summary>`/`<detail>`/`<option>`) instead of printing raw tags, reusing the dashboard's parser; the CLI also lists the options as plain text (#384).

### Collected changes — September 2, 2026

**Bug fixes:**
- [user] A campaign wave no longer collapses into its "completed" chip the moment its last member merges: it stays an expanded card until the wave has actually closed (its wave-level gates ran and `wave-done` logged), so a wave still integrating — or one that then parks `red-base`, holds a conflict-parked member, or fails — is never filed away as finished (#362).
- [user] A wave that had a member pruned now collapses into its completed chip once its `wave-done` lands, instead of staying an expanded card for the rest of the run — the `closed` fold skips pruned members, as the wave-status fold already does (#363).

### Collected changes — September 1, 2026

**New features:**
- [user] `vetinari tg-connect` collects a project's Telegram bot connection — its bot token and default chat — into that project's own `.vetinari.local/host.env`, verified by one send before it writes; prompts on a terminal or takes `--token`/`--chat` for a scripted run, with `--no-verify` and `--force`, and preserves any other keys in the file (#340).
- [user] `vetinari init` now offers to wire the bot connection right after its scaffold on a terminal, and names `tg-connect` in its "Next steps" otherwise (#340).

**Improvements:**
- [user] `campaign <id>` now runs a selection that resolves to a single issue with no `Touches:`/`Files:`/`Creates:` marker and in a project with no `blockedBy` resolver configured — the file-set check is skipped as vacuous (named in the plan provenance) and the resolver requirement stands down, while a configured resolver still drops a lone ticket held by an open blocker outside the selection. `--on-underspecified` is accepted and inert on a one-issue selection (#356).
- [user] `run` now says it merges nothing: `--help` and the green banner both state the work is banked on `agent/<id>` and name `campaign <id>` as what integrates it, so a green run no longer reads as a finished issue. The banner stays suppressed under `--json` and for a campaign's own child run (#339).

**Bug fixes:**
- [user] Dashboard: a `running` issue's row and sheet now show its phase — `starting`, `coding`, `testing · <cmd>` (naming the gate command running now), `filing findings`, or `waiting to merge` — in place of the bare word `running`, so a green waiting for its wave to integrate (steady dot) no longer looks identical to an agent mid-gate (pulsing). Derived from the issue's latest event; the wave tally, live tail, and the five-state roll-up are unchanged (#359).
- [ops] Incidental findings are now harvested from a stalled agent's still-live session too — a budget-exhausted park and a recoverable idle stall each harvest before the container is torn down, not only a green run; findings filed from a non-green session are marked `[unverified: <exit>]` so triage can weigh them as weaker evidence, while a green run's filed form is unchanged and a thrown terminal failure is not harvested (#360).

**Documentation:**
- [user] The design run-loop contract and the user guide's onboarding ladder now spell out that a run banks work on its branch while the campaign is what merges and gates it (#339).

### Collected changes — August 31, 2026

**Improvements:**
- [user] `campaign --dry-run` now names the epic and pending-verify issues its resolvers drop at the tracker edge in an `Excluded:` section of the plan's provenance text, not only as stderr edge logs — so a piped or captured plan keeps the explanation (#343).
- [ops] A project's identity is now derived from its `origin` repo (`owner/name`) and stored on its registry pointer, falling back to the declared name when the repo can't be derived (no `origin`, a non-GitHub remote, or an unparseable URL) (#345).
- [user] A project-scoped command run outside a git repository now refuses in one line naming the directory, instead of silently registering a bogus root. Project roots resolve worktree-safely (via `git --git-common-dir`), so a command typed inside an agent worktree still enrolls the one main checkout (#345).
- [user] `prune` and `graft` now lead with what they act on — the project, the derived `owner/repo` and the issue title (`vetinari · owner/repo#42 — "…"`) — so an issue that belongs to the wrong repo is recognizable (a title that can't be fetched degrades the line to project and id) (#346).
- [user] `prune <project> <issue>` and `graft <project> <ids…>` accept a project qualifier (the spelling the gateway already uses); it is an assertion, not a dispatch — it refuses and changes nothing when it names a different project or when the repo identity can't be derived to verify it (#346).
- [api] The `prune-closure` and `graft-closure` dry-run JSON now carry the `project` and derived `repo`, so a consumer shows the same identity the terminal does without re-parsing prose (#346).
- [ops] The gateway's park announcement now renders through the shared `notice()` skeleton, so its recovery step reads on a `Recover:` line like every other notice (#344).
- [user] The dashboard's live-tail pane now holds its place on screen at all times, collapsing to its head bar (summary: `no agents running`) when no agent is running instead of vanishing from the layout and reflowing the board on every gap between agents; it re-expands and resumes following when an agent returns, unless you folded it yourself with the toggle (#330).
- [user] Risky campaign controls now read as risky: the dashboard's Redrive button and its confirm dialog wear the coral risky-action colour (matching Prune), and Prune's confirm card takes a coral outline in place of its coloured left edge — colour is never the only channel, the confirm dialog and disabled-with-reason guards are unchanged (#328).
- [user] The dashboard's live-bar readout now reads `last activity Ns ago` (from any live surface's last visible append) and shows a quiet `—` before the first activity, so it no longer implies the wave grid is fresh when only the tail is moving (#337).
- [user] On phones (under 640px), the live-tail header drops the redundant agent summary — it duplicates the agent dropdown beside it — reclaiming that width in every pane sharing the header row. This does not yet fit the header at phone widths: at ~440px the title still wraps and the right-hand controls are still clipped, so #336 stays open (#336).

**Bug fixes:**
- [ops] `changelog collect` no longer reorders a consuming project's existing changelog sections. The fold re-renders the milestone it folds into, and it knew only Vetinari's own five section labels, so a project using more (the sibling jjforge's `Security`, `Infrastructure`, `Architecture`, `Testing`, `Code quality`) had them shunted below `Documentation` on any collect — silently, since a repeated-label lint cannot detect a reordering. The fold now knows the full set.
- [ops] `autoRegister` now refuses to overwrite a registry pointer belonging to a different root: two projects declaring the same name no longer silently collapse to one pointer (which routed one project's replies into the other's tree). The incumbent is kept, both roots are named on stderr, and the command still runs (#345).
- [user] `prune` no longer reports a target that is not a member of the campaign as dropped — a non-member is reported as not in the campaign and no prune event is appended (#346).
- [ops] The gateway's Telegram prune confirmation now rides the notice skeleton — a `✂️ <project> · PRUNE · #<issue>` header, the closure the project computed, then the confirm instruction — instead of forwarding the child's raw `prune --dry-run` stdout as the whole message, so the most destructive exchange on a shared bot names its project; a bare `prune <issue>` resolved to the single running campaign names the project it landed on in the message you reply `yes` to (#347).
- [ops] A `run` or `answer` that throws before its container starts — a worktree-preflight failure or an unreachable tracker — now logs one `failed` verdict with the detail to the event log before exiting non-zero, instead of dying with a bare stack trace and no verdict (#341).
- [user] A redrive of a crashed campaign member now resumes its interrupted session on the existing branch when the provider is resumable and the branch already carries committed work, rather than re-running it from scratch; a member with no commits, or a non-resumable provider, still runs fresh (#341).
- [user] A standalone `run` in flight no longer refuses a second `run` for a different issue, an `answer`, or a `redrive` in the same project as "a campaign is already running" — the host lease now records whether it is a campaign or a standalone run, and the campaign-liveness guard matches only a live campaign (#342).
- [user] The summary-line graft control now keeps its state across a live-region refresh: typed-but-unsubmitted issue ids, an inline validation error, and an in-flight `grafting…` graft all survive a log event landing mid-edit instead of being silently emptied (#329).
- [user] The campaign board no longer stops updating after a reply draft is left in a closed issue sheet — the soft-refresh's mid-compose guard, which protected nothing but could freeze the whole board on a stale hidden draft, is removed so every live event refreshes (#348).
- [user] The dashboard now heals a stale board after an SSE reconnect: a re-established live-update stream (after a network blip or gateway restart) re-fetches instead of seeding past the gap, so the wave grid no longer sits disagreeing with the server until the next append (#331).
- [user] The host-log pane now heals on reconnect: lines written to `host.jsonl` while the SSE stream was down (a network blip, gateway restart, or backgrounded tab) appear when the stream returns, instead of being silently and permanently lost for that page. The gear badge corrects itself from the same buffer (#352).
- [user] The live tail no longer goes permanently silent for an issue whose agent stream restarts — a redriven, respawned, or rolled-over `activity-<issue>.jsonl` restarts its per-file numbering, and the tail now recognizes that as a restart and delivers the new run instead of filtering it as already-seen (#353).
- [user] A dashboard tab backgrounded past the OS's connection-close window (iOS 18+ closes a hidden SSE stream ~20s in without an error event, `readyState` still OPEN) now reconnects on resume instead of freezing the whole board until a manual reload — the grid, live tail and host log all come back live; a briefly-hidden tab does not reconnect (#351).
- [user] The issue sheet's reply box now empties when it binds a different issue, so a draft typed for one parked issue can no longer be posted as another issue's answer; closing and reopening the same issue keeps the draft (#349).

### Collected changes — August 30, 2026

**Breaking changes:**
- [user] `prune <issue> <batch…>` (launch a fresh reduced campaign) is removed — `prune <issue>` (with `--purge`) prunes the running campaign is now the only form; use `campaign --dry-run` + editing the selection to launch a reduced one (#293).
- [user] `fileset-check` is removed as a CLI mode — `campaign --dry-run` already reports NOT-confident issues (#293).
- [ops] `demo create` / `demo remove` are no longer CLI modes — the dev fixture is now `make demo-create` / `make demo-remove` (#293).
- [api] The dashboard's `POST /resume` route is now `POST /redrive` and shells `vetinari redrive` (not `campaign --resume`); the old `/resume` path 404s (#295).
- [ops] `migrate` now performs only the one-time layout move and the `orchestrator.env`→`host.env` rename; every other compatibility shim it carried is gone — the `hostWeight`→`containerShare` config rewrite, the `host-slots`→`max-concurrent-containers` ceiling-file rename, the `dispatch`→`gateway` systemd-unit rewrite, the stale `gateway.env` deletion, and the `VETINARI_TELEGRAM_*` strip from the container-gate `.env` (#296). A rename is a breaking change, not something `migrate` absorbs forever (design §9, §13.1); see `docs/operations.md` for the by-hand fixups.
- [internal] Removed the `check-changelog-sections` section lint, its shell tests, and the `make check-changelog-sections`/`check-changelog-sections-test` targets (#297).
- [ops] Telegram `notify` keys now use the settled §2.1 event names. Rename any `category:event` key you route on: `success:wave-merged`→`success:wave-done`, `success:campaign-complete`→`success:campaign-done`, `progress:campaign-resume`→`progress:redrive`, `failure:wave-parked`/`failure:quarantine-paused`→`failure:campaign-parked`, `progress:auto-prune`→`progress:prune`; `progress:queue-start`/`progress:queue-done` are gone (the wave is framed by `wave-start`/`wave-done`). The old→new table is in `docs/operations.md` (#315).
- [api] A `destinations` entry is `{ chat, thread? }` — the `bot` field is removed. One bot per project, its token read from `host.env`, so a destination names no bot (#315).

**New features:**
- [user] `campaign --resume --override` re-runs a failed member on a redrive; without it, a member that failed on the prior run holds its wave and the campaign stops as failed again (prune it or fix it forward instead) (#287).
- [user] A campaign now re-admits a parked member the moment its question is answered mid-wave: the member re-runs and merges in the same wave instead of parking the wave (#289).
- [ops] New `parkGraceSeconds` config field (default 0): at a wave boundary, a member parked as a question/stalled is held for up to this long for an answer before the wave parks; `conflict`/`red-base` parks never wait (#289).
- [user] New `redrive` verb picks an unfinished campaign back up (design §7) — the umbrella verb for continuing after a prune, graft, fix-forward, crash, or failure; `campaign --resume` still works as a one-release alias and prints a notice pointing at `redrive` (#293).
- [user] `campaign`, `run`, and `redrive` take `--json`, which streams the raw event log to stdout for tooling (#299).

**Improvements:**
- [api] The event log gains a `grace-wait` row (its seconds and the waited-on tasks) so the fold and the dashboard can narrate the boundary wait (#289).
- [api] The orchestrator event log now uses one consolidated §2.1 vocabulary — `wave-start`/`wave-done` (was `campaign-batch`/`campaign-batch-done`), `spawn` (was `queue-*`), `merged`/`base-gate` from the integrator, `parked` with a reason (folding the retired `quarantined` and `wave-parked` events), an explicit `failed`, `campaign-parked`/`campaign-failed` stop markers, and `redrive`. One `ParkReason` enum — `question | stalled | conflict | red-base | crash` — is shared by the parked record, the `parked` event, the reducer and the dashboard, with the specific (budget/idle/no-commit, the conflict output) carried in `detail`. Archived logs written in the retired names still render: the log reader translates them through one alias table (#292).
- [internal] Festive wave names no longer touch the durable log or the host lease — the offset is derived at render from the `campaign-start` timestamp, and the host festive cursor is gone (#292).
- [user] Gateway Telegram notices speak the settled vocabulary (#294): a park announcement now uses the one notice skeleton (`⏸ <project> · PARKED · #<issue> (<reason>)`) and prints the exact recovery move its `ParkReason` asks — reply to answer, or `prune`/`redrive` — instead of always saying "reply to resume".
- [user] `/status` now reports each project's campaign state, the wave in flight, and per-state issue counts alongside the parked queue with reasons (#294).
- [user] The dashboard speaks the settled vocabulary everywhere (design §11, §13.1): the red-base recovery banner and the parked-issue sheet button are **Redrive**, the merge-conflict note points at resolve-then-redrive and `vetinari redrive`, and the event-feed filter labels use the §2.1 event names (#295).
- [user] The status line names the reason words for any parked work (e.g. `conflict`, `red base`) beside its per-state counts (#295).
- [ops] Selecting an experimental non-resumable provider (`copilot`/`cursor`/`opencode`) with no `postComment` configured now prints a one-line preflight warning — a parked question cannot be answered without it — instead of only surfacing at a stranded park. `--help` and the provider table mark the three as experimental (#298).
- [ops] `answer` on a non-resumable provider without `postComment` now fails fast with that same line, rather than silently re-running the whole task from scratch (#298).
- [ops] The changelog fragment fold — at wave merge and via `vetinari changelog collect` — now runs only when the project keeps a `CHANGELOG.md`; a project with none has its fragments left in place and logs one line, instead of crashing on the missing file (#297).
- [user] Terminal output for a `campaign`/`run`/`redrive` is now human-readable lines — the plan (waves with ids and titles), per-wave progress, the per-issue outcome, the one-line stop reason and the exact recovery command (`redrive`, `answer <id>`, `prune <id>`) — instead of raw event JSON. JSONL now reaches stdout only under `--json`; the event log file is unchanged (#299).
- [user] The issue sheet now offers exactly the moves a state allows: reply + prune + redrive for a question/stalled park, prune + redrive (with a fix-forward notice) for a conflict/red-base/crash park, prune + redrive for a failed issue, prune alone for a running/unstarted one, and nothing for a completed one — redrive posts to `/redrive` from the sheet itself. The reply panel hoists the question, issue title, and elapsed time above the box, and Reply/Redrive/Prune share one button style (#307).
- [user] An idle project card now shows its last run's outcome and finish time (its campaign name already showed), and tapping the card opens the project page with that run expanded at the top of the archived list (#308).
- [ops] A `COMPLETE` with no commit ahead of the base now parks `stalled/no-commit` before the gates run, without spending a gate cycle or a turn; the turn-budget park's `detail` now carries the specifics as `budget:<maxTurns>` (#313).
- [ops] The `/fileset` skill now infers markers by pure LLM read — it invokes no `vetinari` command at all, deciding whether a ticket already has a usable marker by reading it against the "Declaring a ticket's file-set" convention in `docs/issue-conventions.md` rather than shelling out to grade its own input (#323).
- [user] The aggregated prune-preview and graft-rejection pages now draw from the shared colour palette and carry the amber "needs you" left edge (never the prune coral); the live-tail and event-feed stream dot no longer pulses, leaving only the running dot and the live indicator in motion (#317).
- [ops] `vetinari clear` now resets only the live log and keeps parked records — a surviving record keeps its card parked (answer/redrive to resume, or `prune --purge` to drop). Automatic end-of-run archiving already skipped while anything was parked, so only the manual escape hatch changes (#319).
- [user] Redrive is now a whole-campaign control on the project page, not a per-issue move: it renders greyed-out with a one-line reason unless it is safe (the campaign is stopped — parked, failed or crashed — and no campaign process holds the host lease), and enabled it opens a confirmation dialog naming the campaign, the wave it re-enters, its members and the base before it runs (#325).
- [api] `POST /redrive` re-checks the safety rule server-side and refuses with `409` and the reason when a redrive is unsafe (#325).
- [ops] Every Telegram notice now renders one §10 skeleton — `<emoji> <project> · <STATE> · <context>`, one signal line, and the exact recovery command — in the settled vocabulary: the retired `WAVE-PARKED`/`QUARANTINE-PAUSED`/`CONFLICT-PARKED`/`AUTO-PRUNE`/`BATCH n/m` labels and `campaign --resume` as a recovery command are gone, replaced by `PARKED`/`FAILED`/`PRUNED`/`WAVE` and `vetinari redrive` (#320).
- [user] `--help` blurbs (and the generated `docs/reference.md`) drop the retired `campaign-plan`, `queue`, `wave-parked`, and `quarantine` wording (#320).
- [user] `vetinari init`'s next steps now print the credential keys of the selected agent provider from the provider table (both keys for the default `claude`), not a single hard-coded `CLAUDE_CODE_OAUTH_TOKEN`, and the config template comments name the `agent` option and say `redrive`/`prune` instead of `campaign --resume`/`carve` (#320).
- [user] The dashboard, Telegram status, and status line now use the design's state words at every level — a broken issue reads `failed` (not `failure`) and a finished wave reads `completed` (not `closed`), matching the vocabulary the rest of the UI already spoke (#321).
- [user] `campaign --help` (and `docs/reference.md`) describe a merge conflict *parking* an issue rather than the retired "quarantine" wording (#321).
- [api] The `wave-done` event carries only `{ index, merged }` now — the always-empty `held`, `clearedParked`, and `quarantined` fields are gone, since a wave-done fires only when every member merged (#321).
- [internal] Retired the `quarantined`/`waveParked` identifiers across the reducer, integrator, and `tidy` in favour of `conflictParked`, `campaign-parked`, and `parked(conflict)`; the `quarantineImpacts` seam is now `strandedByConflict` (#321).
- [user] The dashboard's graft control now reads as in-flight while its POST runs — the button relabels to `grafting…` and the form carries `aria-busy`, held disabled so it cannot re-submit, and restores on success, whole-batch rejection, or a network error (#327).
- [user] The live tail now names the gate check that is currently running: each check writes a `gate running <cmd>` row when it starts, not only a pass/fail row when it finishes, so a slow suite reads as a live agent instead of a wedged one (#332).

**Bug fixes:**
- [user] A campaign wave with a failed issue now holds the wave and stops the campaign as failed: the wave still drains its siblings and merges their greens, then a `campaign-failed` event and a failure notice are logged and the run exits non-zero — no later wave starts on top of the missing work (#285).
- [user] `prune` and `graft` (CLI and the dashboard prune/graft routes) now gate on whether the campaign is *settled* — every member merged — rather than on the presence of a `campaign-done` event (#286). A run that stopped incomplete (parked, failed, or crashed with no `campaign-done`) stays adjustable, and a run whose every member merged refuses adjustment even if its process died before logging `campaign-done`. A log with no campaign refuses with "nothing to prune/graft into".
- [user] `campaign --resume` now redrives from the wave that stopped the campaign instead of stepping over it: it re-enters the first wave that did not close, lands a green-but-unmerged member (an answered park or a resolved conflict) by integrating it rather than re-running it, re-runs an answered park whose record is gone, and re-parks a wave whose park is still unresolved (#287).
- [user] `answer <issue>` on a paused campaign's issue now continues the campaign by itself: once the answer goes green it triggers the redrive that integrates the green and runs the remaining waves — you no longer have to answer and then separately resume (#287).
- [user] A question parked inside a red-base wave keeps its own reason, so the issue sheet still draws its reply box; a merged member of a red-base wave stays completed, with `red-base` carried as the wave's reason (#288).
- [user] A crashed run — its process gone with no verdict — no longer reads as running forever on the dashboard: its in-flight issue reconciles to `parked{crash}`, so the wave, campaign and project card fold to `parked` and redrive is the move (#290).
- [user] Parked and failed issues now have a prune control, the per-issue Redrive move renders in the sheet (the fix-forward notice no longer points at a resume control that never appeared), and a settled campaign no longer shows a "final wave" graft message (#307).
- [user] The dashboard live tail now follows the wave in flight: it lists exactly the running (slot-holding) members of the wave the campaign is draining and re-subscribes to the new wave on advance, so a racy or partial log no longer strands a ghost agent from an already-advanced or not-yet-started wave in the pane (#309).
- [user] `campaign <label>` no longer schedules an `Epic` carrying the label — an epic is a container that owns no work and is never scheduled; each excluded epic is logged one line (`#282 — epic, not work`) so the operator sees why the count is smaller than the label's (#322).
- [user] `campaign` and `redrive` now exit with their outcome — 0 only after the campaign is done, 2 when it parked, 1 when it failed — instead of always exiting 0; the same codes apply when a green `answer` implicitly redrives (#313).
- [user] `run` now exits 1 (not 2) when it fails, distinct from 2 for parked and 0 for green; a standalone run that throws leaves a `failed` verdict on the event log instead of nothing (#313).
- [ops] `prune --dry-run` and `graft --dry-run` no longer print their machine `prune-closure`/`graft-closure` JSON line to stdout unless `--json` is passed; the dashboard's preview shells pass it (#313).
- [ops] A parked question is now announced to the destination its `question` routing key resolves to — the place the gateway watches for the reply — instead of always the project's default chat (#315).
- [user] A merge conflict now holds its wave: the campaign parks even when the conflict strands no dependents, and a redrive lands it once you resolve the conflict on the branch (or hand-merge it onto the base) (#314).
- [user] A redrive re-gates a red merged base even when nothing new merges, so a fix-forward is verified before the campaign advances past the wave that parked (#314).
- [user] A failed member now outranks a red merged base at resolve time, so a wave with both stops as failed rather than parked (#314).
- [api] The event schema is tightened: `campaign-parked` carries a `reason` (`red-base`/`question`/`stalled`/`conflict`) written by the code that stopped the wave, `wave-done` carries `{ index, merged }` only, and `redrive` carries `fromWave`, `landed`, and `skipped` (#314).
- [user] Label expansion (`campaign <label>`, `campaign --dry-run`) now drops open issues carrying `pending-verify` — merged work awaiting close is no longer scheduled onto a fresh branch only to park `stalled/no-commit`; each exclusion is logged like the epic exclusion and shows in the dry-run provenance. An explicitly named id is still kept (#324).
- [user] `answer` now *delivers* the answer into the parked record and lets whoever owns the re-admit run it, instead of running the loop itself and then redriving: a live campaign re-admits the member with the answer as its prompt (no second process runs it beside the campaign, no respawn of an already-green issue), and with no live campaign the redrive re-runs the answered park carrying the answer (#316).
- [user] `answer` on an issue that is not parked now reports one line and exits 0 (idempotent) instead of throwing `ENOENT` (#316).
- [user] `redrive` (and the redrive an `answer` triggers) now refuses with one line while a campaign process for the project is live — the live campaign owns the re-admit (#316).
- [user] the `answer`→redrive path now archives the run once the last wave finishes and the queue is idle (#316).
- [user] A failed issue's detail sheet now offers Prune and Redrive — the move rule keyed on `failed` while the API ships the status word `failure`, so a failed issue's sheet had no moves (#317).
- [user] The issue sheet and a parked card now spell the park reason as a word (e.g. `red base`, not `red-base`) beside the state, the same word the status line uses (#317).
- [user] An idle project card whose completed campaign is still in the live log now shows that run's outcome and finish time and links to it, matching the archived-log path (#317).
- [user] A `pending-verify` blocker outside a campaign's selection no longer strands its dependents as unreachable — merged-but-unclosed work counts as satisfied (like a closed blocker), so a follow-up campaign no longer waits on the previous one's issues being closed by hand. The drop is named in the plan's provenance rather than the dependent vanishing silently (#326).
- [internal] Composite keys in `dashboard-render-landing.ts` (`feedKey`) and `gateway.ts` (`messageKey`, `announceKey`) now join their fields with the `"\0"` escape instead of a literal NUL byte, so `grep`, `rg` and `git diff`/`blame` no longer treat either module as binary; a repo-wide test guards against a raw NUL byte returning to any file under `src/` (#311).
- [ops] A standalone `run` and a gateway-spawned `answer` now take a host slot for the life of their container, so the container ceiling and the crash-liveness probe count them — not only campaign children (#318).
- [user] `answer` now runs the same credential preflight as `run`, failing fast with one line when the selected provider has no credentials instead of dying inside the container (#318).
- [user] `run`/`answer` refuse with one line, naming the path, when `agent/<id>` is already checked out in another worktree — rather than surfacing a raw git error (#318).
- [user] A fresh `agent/<id>` branch now forks from the configured `baseBranch` regardless of what is checked out, instead of following a stray `HEAD`; a reused branch still keeps its commits (#318).
- [user] An unmerged green now reads `running` with a pending merge on the dashboard, not `completed`; "merged today" counts by the merge, not the green (#319).
- [ops] A merge is terminal: a stale second process's `parked`/`failed`/`spawn` for an already-merged issue is ignored (recorded as an anomaly), so a merged card no longer flips back to parked/failed — the #313 "merged then stale `parked{stalled}`" regression (#319).
- [ops] A merge-conflict quarantine now writes a durable parked record, and parked records survive an archive and the wave boundary, so a conflict-held card stays off idle and answerable until it is resolved/redriven or `prune --purge`d (#319).
- [ops] A re-admitted parked member (its answer delivered, child re-spawned) reads `running` again on the dashboard, instead of lingering as parked until its next verdict (#319).
- [user] The dashboard no longer offers Redrive while a campaign process is still running, so a redrive can no longer spawn a second campaign over a draining wave (#325).
- [user] Closing an archived run on the project page now clears `run=` from the URL, so a reload renders the list collapsed instead of re-expanding the run you dismissed; opening a run still deep-links it (#333).
- [user] `run <issue>` now refuses with one line naming the project and exits non-zero when a campaign for that project is already live, instead of archiving the campaign's event log and starting a second process on the same issue; the refusal happens before anything is archived or any container starts, and a campaign's own child runs are unaffected (#335).

**Documentation:**
- [internal] `CONTEXT.md` is now a domain-only glossary in the settled vocabulary: an entry for every object, state, park reason and move in the user guide's model; retired words (`carve`, `queue`, `quarantined`, `wave-parked`, `interrupted`, `campaign-plan`, `dispatch`/`attend`, `hostWeight`, `QUEUE_SLOTS`) demoted to _Avoid_ lines; dashboard widgets, colour rules and testing terms removed (#300).
- [user] The README is now the pitch and first hour only (≤ 1,500 words, no modes table), and the exhaustive lists move to the new `docs/reference.md` — every CLI mode (generated from `--help`), config field, on-disk file, env var, event kind, and Telegram routing rule (#301).
- [internal] `docs/reference.md`'s CLI-modes table is generated from `MODES` in `src/help.ts` via `npm run gen-reference`, and the README/help drift test now pins that section to `MODES` instead of the README (#301).
- [internal] Process docs rewritten in the settled campaign vocabulary — `campaigns.md` against the user guide's "A campaign, start to finish" and design §4–§7 (parked + reason, `prune`, `graft`, `redrive`; pointing at `docs/reference.md` for flags), plus retired words fixed in `issue-conventions.md` and `CLAUDE.md` (`campaign-plan`→the planner, `carve`→`prune`, quarantine/wave-park→parked) (#305).
- [internal] Each ADR now carries a one-line `Status:` pointer to the `docs/design.md` section that holds its decision (`recorded in` where the design states it unchanged, `superseded by` where the design consolidated it), and a new `docs/adr/README.md` frames the ADRs as frozen history with the design as current truth — a new ADR only for a genuinely new decision, changed alongside the design in the same commit (#303).
- [internal] Dated design specs moved from `docs/specs/` to `docs/archive/specs/` (build-time artifacts, not linked from current docs), with a new `docs/archive/README.md` (#304).
- [internal] `docs/dashboard-color-rules.md` folded into `docs/design.md` appendix A — the palette, the edge rule and the roll-up precedence; the standalone spec is removed (#304).
- [internal] `.out-of-scope/*.md` removed; the quarantine-verb and `host log` ordering decisions already live as bullets in design §14 (non-goals) (#304).
- [ops] Consolidated `docs/gateway.md`, `docs/upgrading.md`, and `docs/statusline.md` into one `docs/operations.md` — the "how do I run it on a host" reference: the gateway as a service, per-project `host.env` and bots, `MAX_CONCURRENT_CONTAINERS` and `containerShare`, the status line, upgrading, and the `tidy` / `registry remove` / `host log` reconciliation tools (#302).
- [internal] The `/fileset` skill documents `campaign --dry-run --on-underspecified=drop <ids>` as the marker confidence check, and the triage skill records rejected requests as non-goals in `docs/design.md` §14 rather than the removed `.out-of-scope/` (#320).

### Collected changes — August 29, 2026

**Breaking changes:**
- [ops] Retired the `make demo-create` / `make demo-clean` targets and `scripts/seed-demo-dashboard.mts`; seeding the demo dashboard is now `vetinari demo create` / `demo remove` (#225).
- [user] Removed the `campaign-plan` command — invoking it now errors as unknown. Its plan-only behaviour moves onto `campaign --dry-run`, which prints the same wave plan, provenance, and suggested `--name` and runs nothing (#219).
- [api] Retired the dead `campaign-halt` event from the orchestrator event-log schema; campaign failure is now derived from an issue reaching `failure` (#268).

**New features:**
- [user] The non-resumable agent providers `copilot`, `cursor`, and `opencode` can now drive the TDD loop: each is accepted by `--agent`/`cfg.agent.provider`, and the loop re-enters every red turn as a fresh run (re-reading the issue, its prior work already committed on the branch, the prompt carrying the gate report plus the most-recent turn summary) instead of resuming a session. `maxTurns`, host budget, and the green/empty-green/`BLOCKED`/budget-park outcomes are honored identically to a resumable run; `maxTurns 1` is a one-shot (#212).
- [user] The landing's Event Log gains a project dropdown beside the free-text filter — "all repos" by default, one option per project present in the feed (labelled by its `owner/name`, matching the top-bar switcher). Selecting a project scopes the feed in place (it does not navigate) and composes with the text filter as AND; the Download JSON export honours it too. Client-only and ephemeral: it resets on reload and adds no URL param (#220).
- [user] `vetinari demo create` / `demo remove` seed and tear down the demo dashboard fixture — one registered project per run-state (running, parked, failure, completed, idle) whose issues between them render every dashboard chip state, so you can click through the status UI (#225). Seeds under `$VETINARI_DEMO_DIR` (default `~/.cache/vetinari-demo`); `create` is idempotent (clear-then-reseed), and `remove` deletes only the demo root and the registry pointers under it, never a real project.
- [user] `campaign` now selects issues, plans them into dependency-ordered file-disjoint waves, and runs them in one command. A numeric positional is an issue id; a non-numeric positional is a **label** expanded to the open issues carrying it via the new `listByLabel` config seam (`githubIssuesByLabel(repo)` ships as the GitHub implementation) — so `campaign ready-for-agent` runs every open labelled issue, and tokens mix (`campaign 436 ready-for-agent`). A label token with no `listByLabel` configured fails fast, naming the missing seam (#219).
- [user] `campaign --override <waves…>` runs each positional as one hand-crafted wave with the planner skipped — the previous `campaign` semantics — and `--on-underspecified=drop|fail` moves onto `campaign`, applying whenever planning runs (default and `--dry-run`) (#219).
- [user] Parked questions for non-resumable agents (copilot/cursor/opencode) are now answered via a GitHub issue comment: `vetinari answer` posts the reply to the task's issue and re-enters a fresh run that re-reads it, since these providers carry no session to resume. If the comment cannot be posted (unconfigured or failing `postComment`), `answer` errors and never starts the run, so an answer is never silently lost. Resumable agents (claude/pi/codex) still resume their session unchanged (#226, #212).

**Improvements:**
- [user] `vetinari gateway start|stop|restart` now print what they did and the gateway's resulting state — including the "already running" / "wasn't running" no-op cases and an honest "came up not active" line — instead of a blank line, each with a `journalctl` logs hint (#218).
- [internal] A coverage guard reads the seeded demo back through the dashboard model and goes red — plus a compile-time exhaustiveness check on `DisplayStatus`/`RunState` — whenever a new dashboard state is not represented in the demo (#225).
- [user] Host-log settings panel: the filter input and Download JSON button now share one control row — the filter flexes to fill the line instead of stacking above the button (#233).
- [user] The dashboard's graft input now renders its `graft issue ids` placeholder in the dim token, so it reads as an example rather than typed-in ids; real typed ids keep the full text colour (#236).
- [user] Archived runs now render through the shared log-view control: each run is a collapsed `.lv-row` (dim when-time, status dot, run name, and `state · N issues`) that expands to reveal that run's wave cards, matching the live tail, feed, and host log instead of the bespoke archive chrome (#248).
- [user] The dashboard's archived-runs list now wears the shared log-view chrome — the same header control bar as the live tail / event feed / host log, with a substring filter box that hides non-matching runs — and drops the "show older" cap so every run renders in one scrollable pane (#256).
- [user] A quarantine that strands later-wave dependents now logs an explicit `wave-parked` event, so a paused campaign is never indistinguishable from a crash in the log (#268).
- [user] The dashboard now models issue state as one tested state machine (ADR 0019): every level — issue, wave, campaign, and repo card — reads one held word, `parked`, with the specific situation (a question, a merge conflict, a red base, or a stall) shown in the detail and its recovery affordance, rather than the separate `quarantined` / `wave-parked` / `interrupted` words (#267).
- [user] A pruned or grafted issue now renders as a membership badge alongside its own lifecycle dot/word, instead of replacing the lifecycle status (#267).

**Bug fixes:**
- [user] A per-issue park no longer lets a campaign wave read "done" and roll on with an open question. The wave now drains (its in-flight siblings finish and their greens still merge), then escalates to a wave-park: the parked issue keeps its record — so it stays visible on the dashboard, answerable on Telegram, and resumable — and no succeeding wave starts until a human answers/resolves or prunes it and runs `campaign --resume` (#231).
- [user] The landing dashboard's idle/archived card now surfaces a parked record that outlived its run's log (a killed process or out-of-band archive): the card reads `parked` with a non-zero parked tally and rolls up to the parked counter and cross-repo queue, instead of folding to a clean idle/complete while a question still waits (#232).
- [user] Dashboard wave-card status dots now render as consistent circles — a shared base rule pins every status dot (`.dot`/`.repo-dot`/`.tail-dot`/`.lv-dot`) to `flex: none` so a row's blue dot no longer collapses into a pill or bar under the wave-member title's fill pressure (#234).
- [user] Event-feed, live-tail, and host-log row times now render in the host's local timezone, matching the archived-run header — previously they showed UTC, disagreeing with the rest of the dashboard (#239).
- [user] Live-tail agent-log lines now render at a comfortable ~12.5px (.78rem), matching the sibling host-log pane, instead of the sub-readable 10.5px (#235).
- [ops] File-set markers whose backticks are backslash-escaped (`\`src/foo.ts\``, as some authoring tools emit) now resolve to the real path instead of halting `campaign-plan` with "no confident file-set" — the stray escape is normalized away before the cite is read, for slash paths and bare names alike (#249).
- [internal] The `/api/events` SSE test harness now parses each `\n\n`-terminated frame individually instead of joining `data:` lines across a whole (possibly multi-frame) read, so two coalesced frames no longer `JSON.parse` as `{…}{…}` and spuriously red the merged-base gate (#272).
- [user] A repo card is never `idle` while any of its issues is parked or failed, and a wave with a failed member reads `failed`, never `running` (#258, #262, #267).
- [user] The landing's parked counter now equals the cross-repo parked queue it expands into — a merge-conflict hold no longer over-counts the number against the list (#259, #267).
- [user] `failed` now outranks `parked` on roll-up (a broken issue is a louder signal than a held one), reversing the earlier order (#267).

### Collected changes — August 28, 2026

**Breaking changes:**
- [user] The standalone `queue` CLI command is gone; `vetinari queue …` now falls through to the usage/help path like any unknown mode (#186). Run several tasks in parallel with `campaign` instead — it registers with the gateway the same way and adds merge + gate. The `queue()` engine that `campaign` runs per wave is unchanged.
- [user] The running-campaign mutation verb is renamed **carve → prune** so it pairs with **graft** as a single-domain antonym (prune cuts a branch off, graft attaches one) (#177). `vetinari prune <issue>` (and the from-scratch `prune <issue> <batch…>`) replace `carve …`, the campaign flag `--auto-carve` becomes `--auto-prune`, the gateway `prune <issue>` reply replaces `carve <issue>`, the dashboard route `/carve` becomes `/prune`, and the render-derived issue status `carved` becomes `pruned`. `--purge` is unchanged.
- [user] Archived run logs written before this rename (which recorded a `carve` event kind) render that event as inert/unknown in the dashboard — it no longer prunes on replay — but they still load without error. No migration; live/new runs use `prune` throughout.
- [ops] Retired the `make gateway-restart` target — use `vetinari gateway restart` instead (#211).

**New features:**
- [user] The all-repos landing/host view now has a **settings gear** that opens a live host-log pane — the fleet-level `host.jsonl` (gateway/registry/Telegram/SSE diagnostics across every project) rendered newest-first, bounded, and JSON-highlighted, with a case-insensitive substring filter. It reads with no daemon (`GET /api/host-log`) and updates live over the existing `/api/events` SSE via a named `host` frame; a missing host log reads a clean "no host log yet". The gear shows a red attention badge when the window holds a notable event (a `fail`/`error` kind, or a row carrying `error`/`ok: false`); opening the pane clears the badge until a newer notable event arrives (#180).
- [user] The dashboard now offers a **Resume** action on a wave-parked campaign — a red merged base paused it, so once you fix forward the control shells `campaign --resume` in that project's root and returns you to its board, instead of dropping to the CLI (#171).
- [user] A quarantined issue now shows an informational "resolve the conflict, then resume" affordance on the dashboard, pointing at the Resume action / `campaign --resume`; it adds no new action or CLI verb (#171).
- [user] The status dashboard gains a `/graft` route mirroring `/carve` — a Graft control extends a running campaign with new issues by id, previewing where they would land (and any whole-batch rejection naming the offenders) behind a confirm gate before shelling the selected project's own `graft` CLI (#168).
- [api] `graft <ids…> --dry-run` now emits a machine-readable `graft-closure {json}` line alongside its prose (mirroring `carve-closure`), and `GET /graft?preview` returns that structured closure as JSON, so the dashboard parses the placement rather than scraping the prose (#168).
- [user] **Festive Wave Names** — a toggle in the dashboard gear (#193) that names each wave after a Discworld character (`Wave 2 · Granny Weatherwax`) instead of a bare `Wave N`. Default off; the setting rides a `festiveWaveNames` cookie (with an optional `festiveWaveNames` config default) so the server-rendered labels flip on reload. Names cool off across campaigns — a host cursor reserves a disjoint block per campaign, so concurrent campaigns never share a name and a name doesn't recur until the roster wraps.
- [user] The live tail is now a shared **log-view component**: agent activity reads humanized by default (`time · actor · what happened`, a state-coloured dot) with a **Humanized ⇄ Raw** toggle that flips the body to highlighted NDJSON (remembered per view) and a **Download JSON** control that always emits raw NDJSON — filter, agent dropdown, follow/pause, newest-on-top and clear all unchanged (#203).
- [user] `fileset-check <ids…>` reports, per ticket, whether `campaign-plan`'s resolver finds a confident file-set and which basenames it resolves — the same `fetchTask`→`ticketProse`→`fileSet` path the planner uses, so the check and the planner agree by construction (#209).
- [user] `vetinari gateway status|start|stop|restart` wrap `systemctl --user … vetinari-gateway`, making host gateway service control discoverable in `vetinari help`. `status` shows whether the service runs; `restart` reports `is-active` afterward; each propagates systemctl's exit code, and a missing/uninstalled service (or absent systemctl) points you at `gateway install` (#211).
- [user] Selectable agent provider: `run` and `campaign` take `--agent claude|pi|codex` (with optional `--model`/`--effort`), and a project can set a default via `cfg.agent.provider`. Claude stays the default, so existing setups are unchanged; a campaign's chosen provider is threaded to every child wave (#213).

**Improvements:**
- [user] Campaign Telegram notices now follow one terse, labeled skeleton (`<emoji> <project> · <LABEL> · <context>`), leading with what happened and what to do and shedding low-value rationale (#194).
- [ops] Pause notices — wave-park and quarantine-pause — now name the exact recovery command (`campaign --resume`, plus `carve <issue>` / `campaign --auto-carve`) on both the Telegram notice and the console line, so the guidance is self-contained (#194, #170).
- [user] The one-line wave narration (event feed / last-event) now lists every issue in a wave by title — `Wave N — first, second, third` — instead of naming the wave by its lead issue alone (`Wave N — first +M`); the status-page wave card keeps its lead-title-plus-count label (#179).
- [user] The dashboard live-tail pane now renders newest-on-top — the latest agent-log line sits at the top and older lines extend downward, matching the event feed and host-log panes; "follow" pins to the top and the backlog bar reads "↑ N new lines" (#195).
- [user] The dashboard **Event log** feed now reads as a sibling of the Live tail pane: it adopts the tail's shared pane chrome (container, header, control strip) and gains a full control strip — a case-insensitive filter over each row's kind label and narrated text, follow/pause with a "↑ N new events" backlog bar, save-visible (exports the visible rows as narrated text lines), and clear (client-side only; deletes no events or logs). The narrated status-dot + kind + prose rows and the newest-first order are unchanged (#196).
- [user] The dashboard's graft affordance is now a quiet inline input on the campaign summary line (mockup 1a): greyed at rest, it activates once you type issue ids and, on submit, grafts directly — the new wave card appears on the next live refresh (marked with a static teal edge) instead of a preview/confirm form. A whole-batch rejection (any unknown/closed/already-in-campaign id) grafts nothing and surfaces per-id verdicts inline while keeping your typed ids; a finished campaign disables the input with amber guidance to start a new campaign (#202, #168).
- [user] Moved the dashboard settings gear into the top-right live-bar, immediately right of the pause button (live dot → "updated Ns ago" → pause → gear); its settings pane (host-log options + Festive Wave Names) now opens as a popover anchored under the gear (#201).
- [user] The host-log pane (the settings-gear diagnostics log) now renders through the shared log-view: **humanized by default** — `time · actor · what happened` with a state-coloured dot, host events narrated (`routed question → telegram`, `announced #204`, `gateway up`, `Telegram send failed`, `stale registration`), failures/`ok:false` painted red and unknown kinds falling back to raw — with a **Humanized ⇄ Raw** toggle (remembered per view) and a **Download JSON** control that always emits the currently-filtered raw NDJSON. The filter, gear entry point, attention badge, and live host-frame append are unchanged (#203).
- [user] The cross-repo event-log feed now renders through the shared log-view: **humanized by default** — the newest-first `dot·time·kind·prose` narrated rows are unchanged — with a **Humanized ⇄ Raw** toggle (remembered per view) that flips the body to the highlighted NDJSON of each row's underlying event, and the old bare **Save** becomes **Download JSON**, emitting the currently-filtered rows' raw NDJSON (`event-log.jsonl`). The filter, follow/pause, backlog and clear are unchanged (#203).
- [user] The archived-run raw log now renders through the shared log-view: humanized by default (time · actor · what happened, with a state dot), a Raw toggle back to highlighted NDJSON, and Download JSON — a static source with no follow/pause and a dim, still live dot. Line filtering and the "show more" cap are unchanged (#207, #203).
- [user] The dashboard's global page-level pause button is gone: live SSE updates always soft-refresh the wave grid (still suppressed only while composing a reply), the freshness readout always ages, and running dots always pulse — per-pane follow/pause on the live-tail and log surfaces is unchanged (#210).
- [ops] The reference Dockerfiles install the pi and Codex CLIs alongside Claude Code, and a run preflights the selected provider's credentials in `.vetinari.local/.env` (`claude` → `CLAUDE_CODE_OAUTH_TOKEN`/`ANTHROPIC_API_KEY`, `pi` → `ANTHROPIC_API_KEY`, `codex` → `OPENAI_API_KEY`), failing fast with a helpful message rather than dying inside the container. An unknown/non-resumable provider or an out-of-vocabulary effort also fails fast (#213).
- [user] The dashboard settings gear now rides the top-right live-bar on every page — the all-repos landing as well as a campaign page — opening the same settings pane (host-log options + the Festive Wave Names toggle) from either, so settings are always one click away (#215).
- [user] The dashboard's log surfaces — the live tail, the host log, the cross-repo event
  feed, and archived-run logs — now render in one shared, humanized-by-default log-view
  component (#203, #216): three-tier rows where the time is dimmest, the actor leads the
  message, and the message is brightest, with a dim verb (`ran`, `edited`, `committed`,
  `gate passed`…), `code`-styled ids/paths/shas, and the key term emphasised. The chrome
  header carries `⤓` (download JSON) and `▮▮` (pause) icon buttons in place of the old text
  Save/Clear buttons; the per-surface Clear control is gone (Download JSON preserves the raw
  NDJSON, and the Raw toggle still shows the highlighted lines).
- [user] The unified log view (live tail, event feed, host log, archived runs) now collapses a multiline entry to its first line with a bare `⌄` chevron; clicking it unfolds the rest in place — mono and copy-pasteable — beneath the first line, keeping the stream one row per event. Single-line entries are unchanged, and Download still emits the full raw NDJSON regardless of collapse state (#217).
- [user] Dashboard log views (event feed, host log, live tail) are now humanized-only — the Humanized/Raw toggle is gone and every line renders as a readable sentence, including host kinds like `status-archive-skipped` that used to show raw JSON. Unknown event kinds get a generic-but-readable summary instead of a raw dump, and Download JSON still emits the raw NDJSON (#221).
- [user] Log rows follow a least→most emphasis ramp — muted time, a subdued mono actor, and the message as the brightest element — so the eye lands on what happened (#221).
- [user] The archived-run detail is now a single expandable line whose expanded body is the wave-card grid only — the `campaign | raw log` toggle, the raw/humanized log pane, its line filter and `#L` deep-links, and the Download JSON control are gone; event-level context is reached by clicking a wave-member chip (#222). The on-disk log file is unchanged for anyone who needs the bytes.

**Bug fixes:**
- [user] The Claude Code status line now counts grafted and other overlay-status issues in its per-status tally — grafted and interrupted issues count as unstarted (⚪), quarantined as parked (⏸), and carved issues are excluded — so the counts sum to the campaign's live issues instead of the wave total growing on a graft while the item count stays put (#199).
- [user] A grafted wave now renders its issue titles on the dashboard — the graft event stamps each grafted id's title, so the wave-card header shows `Wave N — <title> …` and each row shows `#num <title>` instead of a bare `Wave N` / bare `#num` (#197).
- [user] The dashboard's "updated Ns ago" freshness readout now resets when the live-tail or host-log pane visibly appends a line, so it no longer reads as stale while a live surface is actively scrolling; a collapsed or follow-paused pane and a paused page still leave it untouched (#198).
- [user] The all-repos landing "queued" counter (and each repo card's queued pill) now counts grafted issues waiting in later waves, instead of reading 0 while the single-repo view showed them (#200).
- [user] A finished campaign that lingers in the live log now fades to `idle` on the all-repos landing instead of showing `completed` forever, while its idle card still carries the finished run's name and summary ("Last run: …") (#208).
- [user] The `/fileset` sweep now decides "already marked" with `fileset-check` rather than a looser anchored-line test, so a ticket whose marker line is present but whose cites don't resolve (e.g. backslash-escaped backticks) is selected and offered a correction instead of being skipped and then halting `campaign-plan` (#209).
- [user] `campaign-plan` no longer lets a body marker whose cites can't be parsed shadow a resolvable marker in a comment — such a ticket now falls back to the comment's cites and resolves instead of halting (#209).

**Documentation:**
- [internal] ADR 0005 (retitled "Prune is an event that trims the running campaign"), ADR 0014, CONTEXT.md, the README Modes table + prose, and the surrounding ADRs/docs are rewritten to the prune vocabulary; CONTEXT.md's earlier `_Avoid_: prune` guidance is reversed (#177).

### Collected changes — August 27, 2026

**Breaking changes:**
- [api] Removed the process-global event-log target and the free `log()`: `src/log.ts` no longer exports `setLogFile`, `defaultLogFile`, `logFilePath`, or the module-global `log()`, and `index.ts` drops the `log`/`setLogFile` re-exports (exporting the `Logger` type and its `loggerForRun`/`hostLogger`/`hostLogTarget`/`memoryLogger` factories instead). Every event now emits through an injected `Logger` constructed with an explicit target — there is no default path and no way to emit without one, so the shared-global footgun class is structurally gone. The gateway daemon, the last global caller, now threads `hostLogger()` (#162).

**New features:**
- [user] `campaign --auto-carve` prunes a merge-conflict quarantine's stranded dependents and runs on; without it, a quarantine that orphans dependents in later waves pauses the campaign at the wave boundary for a human (ADR 0013) (#146).
- [ops] A quarantine-pause and an auto-carve each announce over Telegram — the pause on the alert channel (quarantined issue → orphaned dependents, and the two recovery moves), the carve on the progress channel (what it pruned) (#146).
- [user] `campaign --resume` continues a paused campaign on the current base (#144) — after a human fixes a wave-park forward or carves a suspect, it reconstructs the plan from the event log (no external state file) and runs the unrun waves, redoing no already-merged issue; a resume with nothing left to run reports so and exits clean.
- [user] The dashboard now renders the two non-atomic wave-integration states (#148): a merge-conflict `quarantined` issue reads as an attention-class chip whose detail is "resolve the conflict", and a red merged base shows its wave as `wave-parked` — a run-level held state distinct from an issue `parked`. Both use the existing attention (amber) status colour and render identically on live and archived runs.
- [ops] `vetinari tidy [--apply] [--all]` reconciles the drift a by-hand fix-forward or merge leaks (ADR 0013): folds orphaned `changelog.d/` fragments whose issue is merged, GCs `agent/<id>` branches and worktrees that are provably reachable from the base, and clears parked records for issues now merged. It never touches an unmerged, quarantined, parked, or wave-parked branch. Dry-run by default; `--apply` acts and `--all` sweeps every registered project (#147).
- [api] Added an injected `Logger` value alongside the global `log()`: `loggerForRun(cfg)` (event log at `cfg.logFile`, with console echo), `hostLogger()` (host-bound temp path via `hostLogTarget()`), and a silent `memoryLogger()` exposing captured `.events`; `ResolvedConfig` now carries `log`, bound to `loggerForRun` in `loadConfig` (#159).
- [user] `vetinari registry remove <name>` removes one project's pointer from the host registry so the dashboard stops listing it — the explicit counterpart to the auto-register every run performs (not container slots). A name that is not registered is a clean no-op (#163).
- [user] `tidy --all` now drops provably-dead duplicate registry pointers — when two pointers resolve to one `projectRoot`, the non-canonical one is removed and the canonical `<projectRoot>/.vetinari.local` one kept, so the dashboard stops rendering the same repo twice; ambiguous groups (no canonical base, or more than one) are left for the human, and it is dry-run by default (`--apply` acts) (#164).
- [user] `vetinari graft <ids…>` (#166) — the additive mirror of `carve` (ADR 0014): add issues to a running (or paused/wave-parked/resumable) campaign. Appends a graft event the wave-loop re-derives from, so the in-flight wave finishes untouched and the added issues re-layer into future waves (after their in-campaign blockers, basename-disjoint), leaving already-planned waves stable. Validates all-or-nothing — an unknown/closed id, or one already in the campaign, rejects the whole graft naming the offenders — and `--dry-run` prints the placement without appending. Emits a routable `progress:graft` message.
- [user] A grafted issue renders as the transient `grafted` status in the dashboard/status output (shown while it waits in a later wave, becoming `running` on pickup) and the activity feed narrates a graft (#166).
- [ops] `vetinari host log` reads the persistent host log (`<gatewayConfigDir>/logs/host.jsonl`) at the terminal — the host/gateway diagnostics that were write-only until now (#169). Prints the most recent events newest-first, one human-readable line each; `-n <count>` bounds the window (default 50), `--json` passes the raw JSONL through untouched for `jq`/`grep`, and `--tail` (or `-f`) follows live. Reads the file directly off disk, so no daemon need be running; a missing `host.jsonl` prints "no host log yet" and exits clean.
- [ops] `/fileset` skill — a pre-campaign pass that fills in missing file-set markers: it sweeps open `ready-for-agent` issues (or the ids you name), infers each ticket's `Touches:`/`Creates:` marker from the ticket and the tree, and writes it back after you confirm (#173).
- [internal] Each running agent now produces a live-appended `activity-<taskId>.jsonl` under the run's logs dir — a structured, per-tool-use record projected from the run stream and merged with the loop's own `turn`/`gate`/`gate-result`/`commit` events — as the data source the live-tail pane will tail. The shared `OrchestratorEvent` union gains `tool`, `sandbox-exec`, and `commit` members, and `gate`/`gate-result` now carry `taskId`. No user-facing surface yet (#124 renders it) (#182).
- [user] The repo/campaign page now has a collapsible **Live tail · agent logs** pane between the wave cards and the archived runs, shown only when the repo has a running agent. It merges every running agent's raw activity JSONL into one issue-keyed, following stream over the existing `/api/events` SSE (no whole-page refetch), with an all-agents/per-issue dropdown, a case-insensitive line filter, play/pause with a "↓ N new lines" backlog bar, save-visible-to-`.jsonl`, and clear-this-repo (#124).
- [api] Add the `githubFetchTask("owner/repo")` config resolver — a `fetchTask` over `gh issue view` that fixes the correct `--json` field set (including `state`/`closedAt`) in one place so a config can't silently re-drop it (#175).

**Improvements:**
- [ops] Campaign wave integration now wave-parks instead of halting when the merged base gates red (every issue green alone, the combined base red together): the wave's greens stay merged on the base — no more `reset --hard` un-merging the wave — an attention notification is sent, and the campaign pauses for a human to fix forward or carve a suspect. The machine names no culprit, because none is knowable. A red base folds no changelog fragments and applies no `pending-verify` labels for that wave — those wait until it is resolved green (#143).
- [api] `integrateGreens` returns `parked` (replacing `halt`) on a red merged base, and a new `wave-parked` event records the greens left merged and the tail of the gate report (#143).
- [ops] The host gateway/status daemon now logs to a persistent `<gateway config dir>/logs/host.jsonl`, created on first write and appended across restarts, instead of a per-pid temp file lost on restart (#157).
- [api] The host/registry-layer event emitters now take an explicit `Logger` (defaulting to `hostLogger()`) instead of the process-global `log()`: `autoRegister`/`readProject`/`readProjects` (registry), `tgSend` (telegram), and the status readers `buildAllStatus`/`buildFeed`/`buildLanding`/`listArchivedRuns`. A caller — or a test — can now hand a `memoryLogger()` and capture the `status-*-skipped`, `registry-*`, and `telegram-send-failed` diagnostics instead of them landing on the shared global. The CLI hands `hostLogger()` to registration and logs run-family events (`archived`, `carve`) via `cfg.log` (#161).
- [ops] The TDD prompt now directs each agent to read the whole ticket — full body and every comment — and names the body and comments as authoritative for acceptance criteria and design intent, so an agent no longer implements from the title alone (#158).
- [internal] The run-family event emitters (`park`, the gate, merge, the TDD loop, `campaign`/`queue`, sandbox) now emit through the injected `cfg.log` rather than the process-global `log()` — the write-side threading between the injected `Logger` landing (#159) and the global's removal (#162) (#160).
- [internal] Added a Docker-free test harness that drives the campaign wave-loop end-to-end: a fake run-spawner lets a test exercise a ≥2-wave campaign — including the per-wave `reduceCampaign` re-derive surviving a child that archives the parent log — with no containers, tokens, or real issues, pinning the #150 regression class in CI (#151).
- [ops] `campaign-plan` now resolves a ticket's file-set from an anchored `Touches:`/`Files:`/`Creates:` marker line in its **comments** when the title+body carry none — so a marker placed in the agent-brief comment (our convention) no longer has to be hand-copied into the body. A body/title marker still wins, and a filename in ordinary comment prose is still ignored (#173).
- [user] Campaign and queue event lines in the dashboard and cross-project feed now name their run and render the counts they carry: waves read `Campaign “X” — Wave 2 — cache eviction started` / `…merged #hashes`, a finished campaign reads `Campaign “X” complete (3 waves)`, a halt reads `Campaign “X” halted at Wave 2: <reason>`, and queue lines read `Queue started — 4 tasks` / `Queue drained — 3 merged, 1 parked` (#174).
- [ops] The `wave-start` and `wave-merged` Telegram operator notes now carry the campaign name, and a resumed campaign recovers its name from the log so its waves are no longer anonymous (#174).

**Bug fixes:**
- [ops] The event log no longer defaults to a real project path, so the test suite (or any un-redirected `log()`) can't pollute a project's live `.vetinari.local/logs/orchestrator.jsonl`. Tests that emit events — e.g. `park()` — without first calling `setLogFile` were appending to the real log of whatever cwd they ran in, so the dashboard's event feed showed phantom `parked` entries and foreign-project events that no run actually produced. `log.ts` now defaults to an isolated per-process temp file until an entrypoint (the CLI) sets the real target explicitly (#154).
- [user] The dashboard's archived-runs list no longer shows a finished run as `running` (#152). An interrupted archived log (a crash, a kill/OOM) ends with no terminal event, so its in-flight wave and issues are now reconciled to a terminal `interrupted` state on the archived read boundary; the live run keeps deriving `running` as before.
- [user] The dashboard's archived-run detail no longer overlaps on phone-width screens (#153): at ≤640px the campaign/raw toggle and the raw-log pane are dropped, so only the campaign (wave) view shows — a run deep-linked in raw mode falls back to it.
- [ops] `migrate` now refuses to write a host gateway systemd unit whose `ExecStart` was resolved from a test-runner process (a `*.test.*` entrypoint or node `--test` flags), and the migrate tests sandbox the systemd-unit and gateway-config paths — so running the test suite can no longer clobber the real `~/.config/systemd/user/vetinari-gateway.service` and crash-loop the host gateway (#165).
- [user] `graft <closed-id>` now rejects a closed issue whole (naming it) instead of silently placing it in a wave — the `gh`-backed task resolver now fetches issue `state`/`closedAt`, which the shipped config previously omitted (#175).

**Documentation:**
- [user] The README **Modes** table and `vetinari --help` now derive their mode list from one shared source (`src/help.ts`), and a doc test fails the gate if the README table and the CLI's modes diverge — so the table an agent reads in its worktree can no longer drift behind `--help`. Re-synced the table in the process: added the missing `changelog collect` row, split the combined `statusline install`/`statusline uninstall` entry, and folded `--auto-carve` into the `campaign` signature (#167).

### Multi-wave campaigns run every wave again — August 26, 2026

**Bug fixes:**
- [ops] A multi-wave `campaign` no longer stops after wave 0 and falsely reports complete. A child `run` spawned by a queue/campaign shares the project state dir, and its start-of-run leftover-archive (#141) was archiving the parent campaign's own in-flight log — so `reduceCampaign` re-derived an empty plan at the next wave boundary and the loop ended. Children are now marked (`VETINARI_CHILD`) and skip leftover-archiving; only a top-level run/queue/campaign archives a genuine leftover (#150).

### Changelog fragments hand authorship to the orchestrator — August 26, 2026

**Breaking changes:**
- [ops] The static `systemd/vetinari-gateway.service` file is removed — a committed unit could only carry the crash-looping `bash -lc 'exec vetinari gateway'` `ExecStart`, so `install -Dm644 systemd/vetinari-gateway.service …` no longer works. Use `vetinari gateway install` instead (#133).
- [user] `carve <issue>` now **preserves** the carved issue's parked record (branch/worktree/session) instead of clearing it, so the work stays resumable; pass `--purge` for the old drop-everything behaviour (#145).

**New features:**
- [user] Campaign agents write their changelog entry to `changelog.d/<task-id>.md`
  instead of editing the shared `CHANGELOG.md`, and a new `vetinari changelog collect`
  command folds a wave's fragments into `CHANGELOG.md` under today's milestone — grouped
  by section, one block per label, newest milestone first — then deletes the consumed
  fragments (#123). This decouples changelog authorship from the one file every co-wave
  ticket used to touch, so their branches no longer conflict on it and halt the campaign.
  `--title` names a fresh milestone (default "Collected changes").
- [ops] The campaign orchestrator collects each wave's changelog fragments into
  `CHANGELOG.md` in one commit at merge, on the green path only — after the wave's greens
  are merged and the merged base is verified (#123). A halted wave leaves its fragments in
  place for the retry.
- [user] The orchestrator now labels each merged issue `pending-verify` (dropping `ready-for-agent`) the moment a campaign wave's local merge and merged-base gate pass, via a config-provided `onIssueMerged` seam (`githubMarkPendingVerify("owner/repo")` ships for GitHub). Best-effort and a no-op when unconfigured — the core names no labels (#103).
- [user] Tickets can declare files they create with a `Creates:` marker line (peer of `Touches:`/`Files:`); its cites feed wave-disjointness but are exempt from the tree-presence check, so a new-file-only tracer-bullet ticket is now schedulable by `campaign-plan` (#114).
- [ops] `vetinari gateway install [--dry-run]` writes the host-level systemd unit to `~/.config/systemd/user/vetinari-gateway.service` with a fully absolute `node` + tsx-loader + CLI `ExecStart` resolved for this host — no `bash -lc`, `env`, `npx`, or `PATH` dependency. Re-run after a node/tsx upgrade, which re-pins the baked paths (#133).
- [ops] The dogfood config wires `onIssueMerged: githubMarkPendingVerify("jjforge/vetinari")`, so a campaign now auto-labels each merged issue `ready-for-agent` → `pending-verify` once the merged-base gate passes — the first hop of merge→pending-verify→close, previously a manual step (#103).
- [user] `carve --purge <issue>` is the rare true-drop that clears the carved issue's parked record and its resumable session (#145).

**Improvements:**
- [user] `vetinari init`'s next steps now name `.vetinari.local/.env` and the `CLAUDE_CODE_OAUTH_TOKEN` key, so a new project is told where the agent credential lives — the first real `run` no longer fails as the first mention of it (#138).
- [user] The cross-project event log now shows on phone-width screens (≤640px, e.g. iOS Safari) — it renders under the cards instead of being hidden (#125).
- [ops] Campaign wave integration is now non-atomic on a merge conflict: the conflicting green is quarantined (its branch, worktree, and agent session kept intact so it is resumable) while the greens already merged this wave stay on the base and the wave continues — no more `reset --hard` un-merging the whole wave and halting the campaign (#142).
- [internal] `integrateGreens` returns a `quarantined` set and aborts only the conflicting merge; a new `quarantined` event records the held issue and its branch (#142).

**Bug fixes:**
- [ops] Gateway now logs and stamps `destination: "default"` for an outbound record delivered to a project's default chat with no notify mapping, instead of the misleading `destination: undefined` (#106).
- [user] Dashboard raw-log pane now caps its render (500 rows) with a "show more" control and a "showing X of Y lines" footer, so a many-thousand-line orchestrator log keeps a bounded DOM instead of OOM-crashing a memory-constrained tab; deep links to a line past the cap still reach it (#127).
- [user] `statusline install` no longer writes a shadowed entry when a `statusLine` is set in the higher-precedence `.claude/settings.local.json`; it warns (naming that layer) and skips the inert write, and `uninstall` warns symmetrically (#136).
- [ops] The gateway systemd unit no longer crash-loops (`status=127`, `exec: vetinari: not found`) on hosts where a `.bashrc`-hooked node manager (nvm/fnm/mise/asdf) keeps node off systemd's clean `PATH`. Both `gateway install` and `migrate` now bake a PATH-independent absolute launch chain in place of the `bash -lc` `ExecStart` — a non-interactive login shell that never sources `~/.bashrc` (#133).
- [user] `tg-test` now resolves Telegram credentials from the project's `host.env` the same way the gateway does — never from the invoking shell's exported env — so a green `tg-test` guarantees the gateway can actually send. When the creds are missing, the error now names `<baseLocation>/host.env` instead of misdirecting to "the orchestrator's environment" (#117).
- [user] Starting `campaign` or `queue` for a project whose `host.env` resolves no Telegram connection now warns on stderr (naming the `host.env` to fix) and records a `telegram-unconfigured` event the dashboard narrates, so an un-notifiable project — whose parked questions would otherwise wait forever with no ping — is visible instead of silent; the run continues (#116).
- [ops] The activity feed shows exactly one `issue.merged` row per merged issue again — outbound messages were being persisted as spurious `green` events because a payload `event` key clobbered the log kind (#140).
- [internal] `log()` now stamps the event kind last, so a caller's `data.event` key can never override it (#140).
- [ops] Every completed campaign run — halted/failed as well as clean — now enters the archived-runs list, each as its own run with its terminal state; archiving is no longer gated on a clean outcome, only a still-parked run stays live to inspect (#141).
- [ops] Starting a new `campaign`/`queue`/`run` first archives any prior run left in the live log (from a crash or kill that bypassed the end-of-run archive), so it can never be concatenated ahead of the new run and buried by the summary fold (#141).

### The status line installs itself and wraps an existing one — August 25, 2026

**New features:**
- [user] `vetinari statusline install` / `statusline uninstall` (#134) — wire the status
  line into the project's committed `.claude/settings.json` without clobbering one
  already configured there. Install keeps an existing status line as line 1 and adds
  the 🏰 campaign line under it (base64-encoding the wrapped command into a
  `--base-b64` suffix that `vetinari statusline` runs for line 1, falling back to
  Vetinari's own context line when it produces nothing); uninstall restores the
  wrapped line exactly, or drops `statusLine` when Vetinari wrapped nothing. Idempotent
  and non-mutating; `--run-command` sets how the CLI is invoked (default
  `npx vetinari statusline`), `--dry-run` prints the plan and writes nothing.

**Bug fixes:**
- [user] `statusline install` no longer blanks the colours on line 1 when a status line is
  configured at the user level (#135). It only inspected the project
  `.claude/settings.json`; a status line in `~/.claude/settings.json` (which the
  project write shadows) was replaced by Vetinari's plain, uncoloured line. Install now
  wraps the inherited user-level line as line 1 when the project has none of its own,
  so it renders as configured (colours and all) with the 🏰 line under it; uninstall
  drops the project `statusLine` in that case, restoring the original inheritance.
  (A `statusLine` in the higher-precedence `settings.local.json` is still not accounted
  for — see #136.)

### The agent image builds from one command — August 25, 2026

**New features:**
- [user] A `vetinari build` mode (#126) that builds the agent image the run modes use —
  `cfg.image` from `vetinari/Dockerfile`, neither repeated on the CLI — by shelling
  sandcastle's `docker build-image`, then runs `baseline` on success. `--no-baseline`
  builds only. A build failure exits non-zero with sandcastle's output visible and
  skips the probe; a red baseline exits non-zero too.

### Concurrency becomes a host ceiling and a per-project share — August 25, 2026

**Breaking changes:**
- [ops] Removed the per-run parallelism cap `QUEUE_SLOTS` (#121, ADR 0011). Effective
  concurrency is now the project's fair share of `MAX_CONCURRENT_CONTAINERS` alone —
  a lone project fills the ceiling. This also removes the bug where a gateway-spawned
  `carve` child inherited `QUEUE_SLOTS` from the host environment: `carve` is now just
  another run, bounded only by the ceiling and its `containerShare`. `queue`/`campaign`
  no longer read `QUEUE_SLOTS` from the environment.
- [ops] Reworked the concurrency config surface into two named concepts (#121, ADR 0011):
  the host ceiling is `MAX_CONCURRENT_CONTAINERS` (env or a `max-concurrent-containers`
  file), replacing `VETINARI_HOST_SLOTS`/`host-slots`; a project's cut is the tier
  `containerShare: "high" | "medium" | "low"` (default `"medium"`), replacing the raw
  numeric `hostWeight`. `migrate` carries the renames: it translates a numeric
  `hostWeight` to the nearest tier in `vetinari/config.mts`, and renames an existing
  `host-slots` ceiling file to `max-concurrent-containers`.

**New features:**
- [ops] A **host container ceiling** (#87, #121, ADR 0010 + ADR 0011): a host-side cap on
  live containers across every project, honoured by a cooperative filesystem lease
  each `campaign`/`queue` run reads and writes directly under
  `<gatewayConfigDir()>/slots/` — the gateway never allocates. Set it with the
  `MAX_CONCURRENT_CONTAINERS` env var or a `<gatewayConfigDir()>/max-concurrent-containers`
  file; **unset, it resolves to a machine-derived default** (CPU count less one,
  never below one) rather than "unbounded", so a lone project fills the ceiling
  without swamping the host. A run takes a slot only when its project is under its
  current **fair share** — a floor of one slot per active project plus a
  weight-proportional cut of the remainder — so a busy project drains to its share
  as a new project becomes active, with no preemption, and a crashed run's slots
  are reclaimed on contention so the ceiling is never wedged. A project declares its
  cut with the named tier `containerShare: "high" | "medium" | "low"` (default
  `"medium"`, mapping to internal fair-share weights ~7:2:1) in `vetinari/config.mts`.

### The configuration-layers model, and the drift and leaks it exposed — August 25, 2026

**Breaking changes:**
- [ops] Renamed the host-side secrets file `.vetinari.local/orchestrator.env` →
  `.vetinari.local/host.env` (#122, ADR 0011), naming it by container-reach: `host.env`
  stays host-side (the Telegram bot token + chat, read by the orchestrator process and
  live by the gateway), while `.env` is the container gate. The gateway and orchestrator
  now read Telegram creds from `host.env`, and `migrate` renames an existing
  `orchestrator.env` (whether still under `.sandcastle/` or already under
  `.vetinari.local/`) to `host.env`. The container-secrets file keeps its
  sandcastle-imposed name `.env`.
- [ops] Removed the `orchestrator.env`→`gateway.env` fold and the host-level `gateway.env`
  itself (#119). The gateway holds no secrets of its own (ADR 0002) — it reads each
  project's credentials live from the base location — so folding project tokens up
  into one host-level file was wrong and blocked two projects with different bots
  (it refused a second project's differing token as a "conflict"). `migrate` now
  deletes any stale `gateway.env` and rewrites the systemd unit without the
  `source …/gateway.env` line; the shipped `systemd/vetinari-gateway.service` no
  longer sources it.

**Bug fixes:**
- [ops] `migrate` now **strips `VETINARI_TELEGRAM_*` from the container gate `.vetinari.local/.env`**
  (#118, ADR 0011). Sandcastle injects every key of `.env` into every agent container, so a
  bot token declared there rode into each container — contradicting `src/telegram.ts`'s
  contract and the ADR 0011 container-boundary invariant. Whether the `.env` is still under
  the legacy `.sandcastle/` (stripped as it moves) or already under `.vetinari.local/`
  (stripped in place), the host-side Telegram secrets are removed while the in-container
  agent's own token (`CLAUDE_CODE_OAUTH_TOKEN`) and everything else is left verbatim;
  host-side sending is unaffected (creds are read from `host.env`). `migrate` warns which
  keys it stripped and that **any exposed bot token should be rotated**. Idempotent — a
  `.env` already free of them plans nothing.
- [ops] The gateway's **inbound poll loops are now re-derived live** instead of fixed at
  startup (#120), matching the outbound side's per-tick live read (ADR 0011). A
  supervisor reconciles the running loops against the current poll targets each
  reconcile interval: a project that **rotates its bot token** starts being polled
  on the new token (and the dead one is torn down) so inbound replies keep
  arriving, and a project that **registers a brand-new bot** begins being polled —
  both **without a gateway restart**, where before either stalled inbound replies
  until the daemon was restarted. A token that persists keeps its one loop and its
  update offset; sends triggered inside a loop ride the freshly-read connection.

**Documentation:**
- [internal] Recorded the **configuration-layers model** (ADR 0011): every config item is placed
  by scope × secrecy × container-reach; the container gate is exactly
  `.vetinari.local/.env`; and the gateway persists no secrets. The drift/leak follow-ups
  it exposed are the fixes and renames in this milestone (#118, #119, #120, #121, #122).

### The live dashboard stops over-refreshing — August 25, 2026

**Bug fixes:**
- [user] The live dashboard no longer refreshes on **every** appended log line (#131, ADR 0008).
  `GET /api/events` now **filters then debounces** before pushing an SSE frame: appended
  events are dropped through a fail-open denylist of machine-noise kinds (`telegram-send-failed`,
  `outbound-enqueued`) that change no rendered view, and the survivors are coalesced per
  project into one frame per ~300ms window. A burst of appends yields one refresh, not N;
  a pure-noise append yields none; a real state change still reaches the client within a
  window. The per-repo page also stopped doing a full `location.reload()` per frame — it
  soft re-fetches its own HTML and swaps only its `#live-region` (parked cards, campaign
  meta, wave grid), so a refresh no longer blanks the page or loses scroll/compose state,
  leaving the issue sheet, repo dropdown and archived-runs list untouched.

### The demo-dashboard feed test stops rotting on the clock — August 25, 2026

**Bug fixes:**
- [internal] The demo-dashboard integration test no longer fails once wall-clock time passes
  48h from a hardcoded seed date (#115). The fixture seeded events at a fixed instant while
  `/api/feed` filters to a rolling 48h window against the real `now`, so the seeded events
  aged out and `src/dashboard-demo.test.ts` went red on a clock rather than a change — and
  because that file is inside the gate, every agent's baseline was red through no fault of
  its own. `seedDemoRun` is now anchored relative to `now` (30 minutes back, keeping the
  ~13-minute run inside the window with margin), fixing both the test and the live
  `make demo-create` feed in one place.

### The stack is renamed to Vetinari — August 24, 2026

**Breaking changes:**
- [ops] Renamed the project, package, CLI, service, host configuration, environment
  variables, logs, examples, documentation, committed config directory
  (`vetinari/`), and local state directory (`.vetinari.local/`) from
  `sandcastle-tdd` to `vetinari`. The old branded config and environment-variable
  fallbacks were removed; the `.sandcastle/` layout remains migration input.

### Ephemeral state lands under the project's own state dir — August 24, 2026

**Improvements:**
- [ops] The orchestrator now passes its `stateDir` (default `.vetinari.local`) to
  sandcastle's `createSandbox`, so sandcastle's own gitignored runtime artifacts
  (worktrees/, `.env`, patches/, default logs/) land under the project's state
  dir instead of a stray `.sandcastle/`. This keeps all ephemeral state in one
  gitignored place, segmented from the committed `vetinari/` config. Requires a
  sandcastle build carrying the `stateDir` option (ADR 0021 in `@ai-hero/sandcastle`);
  older builds ignore the option and keep writing `.sandcastle/`.

### The all-repos landing lands its visual design — August 24, 2026

**Improvements:**
- [user] The issue-detail sheet gained a **Worktree** meta tile and turns-with-duration
  (#90). The tile surfaces the agent's real preserved worktree path — sourced from
  the `worktree-preserved` event the loop logs when it parks a slot — and stays hidden
  when no such path exists. The Turns tile now reads `N turns · Mm` (its working
  duration) rather than a bare count.
- [user] The all-repos landing's project cards and top counters finish their visual
  design (#80), a frontend/visual change only — everything still derives from the
  existing `/api/landing` payload. Each live card now carries a `percentMerged`-width
  progress bar beneath its `wave · % merged` line, filled in the run state's colour;
  the per-card tally reads as status-dot pill chips, and the four top counters colour
  their values and each carries a client-derived sublabel; the parked counter gains a
  gold border while it holds questions. Pinned by `renderLandingShell` regression tests.
- [user] The landing **Merged today** counter's sublabel now reads **"All repos"** (was
  "issues merged") (#104) — the title already carries the metric, so the sublabel states
  the counter's **scope** instead, matching the **Agents working → "across N repos"**
  sibling. The count itself is unchanged.
- [user] **Campaign wave cards were decluttered** (#99). Each wave used to render its issues
  twice — a wrapping row of status chips *and* a separate title list — reading as two
  competing hierarchies. Those two blocks are now one **member list**: one interactive
  row per issue (status dot · `#NNN` · resolved title), each keeping the old chip's
  behaviours (opens the issue-detail sheet, carvable when carvable, struck-through when
  carved). The **wave header** is now one stable row — **label · `merged/total` · state
  pill · carved tally** — with the label in its own element so a long label wraps within
  itself instead of shoving the state pill onto its own line.
- [user] The repo page's **archived runs** are now a **collapsible list** instead of a bare
  list of links (#98). Each row shows the campaign name, the run's start time, a state dot
  reading **`complete`** or **`interrupted`**, the issue count, and a joined
  **`campaign` / `raw log`** control. Clicking a row expands it inline; campaign mode
  reuses the **live wave renderer** read-only (its chips open the normal issue-detail
  sheet against the archived run's own log), and raw-log mode renders the JSONL verbatim
  with line-number anchors, JSON colouring, and a text filter. Capped at the **20 newest**
  runs with a **"show older"** control; all derived from the archived logs, no new
  persistence.
- [user] The all-repos landing's activity feed now reads as the POC's **event log** (#95).
  The header is **"Event log · all repos"** with a live dot; each row's timestamp is
  compact **HH:MM** for a same-day event; and the event kind renders as a clean lowercase
  `namespace.verb` label (`green → issue.merged`, `campaign-batch-done → wave.closed`,
  …) — a feed-label remap of the **real** orchestrator events (no fabricated kinds, no
  `agent-N` identity).
- [user] The all-repos landing's four counters now match the POC layout (#94): the
  uppercase **label sits on top**, with the **value and sublabel inline on one row**
  below it. Colours, sublabels, and the parked-counter behaviour are unchanged — layout only.

**Bug fixes:**
- [user] Archived-run **when-times** now render in the operator's **local** timezone
  instead of UTC, and the hardcoded ` UTC` suffix is dropped (#102). `formatRunWhen`
  switched from the `getUTC*` accessors to their local equivalents; the raw-log pane keeps
  its UTC stamps verbatim — only the display chrome localizes.
- [user] The landing **EVENT LOG** feed now reads across each project's live run **and its
  recently-archived runs**, over a rolling **48-hour** window by event `ts` (#101). It
  previously read only the live-run log, so completing a run (which archives its log and
  resets the live file) emptied the feed. `buildFeed` now also opens each archived run
  whose runId falls within the window; the feed renders the newest **20** rows with a
  **"show older"** control, and an empty window reads **"No activity in the last 48 hours."**
- [user] The landing **EVENT LOG** feed's "show older" rows now actually stay hidden (#101).
  `.feed-row { display: flex }` beat the UA `[hidden]` rule, so every capped-off row still
  painted (~64,000px tall). Added `.feed-row[hidden] { display: none }`.
- [user] Dashboard pulse motion is now governed by **one control** (#100). A single root
  `data-paused` flag freezes every pulse at once — the green live dots and the blue running
  dots — so **pausing stills all dots**. The **green live dots** track the live *stream*;
  the **blue running dots** track *work* (an idle "0 running" tally dot renders solid, no
  pulse). The **"updated Ns ago"** readout reads **"Paused"** while paused. Reduced-motion
  still disables all pulsing.
- [user] The all-repos landing's **MERGED TODAY** counter under-counted a project that
  ran several campaigns in one day: it read only one run per project (#97). It now sums
  every issue merged (completed) today across the project's live run **and all** archived
  runs, deduped per issue. "Today" is now the operator's **local** calendar day, not the
  UTC day. The sublabel now reads **"issues merged"** (was "issues closed") — a merge is
  pending-verify, not a close.
- [user] The live-bar **play/pause control** rendered as a colourful gradient emoji on
  Apple platforms (#96). The control is now a monotone icon **drawn in CSS with
  `currentColor`** (two bars while live, a triangle once paused), carrying no emoji
  codepoint, so it matches the toolbar text colour on every platform.
- [user] The all-repos landing **activity feed** rendered `#undefined merged` for merge
  events that named their issue only through the branch (`agent/<id>`) rather than an
  explicit `taskId` (#93). The feed formatter now recovers the issue number from the
  branch when `taskId` is absent, so every merge row reads `#<issue> merged`.

### The dashboard becomes a client-rendered, colour-consistent surface — August 23, 2026

**Improvements:**
- [user] The dashboard's native `<select>` project picker is replaced by a **custom repo
  dropdown** (#88) — the toolbar's page heading and the repo switcher in one control,
  shared by the landing and the repo page. Its `.repo-trigger` states the current scope
  as the largest text in the toolbar and toggles a `role="listbox"` popover whose rows
  carry a run-state status dot, the `owner/name` label, and a note; full keyboard/ARIA
  support, 44px touch rows, and a `<noscript>` native `<select>` fallback.
- [user] The dashboard now labels each project by its full **`owner/name`** rather than the
  bare project key (#89), derived at landing-build time from each project's
  `git remote get-url origin` (via a pure, unit-tested `ownerRepoFromRemote`); a project
  with no parseable remote falls back to its bare name. Display-only — the registry key
  and routing stay the bare key.
- [user] The repo/campaign page's closed waves now expand and collapse the way the design
  intends (#82). Each closed wave is a compact toggle chip (`✓ Wave N  M/M`) with a chevron
  that flips `›`⇄`⌄`; clicking it reveals that wave's _full_ card in the shared
  `waves-grid`. Any subset can be open at once; the open set is persisted per repo so a
  live `/api/events` reload no longer collapses everything; keyboard-operable with
  `aria-expanded` and a `<noscript>` fallback.
- [user] The repo/campaign page's header row and section order now match the design, and
  the top bar is one shared control across every page (#81). The live indicator is a dot
  only (its state an accessible label), pause is an icon control (⏸/▶), and the top→bottom
  order is top bar → Parked → campaign-meta → closed waves → open waves. Both pages now
  render one shared `renderTopBar` / `TOP_BAR_STYLES`, so they cannot drift again.
- [user] The dashboard's colour is now one shared model across every surface (#83). One
  `:root` palette is emitted once and consumed by the landing, the repo page and the
  issue-detail sheet, and state→colour is derived through one helper. Concrete changes:
  `failure` renders its own red distinct from the carve action's; issue chips border their
  own status at 40% alpha with a full-strength dot; hover lifts the fill only; the
  run-state precedence is `parked > failure > running`; the live dot pulses while streaming.
- [user] The issue-detail sheet's parked treatment now matches the POC's hierarchy (#92).
  Reply options render as **full-width lettered rows**; the redundant **Elapsed** tile is
  removed (the Turns tile carries the duration, now pluralized — `1 turn`, `2 turns`); the
  parked block leads with **"PARKED — NEEDS YOUR ANSWER"** and the turn log is its own
  **"Agent turns"** section.
- [user] The per-project campaign page (`GET /?project=<repo>`) is restyled to the new
  visual design (#79). Its top-right carries the landing's live-bar updating off the
  `/api/events` stream; parked issues render as clickable question cards that open the
  issue-detail sheet (the old inline `/answer` form is gone); closed waves read as
  `✓ Wave N merged/total` chips and open waves lay out as a responsive grid.
- [user] The all-repos landing's activity feed now colours each event kind by its comms
  category (#78) — merges/dones green, a parked question yellow, a halt red, a carve
  purple, in-flight events blue — instead of one flat teal, so the feed scans at a glance.
- [user] Each project card on the all-repos landing now tints its highlight (top border)
  to its run state — running blue, parked yellow, failure red, completed green, idle grey —
  matching the run-state pill (#75).

**Bug fixes:**
- [user] The all-repos landing's recent-activity feed rendered the progress/blue
  event-kind labels illegibly — the mid-tone blue on tiny bold uppercase read as a
  strikethrough (#85). Each feed kind now reads its comms category as a full-strength
  leading dot with the label at `--color-text`. A follow-up scoped the card progress
  bar's bare `.progress` selector to `.progress-track` so it no longer boxed the feed's
  `feed-kind progress` label.
- [user] The parked-issue detail sheet's action row showed **four** buttons at once because
  the carve-confirm form's own `display: flex` defeated its `hidden` attribute (#90). The
  confirm form now collapses when hidden (`.carve-confirm[hidden]`), so the default row is
  **Resume + Carve** alone and Confirm/Cancel reveal only after Carve is clicked. (Also
  added the progressive carve buttons and the WORKTREE/turns-duration meta.)

**Documentation:**
- [internal] Landed `docs/dashboard-color-rules.md`, the normative card/chip colour spec (#83):
  the six-state palette, the one-coloured-edge rule, state→colour derivation and precedence,
  card/chip application, the running-only motion rule, and the interactive-affordance rules.
- [internal] Codified the CSS convention that a **status/category word only ever appears in a
  scoped selector** (`.dot.running`, never a bare `.running {`) (#91, `docs/dashboard-color-rules.md`
  §8), with a regression asserting neither page emits a bare top-level rule for any
  status/category word.

### The status dashboard is reinvented — client-rendered, live, mobile — August 23, 2026

**New features:**
- [user] All-repos landing view for the dashboard (#55). The aggregated server serves a
  client-rendered shell (vanilla, no build step) at `/`. Four counters run across the top —
  agents working, parked, queued, and merged today — over one card per registered project
  showing its run state, campaign name, wave N of M, percent merged, a tally, and the last
  event in plain words. A single dropdown switches All repos ↔ a project. The landing model
  is a new `GET /api/landing` JSON endpoint. Single-column and touch-friendly on a phone.
- [user] Cross-project event feed on the all-repos landing (#55). A time-ordered activity
  log spanning every registered project, built read-side off the same live-run logs the
  cards read: a pure `formatFeedEvent` folds each event to a plain-words, repo-prefixed
  sentence, and `buildFeed` merges every project's narratable events newest-first. Served
  as `GET /api/feed`.
- [user] The all-repos landing's parked counter expands in place into a cross-repo parked
  queue (#55). Clicking the counter drops a list of every parked question across all
  repos — issue number, repo, the full question, and how long it has waited, oldest first.
  The landing model gains a `parked` array; each row opens that repo's issue detail.
- [user] Live dashboard updates over SSE with a buffered pause (#55, ADR 0008). The
  aggregated server `fs.watch`es every registered project's live-run log and pushes new
  events over a single `GET /api/events` stream. Pause is a client-side presentation
  freeze: the stream keeps flowing, and resume re-reads once to flush the backlog.
- [user] Issue-detail sheet with the agent turn log (#55). Opening an issue raises a detail
  sheet (centred on desktop, a full-width bottom sheet on mobile) with a sticky header,
  meta tiles, and the turn log: each turn's number in its status colour and the agent's own
  one-sentence summary, newest first. Reconstructed by a pure `reconstructIssueDetail` and
  served at `GET /api/issue?project=&issue=`.
- [user] Parked-question reply and Resume in the issue-detail sheet (#55). A parked issue's
  sheet shows the full question, the options the agent offered rendered as buttons that fill
  the reply field, and the field itself; `Resume` submits through the existing `POST /answer`
  path. `GET /api/issue` carries the parked reply payload.
- [user] Carve from the issue-detail sheet, routed through the structured closure (#55). The
  sheet's Carve action confirms against the exact closure the dry-run emits, names the
  dependents that would leave and, separately, the banked work that is kept. `GET /carve?preview`
  returns the full structured closure; carve never executes on first tap.
- [user] Campaign view waves now render carved issues, list their titles, and pulse the
  running chip (#55, #62). A carve no longer makes an issue vanish: the reconstruction
  renders it as a `carved` chip (the sixth ADR 0007 status, derived at render). Each open
  wave lists its issues' titles, and the running chip pulses (reduced-motion aware).
- [user] A selected archived run now reconstructs its carved issues read-only (#55), so an
  operator browsing a finished run sees what it was carved down to — the archived `carve`
  event replays into a `carved` chip through the same fold the live run uses.
- [api] Structured carve closure from `carve --dry-run` (#58). Previewing a carve of the
  running campaign now prints a machine-readable `carve-closure {…}` line after its human
  text — target, dependents dropped, banked work kept, remaining waves — so a consumer can
  name the exact closure without re-parsing prose.
- [api] Each `turn` event now carries an agent-authored one-line summary (#55). The agent's
  signal contract requires a `<turn-summary>` line every turn, which the orchestrator
  extracts and records on the `turn` event; events predating the change carry no summary
  and reconstruct as before.

### `campaign-plan` reads an explicit file-set marker — August 23, 2026

**Bug fixes:**
- [user] `defaultFileSet` was all-or-nothing over a ticket's whole body, so one incidental
  filename-shaped token flipped `confident` to `false` even when the ticket plainly cited
  its real files, and `campaign-plan` could schedule nothing (#37). It now reads an explicit
  `Touches:` / `Files:` marker line first (only that line's cites count), falling back to
  the whole-body scan when no marker is present, and feeds the resolver the ticket's
  title+body only (via `ticketProse`) so a stray token in a comment can't poison confidence.
  The strict confidence contract is unchanged. This repo's own config drops its bespoke
  `fileSet` override in favour of the reworked default.

### Ticket-driven campaigns: planning, naming, and archived runs — August 22, 2026

**New features:**
- [user] `campaign-plan <ids…>` command: turns a selected set of ticket ids into the
  dependency-ordered, file-disjoint wave arguments `campaign` consumes. It layers by the
  `blockedBy` DAG and keeps co-wave tickets from touching the same file, the file-set coming
  from a `fileSet(ticket) → { files, confident }` config seam with a shipped cites-from-body
  default. An under-specified ticket halts the plan rather than being scheduled around
  silently (`--on-underspecified=drop|fail`). It plans only.
- [user] Optional campaign name (#42). `campaign --name "…"` records `name` on the
  `campaign-start` event; the dashboard surfaces it as a header label and as each
  "Archived runs" entry's primary label. `campaign-plan` also prints a suggested
  `--name "…"` line joining the area labels the selected issues span.
- [user] Archived runs in the dashboard (#40). Under the selected project's live run, the
  aggregated status site lists that project's finished runs from
  `logs/archive/orchestrator-*.jsonl`, newest-first, each with a one-line summary folded
  via `reduceCampaign`. Clicking one re-renders `GET /?project=…&run=<timestamp>` read-only;
  a run is resolved by matching the archive listing, never by joining request input.
- [api] Raw event log of an archived run (#41). `GET /archive/log?project=…&run=<timestamp>`
  serves that run's archived JSONL as `text/plain`, as-is; the run is resolved by matching
  the project's archive listing, so a crafted `run` token is a 404. Each "Archived runs"
  entry carries a "raw log" link.
- [user] Wave headers now read as their work (#43). Each dashboard wave label is derived at
  render from the issue titles the dashboard already resolves — a single-issue wave reads as
  that issue's title, a many-issue wave as its lead issue's title + "+N" — with the bare
  `Wave N` index still leading and the plain index kept when a lead title hasn't resolved.
- [api] Dashboard issue titles, wave names, and chip hovers (#44). The orchestrator resolves
  the run's issue titles up front and records them as an id→title map on the start event;
  `reduceCampaign` folds those onto each `issue.name`, so the dumb-router dashboard renders
  real titles and wave names for both live and archived runs with no lookup of its own.

### The committed vetinari/ + .vetinari.local/ layout, migrate, and init — August 22, 2026

**New features:**
- [ops] Committed `vetinari/` + excluded `.vetinari.local/` layout. Config now resolves from
  a committed `vetinari/config.mts` (canonical), with the legacy `.sandcastle/config.mts`
  location retained as migration input.
- [ops] `migrate` command: moves an existing project from the old single-`.sandcastle/`
  layout onto the committed `vetinari/` + excluded `.vetinari.local/` split in one step —
  config → `vetinari/`, old state and secrets → `.vetinari.local/`, `.gitignore` updated.
  `--dry-run` prints the plan; idempotent and non-clobbering. `computeLayoutMigration`,
  `applyLayoutMigration`, `scanLayout`, and `describeMigration` are exported.
- [ops] `init` command: scaffolds a new project onto the layout (a starter
  `vetinari/config.mts`, a Dockerfile, and the excluded `.vetinari.local/`), so a fresh
  project is ready to run with one command.

**Improvements:**
- [ops] Default state directory flipped from `.sandcastle/` to `.vetinari.local/`, and the
  committed config location is `vetinari/config.mts`; `migrate` moves an existing project
  across.

### The host gateway fronts every registered project — August 22, 2026

**Breaking changes:**
- [ops] `dispatch` and `attend` retired — the gateway is now the single Telegram consumer
  and the only path for Telegram round-trips (the `/status`-over-Telegram query is answered
  by the gateway). The standalone single-project status server (`serveStatus`) and its
  full-page carve preview are removed, superseded by the aggregated dashboard.

**New features:**
- [ops] Host gateway + registry. A single host-level gateway daemon fronts every registered
  project as the sole Telegram consumer: it dedupes shared bot tokens so each bot is polled
  once, announces newly parked questions to each project's destination, routes a reply back
  to the exact project + task it answers, and resumes several answered tasks concurrently.
  Projects auto-register on run, handing the gateway only a pointer to their base location.
- [ops] Comms taxonomy + notify map. A project declares named `destinations` (bot + chat,
  optional thread) and a `notify` map routing each message category — `question`, `success`,
  `failure`, `progress`, `finding` — to a destination, with a `*` wildcard default;
  `question` is validated to a single destination at load. A run writes category-tagged
  outbound records the gateway drains and routes. `resolveDestination` is pure and tested.
- [user] Multi-project dashboard. The `status` server aggregates every registered project
  behind a project dropdown (`buildAllStatus`), reading the host registry live and skipping
  a project whose state is missing.

**Improvements:**
- [user] The status dashboard is one registry-backed aggregated server. `status` serves the
  multi-project dropdown view (a single project is a one-entry dropdown); carve moved off the
  chips into the tap-to-open issue-detail panel with an inline preview + confirm; `--host
  0.0.0.0` still exposes it over a tailnet.

**Bug fixes:**
- [ops] The gateway never delivered a project's Telegram messages when its `orchestrator.env`
  annotated the credentials with inline comments (#77). `parseEnvFile` stripped surrounding
  quotes but not inline `#` comments, so the bot token carried the comment and Telegram
  returned 404. It now matches shell `source` semantics.
- [user] Clicking a pending issue in the cross-repo parked queue did a full navigation to the
  old campaign status page instead of opening that issue's detail (#74). The landing now
  hosts the issue-detail sheet and a parked-queue row opens it inline, with a plain `href`
  kept only as the no-JS fallback.
- [user] Idle-project landing cards and sheet CSS collapse (#69, #70, #71, #73): an idle
  project's card now reconstructs its latest archived run for a real merged %; the "Last run"
  summary derives its terminal state from a run-scoped `halted` flag rather than folding a
  stale halt; the parked reply `<textarea>` gained `max-width: 100%`; and the cross-repo
  parked queue and the sheet's flex panels got companion `[hidden] { display: none }` rules
  so they actually collapse.

### Carve, findings, and the status line — August 20, 2026

**New features:**
- [user] Carve a running campaign. `carve <issue>` (no plan) prunes a running campaign by
  appending a carve event the loop honors at the next wave boundary — the in-flight wave
  finishes, future waves shrink, and already-merged/mergeable work is kept while only
  unfinished issues drop. Also triggerable from the dashboard and Telegram (preview-then-
  confirm), each routed to the right project. `reduceCampaign` is extracted so the loop and
  the dashboard reconstruct the plan the same way.
- [api] Config gains an optional `blockedBy(id)` resolver that `carve` and `campaign-plan`
  read. `githubBlockedBy("owner/repo")` ships as a ready implementation over GitHub's native
  "blocked by" issue dependencies.
- [user] Incidental-findings harvest: with a `reportFinding` handler configured, a green run
  ends with one extra turn asking the agent for any defect it noticed but did not fix, and
  files each somewhere durable. `githubFindingReporter("owner/repo", { labels })` ships as a
  GitHub implementation. Runs only on green; a failed filing never turns a green into an error.
- [user] `statusline` command: prints two lines for the Claude Code status bar — line 1
  mirrors Claude Code's default (model, directory, git branch, context-used %), line 2 is
  the Vetinari run (wave in flight, a count per status), shown only where a config lives.
  Reads Claude Code's status JSON on stdin, derives line 2 from the log (no network), and
  always exits zero.
- [user] A `clear` command forces a status reset on demand (archiving the current log and
  clearing parked records) even with questions still parked; finished `campaign`/`queue`
  runs archive their log automatically so `buildStatus` reads idle.

**Improvements:**
- [ops] `carve` is context-aware: `carve <issue>` (no plan) prunes a running campaign, while
  `carve <issue> <batch…>` launches a reduced campaign from a supplied plan.
- [ops] Campaign batches clear the parked records of their non-green tasks once the wave
  finishes, so stale questions from a completed wave do not bleed into the next.
- [user] Issue chips surface the real issue title and current activity (on hover, or tap on
  touch devices) instead of a static placeholder.

**Bug fixes:**
- [user] The `status` server no longer exits immediately after binding — a stray
  `process.exit(0)` was killing the aggregated dashboard the instant it started listening.
- [user] Auto-refresh no longer reloads (and discards) a reply you are mid-typing to a
  parked issue.
- [user] Parked issue chips no longer render oversized (a `.parked` CSS rule was bleeding
  onto the chip status dot); the first row of chips no longer stretches taller than the rest
  on a wrapped wave (Safari flex-wrap stretch); and the tapped-issue detail appears in a
  dismissible bottom bar in a consistent, reachable spot on mobile.

### Vendored skills — August 19, 2026

**Improvements:**
- [internal] Vendored the `mattpocock/skills` set under `.agents/skills/`, pinned by
  `skills-lock.json`.

### v0.1.0 — August 16, 2026

**New features:**
- [user] Initial parallel TDD agent orchestrator built on sandcastle.
- [user] Campaign mode with waves/batches, and mattpocock skills baked into the agent image.

**Documentation:**
- [internal] Team walkthrough deck.

[0.3.0]: https://github.com/jjforge/vetinari/releases/tag/v0.3.0
[0.2.0]: https://github.com/jjforge/vetinari/releases/tag/v0.2.0
[0.1.0]: https://github.com/jjforge/vetinari/releases/tag/v0.1.0
