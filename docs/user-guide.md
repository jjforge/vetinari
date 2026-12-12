# Vetinari from the operator's seat

This is the user model: what vetinari is for, how it should behave, and what you get out of it. Every other document — the README, the design doc, the glossary, the CLI help — is supposed to agree with this one. Where the implementation does not yet match it, [`design.md`](design.md) says so.

## The deal

You have a backlog of issues that are specified well enough for someone to just do them. You want them done, and you do not want to sit beside a coding agent while it works — and you especially do not want an agent that marks its own broken work "done".

Vetinari's deal is this: hand it the issues and walk away. It runs one agent per issue, in parallel, each sealed in its own container on its own branch. **It runs your tests and decides what "done" means — the agent never does.** Anything an agent cannot finish without you becomes a question on your phone. When you come back you find two things and nothing in between:

1. a base branch that is green and has the finished work merged onto it, and
2. a short list of things that need a human, each with one obvious next move.

Three properties carry the whole value. Everything else in the tool exists to serve them, and anything that does not is a candidate for removal.

- **The verdict is yours, not the agent's.** Green means your gate commands exited zero, run by the orchestrator inside the sandbox after the agent said it was done. A red gate sends the failure back to the same agent session to fix. No other signal counts.
- **Nothing is lost, and nothing is guessed.** An agent that hits a decision only you can make parks: its question comes to you, its branch and session are kept, and its container slot goes to the next issue. Work that merged stays merged. Every step is in a log that the tool — and you — can replay.
- **The base never advances onto unresolved work.** A campaign runs in waves, and the next wave starts only when every issue in the current one is merged and the merged base is green. Throughput never buys the right to build on a broken or unfinished base.

## The model in one screen

**Objects you deal with**

| Thing | What it is |
| --- | --- |
| **Project** | A repo you run vetinari in. It has a committed `vetinari/` (config, Dockerfile) and an ignored `.vetinari.local/` (this machine's secrets, logs, run state). |
| **Issue** | The unit of work, from your tracker. Runnable unattended only if the body says what to build and which files it touches. |
| **Agent** | One per issue, in a container, on branch `agent/<id>`. Commits as it goes. Ends each turn by saying COMPLETE or BLOCKED-with-a-question. |
| **Gate** | Your test commands. The orchestrator runs them after every COMPLETE. Red resumes the agent with the output; green means the issue is done. |
| - [ ] make it more clear that these are tests that are run at two levels by the agent while it is trying to complete and then again at the end of a wave. |
| **Campaign** | A set of issues, planned into waves and run wave by wave. The unit you launch, watch, and pick back up. |
| **Wave** | The issues that run at the same time: no dependency between them, no shared files. When a wave finishes, its greens are merged onto the base, the base is gated as a whole, and the next wave starts from there. |
| **Base** | The branch you had checked out when you launched. Merges land on it, locally. Pushing is yours. |

**Issue states — five words, one per situation**

| State | Meaning |
| --- | --- |
| `unstarted` | in the plan, no agent yet |
| `running` | an agent is on it (or waiting for a container slot), or it is green but not yet merged onto the base |
| `parked` | held on you; work preserved; the **reason** says what happened and what to do |
| `failed` | its run ended without a green (cause `run`), or it went green but the green could not land on the base for a reason other than a conflict (cause `merge`); terminal until you change something — a plain redrive lands a `merge` failure's kept green |
| `completed` | merged onto the base |

Waves, campaigns and the project card roll up from their issues in this order: failed > parked > running > completed. A campaign with one parked issue reads _parked_ until you resolve it. It cannot read _complete_ while anything is unresolved.

**Park reasons, and the move each one asks of you**

| Reason | What happened | Your move |
| --- | --- | --- |
| `question` | the agent asked you something | answer it |
| `stalled` | turn budget spent, or the agent went quiet, or it produced no change | read the turn log; answer with guidance, or prune |
| `conflict` | its green branch conflicts with the base at merge | resolve the conflict on the base, then redrive |
| `red-base` | every issue passed alone; the merged base fails together | fix forward on the base, then redrive |
| `crash` | the run died with no verdict — an issue mid-run, or a campaign that died between waves (or before its first) with waves left to run | redrive |
| `stopped` | you stopped the run (Ctrl-C / SIGTERM) before it reached a verdict; its work is kept | `vetinari run <id>` for a standalone run, or redrive a campaign |
| `outdated-agent` | the agent CLI is too old for the model, so the run could not start | update the agent CLI in the project's sandbox (`vetinari build` for the default Docker image), then redrive (or `vetinari run <id>` for a standalone run) |
| `cleared` | the campaign stopped, then a prune removed the issue holding it; waves are left to run and nothing else is wrong (shown on the next wave, never announced) | redrive |

**Failure causes, and the move each one asks of you.** A `failed` issue says which of the two it is, then the line from its failure worth reading (an `error:`/`fatal:` line when there is one).

| Cause | What happened | Your move |
| --- | --- | --- |
| `run` | the run ended without a green: it errored, or its process exited non-zero | read the run log, then `vetinari prune <id>` or `vetinari redrive --override` |
| `merge` | it went green, but the green could not land on the base for a reason other than a conflict (a dirty checkout, a held lock); the green is kept | fix the checkout, then `vetinari redrive` |

**Your six moves.** These are the only things a human ever does to a campaign:

1. **Answer** a question. The answer is delivered to the parked issue; the campaign — live, or picked up by the answer — puts the issue back to work with it and continues on its own. You do not answer and then separately ask it to continue.
2. **Prune** an issue — and everything that depends on it — out of the plan. Against a running campaign it takes effect at the next wave boundary; the wave in flight finishes. Work already merged is never undone; a pruned issue's branch is kept.
3. **Graft** issues in. Each one lands in the **earliest unstarted wave** that comes after its blockers and whose members touch none of its files — only a `blocked_by` link or a shared file ever pushes it later. The wave in flight is never touched.

4. **Fix forward** by hand on the base (resolve a conflict, repair a red base).
5. **Redrive** the campaign: pick it up where it stopped. A redrive never redoes work that already merged, and it lands work that is green but not yet merged instead of re-running it. After a prune, a graft, a fix-forward, a crash, a failure, or a stop, redrive is how the campaign moves again.
6. **Stop** a running campaign: pause it. The wave in flight finishes (or, with `--now`, its runs stop at once and keep their work), and a redrive resumes it.

## A campaign, start to finish

1. **Select.** `vetinari campaign 436 611 640` or `vetinari campaign ready-for-agent` — ids, or a label expanded to its open issues.
2. **Plan.** The issues are placed one at a time, most-colliding first, each in the earliest wave after its tracker blockers that shares no file with it, so no two issues in a wave touch the same file (by resolved path, from the `Touches:`/`Creates:` line on the issue; a bare or ambiguous cite keys to `*/<name>` and collides with every file of that name). An issue that cites no files, or one whose only open blocker is outside the selection, is reported and left out — never scheduled silently. `--dry-run` prints the plan and stops. Once the campaign is running, `vetinari replan` re-plans the waves that have not started yet from the current file data and blockers — after you fix an issue's `Touches:` line, say, or add a hot file to `waivedFiles` — with no stop and relaunch: started waves keep their numbers, the new waves follow them, and the loop runs them from the next wave boundary (a stopped campaign, from its next redrive). It refuses, naming the issue, if one now cites no files or waits on an open issue outside the campaign; `--dry-run` shows the old and new plans side by side.
3. **Run a wave.** Agents start as container slots allow. Each one loops: turn → gate → fix → gate, until green, parked, or failed. A park frees its slot immediately.
4. **Integrate the wave.** Greens merge onto the base one at a time; a merge conflict parks that one issue (`conflict`) and the rest keep merging. The merged base is gated as a whole; if it is red, the wave parks (`red-base`) with everything left merged and the base sitting red — never pushed, never built on.
5. **Resolve or stop.** A wave is done only when every issue in it is `completed`. One issue parking or failing never stops its siblings: the wave drains, every green still merges, and only then does the campaign park (an issue parked) or stop as failed (an issue failed). A merge conflict parks only the issue that conflicted; nothing merged is rolled back. Either way the state is on disk and the dashboard and Telegram both show it until you act.

6. **Next wave** starts from the advanced base. Repeat.
7. **Done.** The run is archived and the project card reads idle, showing the last run's outcome, its campaign name and when it finished; tap the card and that run is at the top of the project's archived list. Pushing the base is yours.

When something stops the campaign, you take one of the six moves. An answer continues it by itself; the other moves are followed by a redrive.

## Stopping a campaign

`vetinari stop` (or Ctrl-C in the campaign's terminal) stops it **gracefully**: no new wave starts, but the wave in flight finishes — its runs go on to their verdicts and its greens still merge and gate as normal. The campaign then parks with reason `stopped` before the next wave and exits `2`. If that wave parks or fails on its own, that reason stands instead; if it was the last wave, the campaign simply completes.

`vetinari stop --now` (or a second Ctrl-C, or closing the campaign's terminal) stops it **at once**: every run in flight stops and parks itself `stopped`, keeping its branch and worktree (a run killed before it can park itself is parked `stopped` by the campaign, and a run that already reached a verdict keeps it), the wave skips integration, and the campaign parks `stopped` on that wave. No child `run` or sandbox container outlives the stop. Running `vetinari stop` again while a graceful stop is pending only tells you so; `--now` still upgrades it.

Either way the dashboard shows the campaign parked (`stopped`), not crashed, and the terminal prints the command that picks it up: `vetinari redrive`. The redrive merges the stopped wave's banked greens without re-running them, re-runs the members a `--now` stop interrupted (resuming their sessions where it can), and carries on with the waves that never started.

## Where you see things

- **Terminal**: the plan, per-wave progress, a one-line reason whenever it stops, and the exact command that resumes it — all as human-readable lines, never raw JSON. The event log is for the file (and `--json`), not the screen. The exit code says green, parked, failed, or refused (`0` / `2` / `1` / `4`) — a refusal (a command declining on purpose, e.g. "not a git repository" or an unknown mode) prints its message alone on stderr and exits `4`, never a stack trace. A genuine defect still exits `1` with its stack.
- **Telegram**: a parked question arrives as a message; **reply to it** to answer, and the answer is acknowledged with a reply in the same thread. Wave and campaign progress, failures, and filed findings arrive as fire-and-forget notices. Each project names its own bot and chat in its `host.env` (projects may share a bot or each have their own), and replies route back to the project that asked. `/status` answers with a summary; `prune <issue>` previews and, on `yes`, prunes (`prune <project> <issue>` when projects share a bot).
- **Dashboard**: one page over every project on the machine, live. A card per project with its wave and counts; open a project for its waves and issues; tap an issue for its turn log — one sentence per turn in the agent's own words — and the moves available for its state. Once a wave closes, its card shows where the wave's time went — the terminal's split, `agent · branch gates · integration + base gate · post-merge`, with `—` (hover for why) for a phase the log cannot split — and the campaign line ends with its merged-base gate total (`base gates: N runs, <duration>`) once one has run. Past runs are listed under the live one and open read-only, each with the same total on its row and splits on its waves.
- **Status line** (optional): the wave in flight, a count per state, and the reason words for any parked work, in the Claude Code status bar.
- **Slow gates**: a _slow gate_ is a gate whose recent green runs take well over its historical median, or that ran over its budget. At every wave settle — after the wave-done line, or beside the stop line when the wave parks or fails — the terminal names it, and the project's dashboard page shows a "Slow gates" section while the latest campaign has one. A gate (keyed by its `cmd`) is slow on history when this campaign's median green run is at least 1.5× and at least 30s over the median of every earlier green run — the live log before this campaign plus every archived run — with at least 5 earlier and 3 current green runs behind it; red runs never count toward a median. That line prints once per campaign, even across a redrive. Set `budgetSeconds` on a gate (`docs/reference.md` → `gates`) to also flag any run, green or red, that takes longer than that — printed at every settle whose wave had one, which catches a gate creeping up on its test runner's own timeout. It is information only: no verdict, park, or exit code depends on it.

- **Wave cost**: every wave pays a fixed cost after its members finish — integration, the merged-base gate (every gate, whatever the wave changed), then the post-merge steps (the changelog collect, the labels) — once per wave however many members it has. When a wave closes, the terminal prints where its time went, e.g. `wave 3/13: 8m24s — agent 5m33s · branch gates 1m19s · integration + base gate 1m31s · post-merge 1s`: the slowest member's agent time and its branch-gate time, then the wave's last green to its base gate, then the base gate to the wave-done. A phase the event log cannot show (a member re-admitted in the wave, a redriven wave, a wave that merged nothing new) prints `—`; the wave's total always prints. When the campaign ends — after the completion line, or beside the stop line when it parks or fails — it prints the total merged-base gate time and how many base gates that was. `campaign --dry-run` reads the plan's wave count as time: `base gates: ~13 × 1m12s (median of 24 past base gates) ≈ 16m`, the median taken over every merged-base gate in the project's archived and live logs (or, with none yet, it says there is no history). All of it is information only, like slow gates; under `--json` the per-wave and end-of-campaign lines are silent.

## Setup, once per project

1. `vetinari init` scaffolds `vetinari/` and `.vetinari.local/` and updates `.gitignore`. When `origin` is on github.com, the config uses `githubTracker()`, which needs the `ready-for-agent`, `pending-verify` and `needs-triage` labels. On a terminal, `init` checks the repo for them and offers to create any that are missing. Otherwise it prints the `gh label create` commands.
2. Fill in `vetinari/config.mts`: the image, the gates, any setup commands, and how to fetch an issue and its blockers from your tracker. The config's `import … from "vetinari"` is resolved by the CLI itself, so it loads without the project installing or linking vetinari; `init` also writes `vetinari/tsconfig.json`, so your editor type-checks the config once any vetinari command has run on this machine, and `tsc -p vetinari` checks it from the shell. Fill in `vetinari/Dockerfile` with your toolchain.
3. `vetinari build` builds the image and runs `baseline`: the toolchain probe and every gate, with no agent. A red baseline is the cheapest failure you will ever buy; do not run an agent until it is green. Whenever you edit `vetinari/Dockerfile`, rebuild: `campaign`, `redrive`, `run` and `baseline` warn when the image is older than the Dockerfile's last change (its mtime or last commit, whichever is newer). The warning never stops the command.
4. Pick the agent in `config.mts` and put its provider key in `.vetinari.local/.env` — the one file that crosses into the container. `claude`, `pi`, `codex` and `copilot` keep their session, so an answer resumes the same agent with everything it had. `cursor` and `opencode` cannot: an answer is posted to the issue as a comment (`postComment` must be configured) and a fresh agent starts from the issue. Their CLIs (`cursor-agent`, `opencode`) are not in the image `vetinari init` scaffolds: add the one you use to the toolchain section of `vetinari/Dockerfile`, following that tool's own install instructions, then `vetinari build`. Put the Telegram bot token and chat in `.vetinari.local/host.env` — which never crosses.
5. `vetinari run <issue>` once, to see a single loop go green or park. A run proves the loop; it banks its commits on the issue's branch and merges nothing.
6. Then `vetinari campaign …` — the same loop plus integration: it merges each green onto the base and gates the merged base, which is how work actually lands.

Once per machine: native Windows isn't supported, and vetinari refuses to start there; run it inside WSL2 with Docker Desktop. Put the CLI on PATH with `vetinari install` (bootstrap it as `npm run vetinari -- install` from the vetinari checkout) so `vetinari …` works in every project. Run the gateway as a service (`vetinari gateway install`: a systemd user unit on Linux, a launchd LaunchAgent on macOS) so questions reach you when no terminal is open, and set `MAX_CONCURRENT_CONTAINERS` to what the host can carry. Every project on the machine shares that ceiling. Then run `scripts/install-skills.sh` from the vetinari checkout: it links the operator skills (`/ask-vetinari`, `/fileset`, `/triage-placement`, `/check-brief`, `/unpark`, `/verify-pending`, `/review-logs`, `/score-repo`) into `~/.claude/skills`, so every project sees one copy that tracks the checkout.

## Running with GitHub Copilot

For a team whose only agent is GitHub Copilot. The shipped image installs the Copilot CLI; if yours predates it, run `vetinari build` to rebuild it. Copilot keeps its session like Claude: each issue's Copilot state lives in `.vetinari.local/copilot/<task-id>/`, mounted into that issue's agent container, and is removed when the issue merges.

- **The token.** Create a fine-grained personal access token with only the **Copilot Requests** permission and no repository access, and put it in `.vetinari.local/.env` as `COPILOT_GITHUB_TOKEN`. The token goes into the agent's container, so it must not carry repo scopes. `gh auth token` works for a quick local try-out, but that token carries your full `gh` scopes (repo and org access), so a container agent holding it could act on any repository you can. Don't use it for real runs.
- **The org policy.** The organization or enterprise must enable the **Copilot CLI** policy for the account; without it, every run fails at the agent.
- **The model.** The default `auto` lets Copilot pick among the models your org allows. Set `agent.model` to pin one your org enables. `auto` takes no effort setting; to set `agent.effort`, pin a model.
- **The config line**, in `vetinari/config.mts`:

  ```ts
  agent: { provider: "copilot" },
  ```

## Running a macOS-only toolchain

For a project whose toolchain exists only on macOS (Xcode, `xcrun`, the iOS simulator), which no Linux container can run. Set `sandbox: hostSandbox()` (imported from `"vetinari"`) in `vetinari/config.mts` and drop `image`: the agent and gates then run directly on your Mac, in each issue's own worktree, with no container (ADR 0028).

- **No image.** `build` refuses, so prove the gates with `vetinari baseline`.
- **GNU `timeout`.** Every gate runs under it and macOS ships none, so a start refuses until it is on PATH: install GNU coreutils (nix: `coreutils`; Homebrew: `brew install coreutils`, then add its `gnubin` directory to PATH).
- **Unsandboxed, and it says so.** Every start prints an `⚠ unsandboxed` line. The agent runs as you, with your files, your whole environment, your `gh` and ssh logins, and no permission prompts. Only point it at issues you would let a script with your login act on.
- **One issue at a time, unless each run has its own simulator.** By default a campaign runs its issues one after another, because host agents share the Mac's simulators, DerivedData and caches. Other projects on the machine keep their slots.

### Running issues in parallel, each on its own simulator

`hostSandbox({ parallel: 2 })` lets a campaign run two issues at once. Only raise it once every run tests on its own simulator, with its own DerivedData, because the agent runs the tests itself during its turns, not just the gate. Route both through one script the gate calls and the agent is told to use, for example `scripts/test.sh`:

```sh
#!/bin/sh
# One simulator and one DerivedData per worktree, so parallel vetinari runs never collide.
set -eu
sim="myapp-$(basename "$PWD")"
xcrun simctl list devices | grep -q "$sim (" || xcrun simctl create "$sim" "iPad Pro 13-inch (M5)" >/dev/null
exec xcodebuild test -project MyApp.xcodeproj -scheme MyAppTests \
  -destination "platform=iOS Simulator,name=$sim" -derivedDataPath .build/DerivedData -quiet
```

Set the gate to `{ cmd: "scripts/test.sh" }`, and tell the agent in the project's `CLAUDE.md` to run the tests only through it. Each worktree is a separate checkout cut from the base, so commit the script and that line to the base branch before a campaign. The script uses a name like `myapp-agent-42` for one issue's simulator and `myapp-baseline` for `baseline`'s.

**How many.** The limit is CPU, not memory, and it degrades smoothly. On an idle M6 Mac mini (12 cores, 24 GB), with every run on a warm simulator, two, three and four runs at once gave about 1.7×, 2.2× and 2.7× the throughput of one, all green, with memory never below a third free. When builds dominate the gain flattens past three (1.5×, 1.7×, 1.9×), so three is a sound choice on such a machine. What turns runs red is extra load, not the runs themselves: idle booted simulators from other worktrees, or another campaign, slow the timing-sensitive tests until they fail. So keep other simulators shut down. Measure yours on an idle machine by running the script in one, two, three and four warmed worktrees at once, and watch CPU idle (`iostat -c 2 -w 1`), not the load average: a single booting simulator pushes the load average into the hundreds while the CPU is still mostly idle.

**Cleanup.** Simulators outlive their worktrees. Delete the ones whose worktree is gone, from the project's root:

```sh
xcrun simctl list devices | sed -n 's/^ *\(myapp-[^ ]*\) (\([0-9A-F-]*\)).*/\1 \2/p' |
  while read -r name udid; do [ -d ".vetinari.local/worktrees/${name#myapp-}" ] || xcrun simctl delete "$udid"; done
```

## Writing an issue that can run unattended

- Label it `ready-for-agent` only when the body is the whole spec: what to build, how you will know it is done, the edge cases.
- Add one line listing the files it touches, and one for files it creates. If the issues are missing these, run `/fileset` before the campaign: it reads each issue against the tree, proposes the marker, and writes it back after you confirm.

  ```
  Touches: `a.ts`, `b/c.ts`
  Creates: `d.ts`
  ```

  This is what lets the planner keep a wave conflict-free.

- Record dependencies as the tracker's native blocked-by links, not prose.
- Anything the agent notices but does not fix is filed as a new issue, not folded in.

## Package-scoped languages: widen file-sets to the directory

The planner keeps a wave's members file-disjoint by default, and that is its only co-wave guard. (A project can opt out with `fileOverlap: "allow"` in its `config.mts`: waves are then laid out by dependencies alone, `--dry-run` lists each pair of co-wave issues that share a file, and a real collision is retried once at merge before it parks `conflict` — ADR 0025.) In Go — and any language where a directory is one namespace — **file-disjoint is not compile-disjoint**: two tickets that touch *different* files in the *same* package still share one package namespace, so each can add the same package-level identifier. Each goes green alone; merged, they do not compile, and the merged-base gate goes red. Separate agents in separate sandboxes cannot see each other's new helpers.

To make same-package tickets land in separate waves, key each file-set by package. vetinari ships `packageScopedFileSet` beside `defaultFileSet`: it reads the same `Touches:`/`Creates:` marker lines against the same tree, but each key is a directory, so two tickets in one directory collide and the planner serializes them. Wire it into `vetinari/config.mts`:

```ts
import { packageScopedFileSet } from "vetinari";

// ...then in defineConfig({ ... }):
//   fileSet: packageScopedFileSet(),
```

How each cite keys:

- **A `Touches:` cite** keys to the directory of the file it resolves to. An ambiguous one — a name the tree holds under several paths the cite can't narrow to one — keys to the directory of every path it may name, so it collides with tickets in each.
- **A `Creates:` cite with a directory** keys to that directory, matched against the tree's directories by suffix as a `Touches:` cite is: `web/health.go` keys to `internal/web` when that is the only `web` directory, and to every match when several tie (`internal/web` and `cmd/web`). A directory the tree lacks keys as written — a new directory is a new package. So cite a new package by its full path from the repo root: `newpkg/a.go` keys to `newpkg` and `internal/newpkg/a.go` to `internal/newpkg`, and the two do not collide, so two tickets that mean the same new package land in one wave.
- **Cite a `Creates:` with its directory, or `./` for the root.** `./x.go` keys to the root package `.`. A bare `x.go` names no package, so the ticket resolves not confident and the planner halts it as under-specified.
- **A `./` cite** (a rooted cite, `Touches:` or `Creates:`) keys to the exact directory of its path from the root, with no suffix matching: `Touches: ./pkg/a.go` keys to `pkg` only, even with an `internal/pkg/a.go` in the tree, and `Creates: ./a/x.go` keys to `a` even when the tree holds only `src/a`.

Otherwise `confident` is what `defaultFileSet` returns. **The cost is wave count**: keying by package means fewer, larger-grained waves — same-directory tickets now serialize that otherwise ran together. That is the price of never leaving the base red on a duplicate symbol.

## How work leaves the container

The agent can reach only its branch. Everything else goes through the orchestrator on the host:

- **Code** is the branch, `agent/<id>`. Merging it onto the base is the orchestrator's job (step 4 above).
- **Changelog entries** are a fragment the agent commits on its branch, `changelog.d/<issue>.md`. When a wave merges, the orchestrator folds the wave's fragments into `CHANGELOG.md` in one commit. This is what keeps parallel issues from all editing the same file and conflicting on it.
- **Findings** — things the agent noticed but did not fix — are harvested from the session after it goes green and filed by the orchestrator through your tracker seam (`reportFinding`). The container never holds tracker credentials. Filing is deduped and throttled: a finding matching an open issue (`findOpenIssue`), or one already filed this campaign — matched by word similarity, so another agent's rewording still counts — gets a "seen again" comment instead of a new issue — the comment quotes the new wording, so a wrong match still leaves the finding on a related issue — and when one issue is seen again in 3 runs of a campaign you get one notice, "#N seen again in 3 runs — fix the root cause"; findings rated below `findingSeverityFloor` aren't filed; at most `maxFindingsPerRun` new issues are filed per run, most severe first; and the overflow and below-floor findings go into one digest comment on the run's issue. Before triage or filing, every finding's text is scrubbed: each non-empty value in the project's `.env` and `host.env` becomes `[redacted <KEY>]`, and common token shapes (Anthropic, OpenAI, GitHub, Slack and AWS keys, private-key blocks) become `[redacted: <kind>]`; each scrubbed finding logs a `finding-redacted` row with counts, never the secret. Only findings are scrubbed — park questions, stall details, notices and commits are not, and the raw harvest output still lands in the local agent log and the activity log the dashboard reads (neither is ever filed).

## Rules that were paid for

- **Never two runs of one issue.** One branch, one worktree. A review worktree you leave on `agent/<id>` blocks that issue's resume until you remove it. Lock any worktree you keep outside `.vetinari.local/worktrees` with `git worktree lock <path>`: an agent container sees the host's whole `.git`, and a `git worktree prune` run there deletes the entry of every worktree whose path it can't see. A locked entry survives.
- **Share package caches; never share build outputs.** Caches are safe to mount into every container and are the single biggest speed-up. A shared build directory turns parallelism back into lock contention.
- **Keep the gates fast, cheapest first.** List gates from cheapest to most expensive — generate/format, then lint, then tests: the first failing command stops the gate and goes back to the agent, so a lint error found in seconds should not wait behind a full test run. Every second a gate takes is paid on every turn of every agent and again on every merged-base gate, and vetinari tells you when a gate has slowed down (a [slow gate](#where-you-see-things)). Fast usually means:
  - **Throwaway test databases need no durability.** Turn fsync off for them.
  - **Migrate once, copy per test.** Build a migrated test database once per run and copy it for each test instead of migrating per test.
  - **Run tests in parallel, and enforce it.** Add a lint rule that requires it, so new tests do not drift back to running serially.
- **Only `.env` reaches the container.** Anything the host needs but the agent must not see — a bot token, a `GIT_TERMINAL_PROMPT` override — lives in `host.env` or `hostEnv`.
- **Cap containers at the host level.** Gates are CPU-bound and agents share your account's rate limits. A lone project fills the ceiling; contending projects share it, with a floor of one. Mark a project's importance with `containerShare: high | medium | low` in its `config.mts` — that sets its share of the ceiling when projects contend (weights 7:2:1).
- **Waves need disjoint files and no hidden dependencies.** A shared file shows up as a conflict you can see; a dependency the tracker does not know about does not show up at all — the second issue merges green against the pre-change contract.

## What it is not

- Not a merge queue to your remote. It merges locally and never pushes.
- Not a reviewer. Green is the gate; review is yours.
- Not a tracker. It reads issues and, optionally, advances a label when one merges; closing is a human step after verification.
- Not a pair-programming session. The only interaction is a question and an answer.
- Not a scheduler that hides decisions from you. It never guesses a culprit for a red base, never drops an under-specified issue silently, and never un-parks anything on its own.

## What you get, and what it costs

You get throughput without babysitting, a base that is green by construction, and a stopping rule you can trust: if it says done, your tests said so; if it stopped, it tells you exactly why and what to do. You get it across every project on the machine from one phone and one dashboard.

It costs a container image per project, agent tokens per turn, a Telegram bot, and — the real price — issues written well enough that an agent can act on them without asking. Vetinari makes a vague issue _visible_ (it parks, or the planner refuses it); it cannot make it _good_.
