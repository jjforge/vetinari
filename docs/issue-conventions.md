# Issue conventions

Reference for filing, labeling, structuring, and closing issues on `jjforge/vetinari`. The always-true rules — issues are the single source of truth, file freely, no numbers in current-truth docs — live in [`CLAUDE.md`](../CLAUDE.md); this is the vocabulary and the commands.

## Axes — type is a native issue type; every other axis is a label; the title is plain

Titles are plain and descriptive, with **no bracketed prefix** — a prefix cannot be filtered, counted, or corrected by a query, and it rots without anything failing.

| Axis | Encoded as |
| --- | --- |
| **Type (nature)** | native GitHub **issue type**, exactly one: `Epic` (a container — holds no work of its own, closes when its sub-issues do), `Bug` (something is broken), `Task` (every other deliberate piece of work). There is no Documentation or Feature type — a doc change is a `Task` labelled `documentation`; a feature is a `Task`. |
| Priority | label, exactly one of `P0` (critical), `P1` (high — blocking), `P2` (medium), `P3` (low) — applies to **all** work (severity on a bug, priority on planned work). |
| Readiness | label — `ready-for-agent` (fully specified, runnable AFK), `ready-for-human`, `needs-info`, and `needs-triage` (the default until you are certain it is `ready-for-agent`). The `/check-brief` skill reads a brief against the code before it gets `ready-for-agent`. |
| Area | label — `orchestrator`, `gateway`, `comms`, `dashboard`, `layout`, `launcher`. |
| Lifecycle | `known-red` (a check already failing at baseline), `pending-verify` (merged on branch, awaiting a local end-to-end validation — see Closing). |
| Shape / decision | `duplicate`, `wont-fix`. |

`known-red` and `pending-verify` are **label queries, never a list in a doc** (a doc list goes stale): `gh issue list --label known-red`, `gh issue list --label pending-verify`. Bugs additionally carry reproduction steps and any workaround in the body.

Type is set via the **API**, not a label: `gh api --method PATCH repos/jjforge/vetinari/issues/<n> -f type=Bug`.

## Hierarchy & dependencies

- **Epic → issue.** An epic is typed `Epic` (or holds native sub-issues), owns no work of its own, and closes when its children do. A large childless issue is not an epic however big it is — it is _unspecced_ work; give it `needs-triage` and let `/grill-with-docs → /to-spec → /to-tickets` produce the children.
- **Dependencies are native.** Use GitHub's `blocked_by` dependencies, not prose in a body — a ticket is grabbable once all its blockers are closed: `gh api -X POST repos/jjforge/vetinari/issues/<n>/dependencies/blocked_by -F issue_id=<blocker-id>`.
- The `/triage-placement` skill places an issue under its epic and wires these edges.

## Declaring a ticket's file-set

The planner keeps co-wave tickets file-disjoint so a wave never collides at integration ([`campaigns.md`](campaigns.md)), and it reads which files a ticket touches from a marker line in the title or body — or, when those carry none, from the marker lines in its comments (comment prose is never read). The full rules — where the marker is read, its syntax, and how to check a ticket with `campaign --dry-run` — are the consumer-facing [ticket contract](ticket-contract.md); this section is the vetinari-specific guidance on top of it. Give every `ready-for-agent` ticket an explicit marker **line** — start a line with `Touches:` or `Files:` and list the files it touches, each in backticks:

```
Touches (existing files): `fileset.ts`, `src/cli.mts`
```

Only that line is read, so naming other filenames in the prose (an env file, a config, a spec link) is harmless. Each cite resolves to a real file by matching the tail of its path against the tree, so cite a file however you like — a bare `fileset.ts` and a full `src/fileset.ts` both find the one file. When a bare filename is genuinely ambiguous — the tree holds several files of that name and the cite carries nothing to narrow it — the ticket stays confident and that cite simply collides with any file of that name (it cannot be pinned to one). A ticket with no marker line falls back to a whole-body scan and is far likelier to resolve as under-specified — so the planner halts on it; the marker line is what makes a ticket schedulable AFK. **The one exception:** a selection that resolves to a single issue has no co-wave to collide with, so the file-set check is *skipped* as vacuous — `campaign <id>` runs a lone issue with no marker line (the provenance names the skipped check). The marker still earns its keep the moment the ticket rides in a real wave beside others.

**Doc files the change updates belong on `Touches:` too.** A README or `docs/*` file the change must update — because it documents the flag, command, config field or behaviour being changed — goes on the `Touches:` line like any source file. The planner schedules co-wave tickets by the marker alone, so two tickets that both edit the same doc but neither marks it collide at merge. A large, sectioned doc that most tickets update may be waived in the project's config (`waivedFiles`), so tickets sharing only it can share a wave — tickets still cite it on `Touches:`.

**A command or flag change lists the CLI files on `Touches:`.** A ticket that adds, removes or renames a command or flag, or changes its `--help` text, lists `src/help.ts` — the `MODES` table there is the one source for `--help` — and `docs/reference.md` too whenever the change touches `MODES`, because the reference's modes block is generated from `MODES` (`npm run gen-reference`) and the help tests fail when the two differ; a change only to the help footer leaves the reference alone. It also lists `src/cli-dispatch.ts` for a post-config command (one `parseArgs` parses and `dispatch` runs); `src/cli-dispatch.ts` and `src/cli-host.ts` for a host-level command (`parseArgs` parses it and `dispatchHost` runs it before the config load); or `src/cli.mts` for a host-level command still handled inline in the entry point, or when the change hands a new dependency to `dispatch` through `DispatchDeps` or to `dispatchHost` through `defaultHostDeps`. These files are forced by the code, not by taste, and the planner schedules by the marker alone — so two co-wave tickets that both edit `src/help.ts` but neither marks it collide at merge.

**Files the ticket _creates_ go on a `Creates:` line** — a peer of `Touches:`/`Files:` — because a new file is legitimately absent from the tree, and a `Touches:` cite that the tree lacks is treated as a stale or typo'd note (it forbids confidence). `Creates:` cites are counted for wave-disjointness like any other, but are exempt from that tree-presence check:

```
Creates (new files): `event-log.ts`, `event-log.test.ts`
```

A tracer-bullet ticket whose whole job is to add a new module carries only a `Creates:` line; a ticket that both edits existing files and adds new ones carries both a `Touches:` and a `Creates:` line. Without this, a new-file-only ticket cites basenames the tree does not have yet and resolves under-specified, so the planner cannot schedule it.

## Closing — merge → `pending-verify` → close

A merge is **not** a close (and a plain `git merge` never auto-closes anyway). When work lands on a branch, label it **`pending-verify`**; close it only after a **local end-to-end validation** — driving the change on a local run/stack is enough, it need not reach a remote or production. Then `gh issue close <n> -c "…"` and the label drops with it. An epic closes when its last child closes.

The orchestrator applies the **first hop automatically** when the config wires an `onIssueMerged` handler (the `githubTracker()` preset wires one for GitHub, built from `githubMarkPendingVerify()`): once a campaign wave merges an issue's green locally and the merged-base gate passes, that issue is relabelled `ready-for-agent` → `pending-verify` — best-effort, so an offline write never fails the run. Closing stays the separate, human/verify step above. With no handler configured the orchestrator labels nothing and this stays a manual step. The `/verify-pending` skill runs the second hop: it checks each `pending-verify` issue on the base and closes the resolved ones.

**Wont-fix is a close with a reason:** the `wont-fix` label plus a comment giving the rationale, so the decision is a durable record and is not re-filed or re-argued.
