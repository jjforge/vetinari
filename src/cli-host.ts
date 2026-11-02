/**
 * The host commands — the modes that run BEFORE the strict config load, because they
 * act on cwd's files or the host itself rather than on a loaded project. `parseArgs`
 * (`src/cli-dispatch.ts`) parses them into the same `Command` union as the project
 * commands; `dispatchHost` routes one to its handler through injected `HostDeps`, the
 * shape `dispatch`/`DispatchDeps` already has, so a host command is testable without
 * spawning the CLI. A handler prints through `deps.log`/`deps.error`, sets its exit code
 * through `deps.setExitCode` and never calls `process.exit`; a refusal stays a thrown
 * `Refusal` that `handleCliError` (`src/refusal.ts`) turns into exit 4.
 */
import { mkdirSync, watch } from "node:fs";
import { dirname, join } from "node:path";
import type { Command } from "./cli-dispatch.ts";
import { applyCollect, describeFragmentNearMisses, formatMilestoneDate, FRAGMENT_DIR } from "./changelog.ts";
import { renderUsage } from "./help.ts";
import { hostLogTarget, readHostLog, readHostLogLines, renderHostEvent } from "./log.ts";
import { Refusal } from "./refusal.ts";
import { gatewayConfigDir, removePointer } from "./registry.ts";

/** The `Command` kinds `dispatchHost` owns; every other kind is a project command for `dispatch`. */
export type HostCommand = Extract<Command, { kind: "changelog" | "registry" | "host" | "help" }> | { kind: "usage"; missing: true };

/** Does `cmd` run before the config load, through `dispatchHost`? */
export function isHostCommand(cmd: Command): cmd is HostCommand {
  switch (cmd.kind) {
    case "changelog":
    case "registry":
    case "host":
    case "help":
      return true;
    case "usage":
      return cmd.missing === true;
    default:
      return false;
  }
}

/**
 * Everything a host command reaches the outside world through: the console and exit
 * code, the values a handler fills its defaults from (cwd, today's date, the gateway
 * config directory), and each command's effects.
 */
export interface HostDeps {
  log: (m: string) => void;
  error: (m: string) => void;
  setExitCode: (code: number) => void;
  cwd: () => string;
  now: () => Date;
  /** The host registry's directory (`gatewayConfigDir()`), resolved once by `defaultHostDeps`. */
  gatewayConfigDir: string;
  applyCollect: typeof applyCollect;
  removePointer: typeof removePointer;
  readHostLog: typeof readHostLog;
  readHostLogLines: typeof readHostLogLines;
  /**
   * Call `onChange` whenever the host log may have changed, for `host log --tail`. The
   * real watcher never resolves (it follows until the operator interrupts it); a test's
   * resolves once it has delivered its changes.
   */
  watchHostLog: (onChange: () => void) => Promise<void>;
}

/** The real effects `src/cli.mts` runs a host command with. */
export function defaultHostDeps(): HostDeps {
  return {
    log: (m) => console.log(m),
    error: (m) => console.error(m),
    setExitCode: (code) => {
      process.exitCode = code;
    },
    cwd: () => process.cwd(),
    now: () => new Date(),
    gatewayConfigDir: gatewayConfigDir(),
    applyCollect,
    removePointer,
    readHostLog,
    readHostLogLines,
    // Watch the logs *directory* (created if absent) so a not-yet-written host.jsonl still
    // arms the watcher — the same pattern the dashboard SSE uses — and follow forever: the
    // process stays up until the operator interrupts it.
    watchHostLog: (onChange) => {
      const logsDir = dirname(hostLogTarget());
      mkdirSync(logsDir, { recursive: true });
      watch(logsDir, onChange);
      return new Promise<never>(() => {});
    },
  };
}

/** Route a host command to its handler through `deps`. */
export async function dispatchHost(cmd: HostCommand, deps: HostDeps): Promise<void> {
  switch (cmd.kind) {
    case "changelog":
      return changelogCollect(cmd, deps);
    case "registry":
      return registryRemove(cmd, deps);
    case "host":
      return hostLog(cmd, deps);
    case "help":
      // Help is not a refusal (ADR: CLI exit codes): usage on stdout, no exit code set.
      deps.log(renderUsage());
      return;
    case "usage":
      // A bare `vetinari` (no mode) is a usage refusal: usage on stderr, exit 4.
      deps.error(renderUsage());
      deps.setExitCode(4);
      return;
  }
}

/**
 * `changelog collect` folds this repo's `changelog.d/` fragments into CHANGELOG.md. It
 * acts on cwd's files and needs no project config; the orchestrator calls the same edge
 * (`applyCollect`) directly per wave — this is the human-facing entry point.
 */
function changelogCollect(cmd: Extract<Command, { kind: "changelog" }>, deps: HostDeps): void {
  if (!cmd.collect) {
    deps.error('changelog needs a subcommand: `vetinari changelog collect [--title "…"]`');
    deps.setExitCode(4);
    return;
  }
  const dir = deps.cwd();
  const { collected, skipped, nearMisses } = deps.applyCollect({
    fragmentsDir: join(dir, FRAGMENT_DIR),
    changelogPath: join(dir, "CHANGELOG.md"),
    today: formatMilestoneDate(deps.now()),
    title: cmd.title || "Collected changes",
  });
  deps.log(
    skipped === "no-changelog"
      ? `no CHANGELOG.md here — leaving ${FRAGMENT_DIR}/ fragments in place.`
      : collected.length
        ? `collected ${collected.length} fragment(s) into CHANGELOG.md: ${collected.join(", ")}`
        : `nothing to collect — ${FRAGMENT_DIR}/ has no fragments.`,
  );
  if (nearMisses.length) deps.log(describeFragmentNearMisses(nearMisses));
}

/**
 * `registry remove <name>` deletes one project's pointer from the host registry — the
 * explicit counterpart to the auto-register every run performs. It acts on the host
 * registry, not this project's slots (that is lease's `deregisterProject`), so no project
 * config in cwd is needed to prune a stale pointer.
 */
function registryRemove(cmd: Extract<Command, { kind: "registry" }>, deps: HostDeps): void {
  if (!cmd.remove || !cmd.name) {
    deps.error("registry needs a subcommand: `vetinari registry remove <name>`");
    deps.setExitCode(4);
    return;
  }
  const removed = deps.removePointer(deps.gatewayConfigDir, cmd.name);
  deps.log(
    removed
      ? `removed registry pointer for "${cmd.name}" — the dashboard will stop listing it.`
      : `no registry pointer named "${cmd.name}" — nothing to remove.`,
  );
}

/**
 * `host log` is the reader surface for the persistent host log (`host.jsonl`), where
 * `hostLogger` writes the host/gateway diagnostics. It reads the file directly off disk
 * and needs no running daemon — the point is to reach for it when a host daemon is the
 * thing that's broken.
 */
async function hostLog(cmd: Extract<Command, { kind: "host" }>, deps: HostDeps): Promise<void> {
  if (!cmd.log) {
    deps.error("host needs a subcommand: `vetinari host log [-n <count>] [--tail] [--json]`");
    deps.setExitCode(4);
    return;
  }
  // A trailing `-n` (raw value "") is a missing count, refused like a bad one.
  const limit = cmd.limit === undefined ? 50 : cmd.limit === "" ? NaN : Number(cmd.limit);
  if (!Number.isInteger(limit) || limit < 0) throw new Refusal("host log -n needs a non-negative integer count");

  // Render raw JSONL lines: `--json` passes them through untouched (byte-faithful for
  // jq/grep); otherwise each parses to a row and renders as one human line, a junk line
  // skipped the way `readEventLog` skips it.
  const emitLines = (lines: string[]): void => {
    for (const line of lines) {
      if (cmd.json) {
        deps.log(line);
        continue;
      }
      let row: unknown;
      try {
        row = JSON.parse(line);
      } catch {
        continue;
      }
      if (!row || typeof (row as { event?: unknown }).event !== "string") continue;
      deps.log(renderHostEvent(row as { ts: string; event: string }));
    }
  };

  if (!cmd.follow) {
    // A one-shot dump: newest-first for the human render (the most recent event leads,
    // matching the dashboard feeds); `--json` stays in on-disk (chronological) order,
    // untouched. A missing/empty host log reads clean.
    if (cmd.json) {
      emitLines(deps.readHostLogLines(limit));
    } else {
      const rows = deps.readHostLog(limit);
      if (!rows.length) deps.log("no host log yet");
      else for (const row of rows) deps.log(renderHostEvent(row));
    }
    return;
  }

  // `--tail` follows live like `tail -f`: print the recent window in chronological order,
  // then append each newly-written event as it lands. Tracking the count of raw lines
  // already emitted keeps append detection independent of parse skips; a shorter file (a
  // rotation across a restart) rebaselines rather than re-emitting.
  const backlog = deps.readHostLogLines();
  let seen = backlog.length;
  emitLines(limit >= backlog.length ? backlog : backlog.slice(-limit));
  await deps.watchHostLog(() => {
    const lines = deps.readHostLogLines();
    if (lines.length < seen) seen = 0; // rotated/truncated — rebaseline
    if (lines.length <= seen) return;
    const fresh = lines.slice(seen);
    seen = lines.length;
    emitLines(fresh);
  });
}
