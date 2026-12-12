# Vetinari

The domain glossary: the words vetinari's code, logs, dashboard and docs all
speak, in the settled vocabulary. Every term here appears in the operator's
model ([`docs/user-guide.md`](docs/user-guide.md)) or the design
([`docs/design.md`](docs/design.md)) — those two documents are the source, this
is the index. When two words exist for one concept, the current one is the
heading and the retired one sits under `_Avoid_`.

## Language

### Objects

**Project**:
A repo you run vetinari in. Has a committed [[vetinari]] (config, Dockerfile) and
an ignored [[vetinari-local]] holding this machine's secrets, logs and run state.
Identified by its `origin` repo (`owner/name`), falling back to its declared name
when the repo can't be derived — a repo with no `origin`, a non-GitHub remote, or an
unparseable URL degrades to the name rather than erroring.
_Avoid_: client, target repo, consuming project.

**Issue**:
The unit of work, read from your tracker. Runnable unattended only when its body
says what to build and which files it touches.

**Agent**:
One per [[issue]], sealed in a container on branch `agent/<id>`, committing as it
goes. Ends each turn by saying COMPLETE or BLOCKED-with-a-question; it never
decides "done".

**Gate**:
Your test commands. The orchestrator runs them after every COMPLETE and again on
the merged base; green is the only signal that an issue is done. A red gate
resumes the same agent with the output.

**Slow gate**:
A [[gate]] whose recent green runs take well over its historical median, or that
ran over its budget. Information only — it never changes a verdict.
_Avoid_: regression (that is a test that broke), perf alert.

**Campaign**:
A set of [[issue]]s planned into [[wave]]s and run wave by wave — the unit you
launch, watch and pick back up.
_Avoid_: queue (removed as a mode), campaign-plan (say `campaign --dry-run`).

**Wave**:
The [[issue]]s that run at the same time: no dependency between them, no shared
files. When a wave finishes its greens merge onto the [[base]], the base is gated
as a whole, and the next wave starts from there.
_Avoid_: batch, round.

**Base**:
The branch checked out when a [[campaign]] launched. Merges land on it locally;
pushing is the human's. The next [[wave]] never starts until the base is green.

### Issue states

Five words, one per situation. Waves, campaigns and the project card roll up from
their issues in the order failed > parked > running > completed.

**unstarted**:
In the plan, no [[agent]] yet.
_Avoid_: queued, pending.

**running**:
An [[agent]] is on the [[issue]] — executing, or waiting for a container slot.
The slot-wait is not a separate status. A green that is not yet merged is also
`running` even though no [[agent]] is on it: banked-but-unmerged work waiting for
its [[wave]] to integrate, since [[completed]] is reserved for work on the
[[base]]. What the [[issue]] is doing within `running` is its [[phase]].
_Avoid_: working, in progress.

**parked**:
Held on a human, work preserved, resumable — the one word for every "needs a
human" situation, at the [[issue]], [[wave]], campaign and card level alike. What
differs is the [[park-reason]], which selects the recovery. Durable: shown until a
human resolves it, and announced too — except a `stopped` or `outdated-agent` park,
which is shown but never announced (there is nothing to ask).
_Avoid_: blocked, waiting, quarantined, wave-parked, interrupted (each is
`parked` + a reason).

**failed**:
The red terminal — an [[issue]] whose run ended without a green, or whose green
could not land for a reason other than a [[conflict]]. Which of the two is its
[[failure-cause]], and the cause selects the recovery. Holds its [[wave]] like a
park, but stops the run rather than pausing for an answer. Outranks [[parked]] on
roll-up.
_Avoid_: errored, broken.

**completed**:
The issue's work merged onto the [[base]]. A green that is not yet merged is still
[[running]] — the word for banked work is reserved for work on the base.
_Avoid_: merged, done.

Membership is an orthogonal axis, shown as a badge rather than a state:

**pruned**:
A [[prune]] left the [[issue]] out of the campaign with its unstarted dependents.
Derived at render from the prune event, so it shows in a live and an
[[archived-run]] alike.
_Avoid_: removed, dropped, carved.

**grafted**:
A [[graft]] added the [[issue]] to the running campaign; it waits in a later
[[wave]]. Derived at render and transient — becomes [[running]] on pickup.
_Avoid_: added, appended, injected.

**phase**:
The step an [[issue]] is currently in — `starting`, `coding`, `testing · <cmd>`
(naming the [[gate]] command running now), `filing findings`, `waiting to merge`
(a green awaiting integration), `answered` (an [[answer]] delivered, the live
campaign not yet re-admitted it). A sub-axis of [[running]], never a sixth state:
derived at render from the issue's latest event (nothing stored), orthogonal to
status and never rolled up to a [[wave]] or campaign. It shows on the issue row
and sheet in place of the word `running`; the other four states keep their word
and carry none. A phase where nothing is executing (a wait) stills the dot.
_Avoid_: step, stage, substate as the surface word.

### Failure causes

**Failure cause**:
Why a [[failed]] issue failed, and which recovery it offers — metadata on the
failure, not a status, as a [[park-reason]] is for a park. `run | merge`.

**run** (failure cause):
The run ended without a green: it errored, or its process exited non-zero. A plain
[[redrive]] will not re-run it. Read the run log, then [[prune]] it or redrive with
`--override` for a fresh run.
_Avoid_: agent (the log cannot tell the agent's fault from the environment's).

**merge** (failure cause):
The issue went green, but its green could not land on the [[base]] for a reason
other than a [[conflict]] — a dirty checkout, a held lock. The green is kept. Fix
the checkout, then [[redrive]], which lands it.

### Park reasons

**Park reason**:
Why a [[parked]] issue or wave is held, and which recovery it offers — metadata on
the park, not a status. One enum: `question | stalled | conflict | red-base |
crash | stopped | outdated-agent | cleared`.
_Avoid_: quarantined, interrupted (those were reasons masquerading as statuses).

**Answerable park**:
A [[parked]] hold a human resolves by answering it: `question` and `stalled`.
The answer resumes the issue: in its same session where the agent keeps one,
otherwise in a fresh run that carries the answer.

**Redrive-only park**:
A [[parked]] hold an answer cannot resolve: `conflict`, `red-base`, `crash`,
`stopped`, `outdated-agent` and `cleared`. The human fixes the cause, then [[redrive]] (a
standalone `stopped` or `outdated-agent` run continues with `vetinari run <id>`).
_Avoid_: unanswerable.

**question**:
The [[agent]] asked something only a human can answer. Answer it and the campaign
continues on its own.

**stalled**:
The turn budget was spent, the [[agent]] went quiet, or a COMPLETE changed
nothing. Read the turn log, then answer with guidance or [[prune]].

**conflict**:
A green branch conflicts with the [[base]] at merge, and again after one retry
by its own [[agent]] in the same wave; its branch, worktree and session are kept.
Resolve on the base, then [[redrive]].
_Avoid_: quarantined.

**red-base**:
Every [[issue]] passed alone but the merged [[base]] fails together — no single
culprit is knowable. Fix forward on the base, then [[redrive]].

**crash**:
The run died with no verdict — an [[issue]] mid-run, or a [[campaign]] that died
between [[wave]]s (or before its first) with unrun waves left and no stop recorded. [[redrive]] to
continue.
_Avoid_: interrupted.

**stopped**:
A person stopped the run (SIGINT/SIGTERM, or SIGHUP when its terminal closed) before
it reached a verdict; its work is kept. It cannot be answered: `vetinari run <id>`
continues a standalone run, [[redrive]] continues a campaign.

**outdated-agent**:
The [[agent]] CLI in the project's sandbox is too old for the configured model, so
no run can start until it is updated — an environment fault, not the issue's.
Update it (`vetinari build` for the default Docker image), then [[redrive]].
_Avoid_: stale image (that is an image older than its Dockerfile, a warning only).

**cleared**:
A stopped [[campaign]] whose hold is gone (a [[prune]] removed the issue that was
holding its [[wave]]), with unrun waves left and nothing else wrong. All it needs
is a [[redrive]]. It is never [[idle]]: an unfinished campaign always reads held.
Shown but never announced; there is nothing to ask.
_Avoid_: ready, paused, idle (for an unfinished campaign).

### The six moves

The only things a human does to a [[campaign]].

**Answer**:
Reply to a [[parked]] question; the [[issue]] goes back to work and the campaign
continues by itself. You do not answer and then separately ask it to continue.
Once answered the issue is no longer [[parked]] but [[running]] in the `answered`
[[phase]] — while a live campaign owns its re-admit; with none, it stays parked,
noted as answered, until a [[redrive]].

**Prune**:
Drop an [[issue]] and everything that depends on it from a running campaign. It
takes effect at the next [[wave]] boundary; banked work is never undone and a
pruned issue's branch is kept.
_Avoid_: carve, remove, cancel, drop (as the noun).

**Graft**:
Add [[issue]]s to a running campaign. Each lands in the earliest unstarted
[[wave]] after its blockers whose members touch none of its files; the wave in
flight is never touched.
_Avoid_: extend, add (as the noun), append, inject.

**Fix forward**:
Repair the [[base]] by hand — resolve a [[conflict]] or a [[red-base]] — then
[[redrive]].

**Redrive**:
Pick an unfinished [[campaign]] back up where it stopped: reconcile the log, then
continue. Never redoes merged work, lands green-but-unmerged work rather than
re-running it, and re-gates merged work a crash left unproven. Resume is one path through it, not a synonym.
_Avoid_: restart, recover, re-run, resume (as the umbrella).

**Stop**:
Pause a running [[campaign]]: the [[wave]] in flight finishes (or, with `--now`,
its runs stop at once and keep their work), and a [[redrive]] resumes it. A
stopped campaign is [[parked]] with reason [[stopped]].
_Avoid_: kill, abort, cancel, halt.

### Roll-ups

Wave, campaign and card states are derived from their issues, one fold per level.

**failed** (roll-up):
A [[wave]], campaign or card carrying at least one [[failed]] issue — the red
"something broke" state. Outranks [[parked]]; each failed issue's
[[failure-cause]] gives its recovery.
_Avoid_: halted, errored.

**idle**:
A card with no campaign that is running, [[parked]] or [[failed]] — no plan, or a
cleanly [[completed]] run folded away.
_Avoid_: done, empty, inactive.

### Planning

**File-set resolver** (`fileSet`):
A project config function, `fileSet(ticket) → { files, confident }`, naming the
files an [[issue]] touches (as repo paths, or a [[bare key]] where a cite names
no one path; the default reads the `Touches:`/`Creates:` line) so co-[[wave]]
issues stay file-disjoint.
_Avoid_: file matcher, crossover detector.

**Bare key** (`*/<name>`):
A file key that names a file only by its name, because its cite could not be
pinned to one path. It stands for that name in any directory, so it collides with
every file of that name. A file at the repository root is a path, not a bare key.
_Avoid_: bare basename, ambiguous key.

**Rooted cite**:
A cite that starts with `./`, naming one path from the repository root; it
matches only that exact path.
_Avoid_: anchored cite, pinned cite, root-relative cite, absolute cite.

**Waived file** (`waivedFiles`):
A file named in the project's `waivedFiles` config that co-[[wave]] issues may
both edit — a large, sectioned doc most issues update. Issues still cite it on
`Touches:`; the planner leaves it out of its collision checks and names it in the
plan, and integration catches the rare real conflict.
_Avoid_: shared file, exempt file, ignored file.

**File overlap** (`fileOverlap`):
The project's rule for co-[[wave]] issues whose file keys collide (ADR 0025).
`"strict"`, the default, keeps every wave **file-disjoint**: two issues that share
a file never run in the same wave. `"allow"` layers waves by dependencies alone,
lists each overlap in the plan, and leaves a real collision to the merge-time
retry — a second collision parks [[conflict]].
_Avoid_: loose mode, optimistic locking.

**Under-specified ticket**:
An [[issue]] whose file-set resolves `confident: false` — cites nothing, or cites
what the tree lacks. The planner never schedules it silently: it halts and asks to
[[prune]] it out or fix the issue.
_Avoid_: unresolved ticket, ambiguous ticket.

**Replan**:
Recompute the remaining waves of a running campaign from the current config and
tracker — `vetinari replan`, after a fixed file marker or a new [[waived file]].
Only unstarted [[wave]]s move; every wave that has started keeps its number. It
never adds or removes an [[issue]] — that is [[graft]] and [[prune]].
_Avoid_: re-layer, reshuffle.

### Project layout & configuration

**Install**:
The one vetinari checkout a machine runs, shared by every [[project]] on it. A
project has no install of its own; its [[vetinari]] config imports from the install.
_Avoid_: package, dependency, global install, runtime, the checkout (when meaning the role).

**`vetinari/`**:
The project's committed vetinari configuration — config module, `Dockerfile`,
prompt overrides — versioned in the project's own repo.
_Avoid_: config folder, config dir.

**`.vetinari.local/`**:
The project's ignored, machine-local area: credentials (`.env`, `host.env`), run
logs, and run state (`parked/`). Never committed.
_Avoid_: state dir, work dir, `.sandcastle/`.

**Container gate** (`.env`):
The one file in [[vetinari-local]] that crosses into the [[agent]] container —
only the agent provider's credential. A secret the agent must not see never goes
here. Under the [[host-sandbox]] nothing is withheld: the agent sees the whole host.
_Avoid_: container boundary, sandbox env, container config.

**Host sandbox** (`hostSandbox()`):
The opt-in `sandbox` provider that runs an [[issue]]'s [[agent]] and [[gate]]s
directly on the host, in its own worktree, with no container — for toolchains only
macOS has. Its [[campaign]]s run one issue at a time unless `parallel` raises it.
_Avoid_: local sandbox (the test-only adapter), no-sandbox, native mode.

**`host.env`**:
The project's host-only secrets the container must never get — its Telegram bot
token and chat. Read by the [[gateway]], never injected into a container.
_Avoid_: orchestrator.env.

**`hostEnv`**:
A committed, non-secret map in [[vetinari]] applied to the orchestrator process
only (e.g. a `GIT_TERMINAL_PROMPT` override). A secret the host needs goes in
[[host.env]], never here.

### Host & concurrency

**Gateway**:
The single host daemon that fronts every [[project]] at once — a dumb router
holding no project config or secrets. The sole Telegram consumer: it routes each
project's outbound notices and routes replies back to the [[parked]] issue that
asked.
_Avoid_: dispatch, attend, dispatcher, poller.

**Max concurrent containers** (`MAX_CONCURRENT_CONTAINERS`):
The ceiling on [[agent]] containers the machine allows across every project at
once — a host property, never a project's config. Unset resolves to a
machine-derived default, never unbounded.
_Avoid_: QUEUE_SLOTS, host slot budget, global slots, concurrency cap.

**Container share** (`containerShare`):
A tier — `high`, `medium` (default) or `low` — a project declares in [[vetinari]],
setting its cut of [[max-concurrent-containers]] when projects contend: a weighted
share with a floor of one, never preemptive, never starving.
_Avoid_: hostWeight, project weight, priority, rank.

**Lease**:
The host-level file every run reads and writes directly to honour
[[max-concurrent-containers]] — recording what each run holds and its share, and
reclaimed from a dead holder on contention. Not the [[gateway]], which never
allocates.
_Avoid_: semaphore, lock, allocator.

### Communications

**Message category**:
The kind of an outbound notice, used to route it: **question** (the only
interactive kind), **success**, **failure**, **progress**, **finding**. A routing
rule may target a whole category or a specific event under it
(`progress:wave-start`).
_Avoid_: message type, event kind.

**Interactive** (of a notice):
Expects a reply routed back — only **question** is. Every other category is
fire-and-forget.

**Bot connection**:
A [[project]]'s one Telegram bot and the chat it speaks in by default — the token
and chat id in its [[host.env]], read live by the [[gateway]]. One bot per
project: a project has exactly one, or none (and then the gateway skips it).
_Avoid_: telegram config, bot creds, the project's telegram.

**Destination**:
A named place on the project's [[bot connection]] — a chat, optionally a forum
thread under it — that a [[message-category]] routes to. It names no bot and
carries no secret; it only picks _where_ on that one bot a message lands.
_Avoid_: channel, target, route.

**Routing rule** (`notify`):
A project's declaration, in [[vetinari]], of which [[message-category]] goes to
which [[destination]]. The [[gateway]] enforces it; the project owns it.

**Outbound record** (outbox):
A category-tagged message a run writes into [[vetinari-local]] instead of sending
to Telegram itself. The [[gateway]] drains the outbox and routes each record per
the notify map.
_Avoid_: message queue, mailbox.

**Answer source**:
The channel an [[answer]] came in through: **cli** (`vetinari answer` typed by
hand), **ui** (the dashboard), or **telegram** (a reply the [[gateway]] routed
back). It is recorded in the log with the answer; it never changes what the
answer does.
_Avoid_: answer channel, reply origin.

### Runs

**Run**:
One invocation of `run` or `campaign` — the unit whose event log the dashboard
reads. A [[project]] has one live run at a time; finishing it archives that log.
_Avoid_: session, job.

**Archived run**:
A completed run whose event log was moved to `logs/archive/` (kept, never deleted)
so a finished run stops reading as current.
_Avoid_: past run, old log.

**Campaign name**:
An optional human label for a run, passed as `campaign --name` and recorded on
`campaign-start`, so the dashboard and the [[archived-run]] list say what a run was
for. Absent, a run falls back to its timestamp.
_Avoid_: run title.

**Admission**:
How a [[wave]] member enters its wave's drain, decided from the campaign's state:
`fresh` (run from the start), `resumed` (continue its recorded session), `banked`
(its green is already won, so it lands without running), `held` (it stays
[[parked]] on a human) or `refused` (it [[failed]] with no green to land, so a
[[redrive]] won't run it: [[prune]] it, or redrive with `--override` to run it
`fresh`). A re-admit is a `held` member admitted again once answered.
_Avoid_: move (the human's six moves), entry.

### Changelog

**Fragment**:
A `.md` file in `changelog.d/` with at least one `section: <label>` line starting at
column 0 — an indented `section:` (a README's code-block example) is not a header.
A collect folds only fragments that contribute a bullet, and deletes only those. Every
other file is left in place: a **near-miss** — bullets with no `section:` header, or a
`section:` header with no bullets — is named in the collect's output; anything else
(a prose README) is left alone silently.
_Avoid_: entry file, changelog note.

### CLI outcomes

**Refusal**:
A deliberate "no" from a command — the CLI understood the request and is declining it
on purpose, because of the operator's input or state — whose message names the fix.
"not a git repository", an unknown mode, a missing required argument, a project
qualifier that names another project. A refusal is delivered as its message **alone on
stderr** with **exit 4**, never a stack trace (the `Refusal` type and the process-wide
handler in `refusal.ts`). Distinct from a **defect** and a **no-op** below.
_Avoid_: error, crash, failure.

**Defect**:
A broken invariant — a "can't happen" — not caused by the operator and with no fix the
operator can apply. A defect keeps its stack trace and exits 1, so a bug is never
disguised as a [[refusal]]. The default: a `throw` is a defect unless it is a refusal.
_Avoid_: refusal (a defect is not one).

**No-op**:
A request that is already satisfied, or that someone else will carry out — "#42 is not
parked — nothing to answer", "the live campaign will pick up the work; redrive refused".
A no-op reports on **stdout** and exits **0** (design §7's idempotent answer); it is not
a [[refusal]], even when its wording contains the word "refused".
_Avoid_: refusal, failure.

### Verification

**Proving ground**:
A small separate [[project]], with its own repo and tracker, that exists only to run
scenario [[issue]]s through vetinari's real stack: the sandbox, the agent image, the
real agent CLI and model, the tracker and the [[gateway]].
_Avoid_: test repo, sandbox repo, demo (that is the dashboard fixture).

**Boundary check**:
One [[campaign]] of the [[proving-ground]]'s scenarios, checked against each scenario's
expected outcome. It verifies only what the in-process scenario tests can't: the
container, agent and tracker boundary. It is run when that boundary changes (a
sandcastle sync, the agent image, vetinari's agent, sandbox or tracker wiring), not
for every change.
_Avoid_: smoke test, canary, e2e test (that is the in-process scenario suite).
