/**
 * The single source of truth for the CLI's public mode list. `--help` (the
 * usage `dispatchHost` prints, in `cli-host.ts`) is rendered from `MODES` by `renderUsage`, and
 * `docs/reference.md`'s "CLI modes" table is generated from the same list by
 * `npm run gen-reference` — with a doc test (`help.test.ts`) pinning the on-disk
 * table to `renderModesReference()`, so `--help` and the reference can no longer
 * drift apart (design §13.3). Add, remove or rename a mode here, regenerate, and
 * both surfaces move together, or the gate fails.
 *
 * Each entry is one row: `signature` is the exact invocation shown as the mode's
 * heading and — verbatim — the reference table's first column; `blurb` is the
 * gloss `--help` prints under it and the reference table's second column.
 */
export interface Mode {
  /** The exact invocation, e.g. `campaign --dry-run`. */
  signature: string;
  /** The one-line-ish gloss `--help` renders; word-wrapped by `renderUsage`. */
  blurb: string;
}

export const MODES: Mode[] = [
  {
    signature: "build [--no-baseline]",
    blurb:
      "build the agent image (cfg.image from vetinari/Dockerfile, neither repeated on the CLI) by running `docker build` directly — passing the host uid/gid as AGENT_UID/AGENT_GID build args — then run baseline on success. --no-baseline builds only. A build or baseline failure exits non-zero with docker's output shown. Needs no .sandcastle/",
  },
  {
    signature: "baseline",
    blurb: "prove the image runs every gate green — no agent, no cost",
  },
  {
    signature: "run <task> [--agent <name>] [--model <m>] [--effort <e>]",
    blurb:
      "the TDD loop: agent turn → gate → resume on red. Banks its commits on agent/<task> and MERGES NOTHING — integration (the merge onto the base and the merged-base gate) is the campaign's, so a green run leaves work on its branch, not on the base; `campaign <task>` is the one-issue campaign that lands it. --agent picks the provider (claude | pi | codex | copilot, default claude or cfg.agent.provider; cursor | opencode are experimental — non-resumable, so a parked question needs postComment to be answered); --model/--effort override that provider's defaults, effort in the provider's own vocabulary. A bad provider/effort or missing provider credentials fails fast before the container (ADR 0016). --json streams the raw event log to stdout for tooling; without it the terminal shows human-readable lines only and no JSON reaches stdout (design §11)",
  },
  {
    signature:
      'campaign [--dry-run] [--override] [--supersede] [--include-merged] [--name "…"] [--auto-prune] [--agent <name>] <ids-or-labels…>',
    blurb:
      "select issues, plan them into dependency-ordered file-disjoint waves, then run them (run a wave, merge greens → gate base → next). A numeric token is an issue id; a NON-numeric token is a label expanded to the open issues carrying it (needs a listByLabel resolver — githubIssuesByLabel(repo) — else a label fails fast). --dry-run plans only, printing the wave plan + provenance (closing with a lower bound on the wave count — the longer of the dependency chain and the largest group of tickets sharing one file, naming which sets it — and the most-shared files: each cited by at least a quarter of the scheduled tickets, with its count; a live campaign prints the same plan before it runs) + suggested --name, an estimate of the base-gate time the plan will spend (its wave count × the median past merged-base gate, naming the median and how many it was taken over — or that there is no history yet), then each selected ticket's resolved file-set and `confident` verdict (even when the plan refuses), and running nothing. --override skips the planner and runs each positional as one literal wave (labels inside still expand). Planning skips — and names in the plan — any selected issue whose campaign merge commit (`campaign: merge agent/<id>`) is already on the base, since its label may not have caught up; --include-merged plans it anyway (a reopened issue). A fresh campaign refuses while the last one is parked on a red merged base, naming the wave and pointing at `vetinari redrive`; --supersede archives that park and starts fresh. --on-underspecified=drop|fail pre-decides the planner's not-confident halt for non-interactive runs. --name labels the run; --agent (with --model/--effort) selects the provider for the whole campaign and every child wave (claude | pi | codex | copilot; cursor | opencode experimental; ADR 0016). If a merge conflict parks an issue whose dependents sit in later waves the campaign pauses for a human by default; --auto-prune prunes the stranded closure and runs on (ADR 0013). The terminal shows human-readable lines — the plan, per-wave progress with each closed wave's time split (agent · branch gates · integration + base gate · post-merge, `—` for a phase the log cannot show), the one-line stop reason and the exact recovery command, and at the end the total merged-base gate time and count; --json streams the raw event log to stdout for tooling instead, and without it no JSON reaches stdout (design §11)",
  },
  {
    signature: "redrive",
    blurb:
      "pick an unfinished campaign back up on the current base — the umbrella verb (ADR 0020): reconstructs the plan from the event log and re-enters the first wave that did not close, reconciling it before running (design §7) — a green-but-unmerged member is integrated without a rerun; an answered park re-runs, consuming the answer in its record; a park whose record is gone (a crash) also re-runs, resuming its recorded session where it can and otherwise running fresh; an unresolved park re-parks the wave; and a failed member stops the campaign as failed again unless --override re-runs it. Redoes no already-merged issue. Takes no issue args; use it after a prune, graft, fix-forward, crash, failure, or stop — after a stop it lands the stopped wave's banked greens without a rerun and re-runs the members a `--now` stop interrupted. Nothing left to run reports so and exits clean (`campaign --resume` is a one-release alias). --json streams the raw event log to stdout for tooling; without it the terminal shows human-readable lines only (design §11)",
  },
  {
    signature: "stop [--now]",
    blurb:
      "stop this project's running campaign. By default it stops gracefully: the wave in flight finishes — its members run to their verdicts, then integration, the merged-base gate, the changelog fold and the labels run as normal — and the campaign parks `stopped` before the next wave and exits 2. --now stops it at once: every run in flight stops and parks itself `stopped`, keeping its branch and worktree (a run killed before it can park itself is parked `stopped` by the campaign; a run that already reached a verdict keeps it), and the wave skips integration. Ctrl-C on the campaign is a graceful stop, a second Ctrl-C (or closing its terminal) is --now. A second `stop` while one is pending says so and sends nothing. `vetinari redrive` resumes it. Refuses when no campaign is running for the project",
  },
  {
    signature: "prune [<project>] <issue>",
    blurb:
      "prune <issue> + everything blocked by it from the RUNNING campaign: appends a prune event the loop honors at the next wave boundary (the in-flight wave finishes; only future waves shrink). Leads with what it acts on — the project, the derived owner/repo and the issue title (`vetinari · owner/repo#42 — \"…\"`). Banked work stays — a merged/green member is kept, only parked/not-yet-started ones leave — except the target itself when a merge conflict parked it: it leaves too, its branch kept unless --purge. While the campaign is live, the in-flight wave's not-yet-started members stay too (that wave finishes as-is, so they still run) and are reported as still running in that wave, not dropped. A dropped member's parked record is cleared as it leaves (the record only NAMES the work — its branch, worktree and session survive, so it stays resumable); --purge is the rare true-drop that additionally deletes each dropped member's branch + worktree, disclosing per member the branch, its commit count not reachable from the base, and the worktree path before acting (--purge --dry-run previews exactly that, deleting nothing). An optional <project> qualifier (the spelling the gateway accepts) asserts which project you mean and refuses if it names a different one or the repo identity can't be derived — it never dispatches across projects. Needs a running campaign (--dry-run to only preview).",
  },
  {
    signature: "graft [<project>] <ids…>",
    blurb:
      "add issues to a RUNNING (or paused/parked/redrivable) campaign — the additive mirror of prune (ADR 0014): appends a graft event the loop honors at the next wave boundary. Leads with what it acts on — the project, the derived owner/repo and each id's title — so an id from the wrong repo is recognizable. The in-flight wave finishes untouched; the added issues re-layer into future waves (after their blockers, file-disjoint), leaving already-planned waves stable. Rejected whole — naming the offenders — if any id is malformed (not an issue id), unknown/closed, or already in the campaign. An optional <project> qualifier asserts which project you mean and refuses if it names a different one or the repo identity can't be derived. Needs a campaign that has not finished (--dry-run to only print the resulting placement).",
  },
  {
    signature: "replan [--dry-run]",
    blurb:
      "recompute the remaining waves of a RUNNING (or paused/parked/stopped) campaign from the current config and tracker (ADR 0022) — e.g. after a `fileSet` fix or a new `waivedFiles` entry — without stopping and relaunching. Only unstarted waves are re-planned: every wave that has started (completed, in flight, parked or failed) keeps its number, and the new waves number after them. Reads each unstarted issue's current file marker and blockers (a blocker that has started in the campaign counts as satisfied), places them after their blockers and file-disjoint, and appends a replan event the loop honors at the next wave boundary (or the next `redrive`). Never adds or removes an issue — that is `graft` and `prune`. Refused whole, logging nothing, if any unstarted issue has no confident file set or an open blocker outside the campaign (naming each, with the `graft`/`prune` that fixes it), or a blocker cycle among them, or if the campaign changed while re-planning. Prints the current and new remaining waves and every issue whose wave changed; an unchanged result prints `plan unchanged` and logs nothing. Needs a campaign that has not finished (--dry-run to only print both plans).",
  },
  {
    signature: "init [--dry-run]",
    blurb:
      "scaffold a NEW project onto the layout: create the committed vetinari/ (a config + a Dockerfile template), the excluded .vetinari.local/, and add .vetinari.local/ to .gitignore. The config spreads `...githubTracker()` when the project's origin is on github.com (git@github.com: or https://github.com/ — not an SSH host alias or GitHub Enterprise), and is otherwise a defineConfig skeleton with TODO stubs. With the githubTracker() config it also checks for the GitHub labels that preset relies on (ready-for-agent, pending-verify, needs-triage): on a terminal it reads the repo's labels with gh and offers to create any missing ones (or prints the `gh label create` commands if you decline or gh can't read them); off a terminal, or with --dry-run, it makes no gh call and prints the commands. Idempotent and non-clobbering — an existing vetinari/ config is never overwritten (--dry-run to print the plan, including which config and why, and write nothing). Installs and vendors nothing",
  },
  {
    signature: "install [--dir <d>] [--force] [--dry-run]",
    blurb:
      "put the CLI on PATH for every project on this host: write a `vetinari` wrapper script to --dir (default ~/.local/bin) that runs this checkout's cli with PATH's node and the absolute tsx loader — no npx, so it works in a project with no node_modules. Idempotent: a wrapper it wrote before is rewritten; any other file there refuses unless --force. Installs even when the dir is off PATH, then prints the profile line that adds it. Re-run after moving the checkout (a node upgrade needs none; --dry-run to print the wrapper and write nothing)",
  },
  {
    signature: "migrate [--dry-run]",
    blurb:
      "move this project onto the vetinari/ + .vetinari.local/ layout: config → vetinari/, old .sandcastle/ state → .vetinari.local/, .gitignore updated, and the host-side orchestrator.env renamed to host.env. A one-time layout move — it carries no other rename shims (--dry-run to print the plan and change nothing)",
  },
  {
    signature: 'changelog collect [--title "…"]',
    blurb:
      "fold this repo's changelog.d/*.md fragments into CHANGELOG.md under today's milestone (append to the top milestone only if it is a milestone of the same title dated today, otherwise start a new one above it, so a release milestone is never added to; a milestone's intro text is kept), then delete the consumed fragments. What the orchestrator runs per wave at merge; a human may run it directly. --title names the milestone to fold into, or to start (default: \"Collected changes\")",
  },
  {
    signature: "tidy [--apply] [--all]",
    blurb:
      "reconcile the drift a by-hand fix-forward or merge leaks (ADR 0013): fold orphaned changelog.d/ fragments whose issue is merged, GC agent/<id> branches + worktrees that are PROVABLY reachable from the base, and clear parked records for issues now merged. Never touches an unmerged, parked, or conflicted branch. Dry-run by default (prints what it would do); --apply acts. --all sweeps every registered project, not just this one, and drops duplicate-projectRoot registry pointers (keeping the canonical .vetinari.local one)",
  },
  {
    signature: "answer <task> <text>",
    blurb: "resume a parked task with a human answer",
  },
  {
    signature: "gateway",
    blurb:
      "the host daemon fronting every registered project: the sole Telegram consumer and sender — announces parked questions, routes replies to the right project+task, and resumes them concurrently via the shared install. Also recognizes `prune <issue>` (and `prune <project> <issue>` when several campaigns run on one bot): previews the closure and prunes the resolved project on a `yes` reply to the preview",
  },
  {
    signature: "gateway install [--dry-run]",
    blurb:
      "write the host-level systemd unit for THIS install to ~/.config/systemd/user/vetinari-gateway.service, with a fully absolute node + tsx-loader + cli ExecStart — no bash -lc, env, npx, or PATH dependency, so it starts under systemd's clean environment (fixes the nvm/fnm/mise/asdf crash-loop). Re-run after a node/tsx upgrade (--dry-run to print the unit and write nothing). On macOS it writes a launchd LaunchAgent instead, ~/Library/LaunchAgents/vetinari-gateway.plist — the same absolute command, started at login and kept alive, carrying this shell's PATH and gateway settings (VETINARI_STATUS_ALLOWED_HOSTS, the dashboard bind/port, MAX_CONCURRENT_CONTAINERS), logging to ~/Library/Logs/vetinari-gateway.log",
  },
  {
    signature: "gateway status",
    blurb:
      "show whether the host gateway service is running — wraps `systemctl --user status vetinari-gateway --no-pager` and propagates its exit code. A missing/uninstalled service (or absent systemctl) points you at `gateway install` rather than a raw failure. On macOS it wraps `launchctl print gui/<uid>/vetinari-gateway`",
  },
  {
    signature: "gateway start",
    blurb:
      "start the host gateway service — `systemctl --user start vetinari-gateway` (the unit `gateway install` wrote); on macOS `launchctl bootstrap` of the LaunchAgent",
  },
  {
    signature: "gateway stop",
    blurb:
      "stop the host gateway service — `systemctl --user stop vetinari-gateway`; on macOS `launchctl bootout`, which unloads the agent until the next `gateway start` or login",
  },
  {
    signature: "gateway restart",
    blurb:
      "restart the host gateway service so it serves the current code (tsx compiles at startup, so a restart is how merged changes go live) — `systemctl --user restart vetinari-gateway`, then reports is-active; on macOS `launchctl kickstart -k`",
  },
  {
    signature: "host log [-n <count>] [--tail] [--json]",
    blurb:
      'read the persistent host log (<gatewayConfigDir>/logs/host.jsonl) at the terminal — the host/gateway diagnostics that land nowhere a per-project feed shows. Prints the most recent events newest-first, one human-readable line each; -n bounds the window (default 50). --json passes the raw JSONL through untouched (for jq/grep); --tail (or -f) follows live, printing new events as they append. Reads the file directly, so no daemon need be running — a missing host.jsonl prints "no host log yet" and exits clean',
  },
  {
    signature: "parked",
    blurb:
      "list parked tasks and their questions. When the campaign has stopped (no campaign process is running), it says so first: for a parked campaign, its reason, the wave that holds it, the move that resumes it, the issues holding it and the stop's detail; for a failed campaign, the wave it failed at, then each failed issue with its failure cause (`run` or `merge`), its error line and the move that recovers it",
  },
  {
    signature: "clear",
    blurb:
      "archive the run log (parked records are kept), resetting the dashboard/status line to idle (automatic on clean campaign completion; this forces it now)",
  },
  {
    signature: "status [--port <port>] [--host <host>]",
    blurb:
      "one dashboard over the host registry: campaign/wave and parked status for every registered project, a dropdown to switch between them (a single project is one entry). Reads the registry, so no gateway daemon is required",
  },
  {
    signature: "registry remove <name>",
    blurb:
      "remove one project's pointer from the host registry, so the dashboard stops listing it (the explicit counterpart to the auto-register every run performs — not container slots). A name that is not registered is a clean no-op",
  },
  {
    signature: "statusline",
    blurb: "one compact line for the Claude Code status bar (reads Claude Code's JSON on stdin; wire into settings.json)",
  },
  {
    signature: 'statusline install [--run-command "<cmd>"] [--dry-run]',
    blurb:
      "wire the status line into the project's committed .claude/settings.json. A status line already configured there is kept as line 1 with the 🏰 campaign line added under it (never replaced). Idempotent. --run-command sets how the CLI is invoked (default: vetinari statusline — the wrapper `vetinari install` puts on PATH, the same on every machine)",
  },
  {
    signature: "statusline uninstall [--dry-run]",
    blurb: "remove it, restoring whatever status line it wrapped",
  },
  {
    signature: "tg-test",
    blurb: "prove the Telegram round-trip",
  },
  {
    signature: "tg-connect [--token <t>] [--chat <c>] [--no-verify] [--force]",
    blurb:
      "collect this project's Telegram bot connection — its bot token and default chat — into its own .vetinari.local/host.env (host-side, never the container gate; ADR 0002/0011). On a terminal with no flags it prompts for the two values; --token/--chat supply them for a scripted run and then it never prompts (non-interactively, a missing value exits non-zero naming it). Before writing it sends one message to verify the token and chat; on failure nothing is written (a terminal re-prompts, non-interactive exits non-zero) — --no-verify skips the send. A host.env that already carries a connection is left alone unless you confirm (terminal) or pass --force; re-running is safe and other keys in the file are preserved. `init` offers this same step after its scaffold",
  },
];

/**
 * Marker comments bracketing the generated modes table inside `docs/reference.md`.
 * `scripts/gen-reference.ts` rewrites the region between them from `MODES`, and
 * `help.test.ts` pins the region on disk to `renderModesReference()` — so the
 * reference's mode list is generated, never hand-kept, and the drift test that
 * once guarded the README "## Modes" table now guards this section (design §13.3).
 */
export const MODES_REFERENCE_BEGIN =
  "<!-- BEGIN GENERATED MODES — from src/help.ts (MODES); regenerate with `npm run gen-reference`, do not hand-edit -->";
export const MODES_REFERENCE_END = "<!-- END GENERATED MODES -->";

/** Escape the markdown-table cell delimiter so a blurb's `a | b` keeps its cell. */
function escapeCell(text: string): string {
  return text.replace(/\|/g, "\\|");
}

/**
 * Render the `docs/reference.md` "CLI modes" table from `MODES`, wrapped in the
 * marker comments so the generator can rewrite exactly this block. Each row is
 * `| \`signature\` | blurb |`, the blurb the same gloss `--help` shows, with its
 * pipes escaped so the table survives.
 */
export function renderModesReference(): string {
  const rows = MODES.map((m) => `| \`${m.signature}\` | ${escapeCell(m.blurb)} |`).join("\n");
  return `${MODES_REFERENCE_BEGIN}
| Mode | What it does |
| --- | --- |
${rows}
${MODES_REFERENCE_END}`;
}

/** The heading `--help` opens with. */
const HEADER = "vetinari <mode> [args]";

/**
 * The fixed footer under the mode list: the global `--config` option and the
 * host-ceiling note, neither of which is a mode.
 */
const FOOTER = `Options: --config <path>   (default: vetinari/config.mts in cwd) — goes before the mode:
         vetinari --config <path> <mode> [args]. After the mode it is not read as a config.

Host container ceiling: set MAX_CONCURRENT_CONTAINERS (or a max-concurrent-containers
file in the gateway config dir) to cap live containers across ALL projects; every
campaign cooperates through a filesystem lease to stay within it. Unset resolves
to a machine-derived default (never unbounded). There is no per-run cap: a lone project
fills the ceiling. A project's cut when projects contend is its \`containerShare\`
(high | medium | low, default medium). See ADR 0010 and ADR 0011.`;

/** Where a mode's blurb starts, in columns (2-space indent + padded signature). */
const GUTTER = 27;
/** The right margin blurb text wraps at. */
const WIDTH = 90;

/** Greedy word-wrap `text` to `width` columns. */
function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let cur = "";
  for (const word of text.split(/\s+/)) {
    if (cur && (cur + " " + word).length > width) {
      lines.push(cur);
      cur = word;
    } else {
      cur = cur ? cur + " " + word : word;
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

/**
 * Render the usage text `dispatchHost` prints for `--help` and a bare `vetinari` (and
 * `dispatch` on an unknown mode) from `MODES`: each mode's signature, then its blurb
 * wrapped into the gutter. A
 * signature that fits before the gutter shares its first blurb line; a longer one
 * takes its own line with the blurb starting underneath.
 */
export function renderUsage(): string {
  const pad = " ".repeat(GUTTER);
  const body = MODES.map((m) => {
    const blurb = wrap(m.blurb, WIDTH - GUTTER);
    const head = "  " + m.signature;
    if (head.length < GUTTER) {
      const first = head.padEnd(GUTTER) + blurb[0];
      return [first, ...blurb.slice(1).map((l) => pad + l)].join("\n");
    }
    return [head, ...blurb.map((l) => pad + l)].join("\n");
  }).join("\n");
  return `${HEADER}\n\n${body}\n\n${FOOTER}`;
}
