import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { gatewayConfigDir } from "./registry.ts";
import { readEventLog, type BaseEvent, type OrchestratorEvent } from "./event-log.ts";
import type { ResolvedConfig } from "./config.ts";
import { isJsonOutput } from "./child-run.ts";

/** The narrowed kinds the dashboard reads back (`event-log.ts`); their emit sites are typed. */
type NarrowedKind = OrchestratorEvent["event"];
/** A narrowed kind's payload: its member's fields minus the `ts`/`event` the logger stamps itself. */
type Fields<K extends NarrowedKind> = Omit<Extract<OrchestratorEvent, { event: K }>, "ts" | "event">;

/**
 * A logger value — the sole way to emit an event, constructed with an explicit target. It carries
 * a narrowed-kind typed overload (a narrowed kind must be emitted with its `event-log.ts` field
 * shape; every other kind stays one-line cheap through the untyped catch-all), so a caller
 * threading a `Logger` through gets a compile-time guarantee its emit sites match the reader. Where
 * a row goes — a file plus a console echo, or an in-memory array — is the adapter's choice, not the
 * interface's.
 */
export interface Logger {
  log<K extends NarrowedKind>(event: K, data: Fields<K>): void;
  log<E extends string>(event: E extends NarrowedKind ? never : E, data?: Record<string, unknown>): void;
}

/** The stamped row the adapters persist: `ts` first, the caller's data, then the
 * authoritative `event` last so a stray `data.event` can't override the kind. */
const stampRow = (event: string, data: Record<string, unknown>) => ({ ts: new Date().toISOString(), ...data, event });

/** An adapter that appends stamped JSONL to `path` — the shared backend of `loggerForRun` and
 * `hostLogger`. The screen is human-readable by default (design §11): events go to the file, and
 * to stdout ONLY under `--json` (`isJsonOutput` — the CLI sets it and child spawns inherit it),
 * where the raw JSONL line is streamed verbatim for tooling. Without it no JSON reaches stdout —
 * the terminal view is the `report.ts` lines alone (#299). */
function fileLogger(path: string): Logger {
  const write = (event: string, data: Record<string, unknown> = {}): void => {
    const line = JSON.stringify(stampRow(event, data));
    if (isJsonOutput()) console.log(line);
    try {
      appendFileSync(path, line + "\n");
    } catch {
      mkdirSync(dirname(path), { recursive: true });
      appendFileSync(path, line + "\n");
    }
  };
  return { log: write } as Logger;
}

/** A run's logger: the on-disk event log at `cfg.logFile`, with the console echo. */
export const loggerForRun = (cfg: Pick<ResolvedConfig, "logFile">): Logger => fileLogger(cfg.logFile);

/**
 * The host's own log target — a *persistent* host log under the gateway config dir,
 * `<gatewayConfigDir()>/logs/host.jsonl`, mirroring a project's `logs/orchestrator.jsonl`. The
 * host modes (`gateway`, `status`) span every project and have no per-run `cfg.logFile`, and the
 * `status` daemon parks forever — so its diagnostics need a single rolling log that survives
 * restarts, not the ephemeral per-pid temp path this used to fall back to (#157). No per-run
 * archiving: the host daemon has no "runs", it just appends across restarts.
 */
export const hostLogTarget = (): string => join(gatewayConfigDir(), "logs", "host.jsonl");

/** The host's logger: file-backed at `hostLogTarget()`, with the console echo. */
export const hostLogger = (): Logger => fileLogger(hostLogTarget());

/**
 * Read the persistent host log's rows for a terminal reader (`host log`) — the reader half of
 * the write-only `hostLogger` (#169). Reuses the event-log parse against `hostLogTarget()` (the
 * host log is the same stamped JSONL shape as a project's `orchestrator.jsonl`), then returns the
 * rows **newest-first**, bounded to the most recent `limit` when given. A missing `host.jsonl` —
 * the host daemon never ran — reads empty, so the caller renders a clean "no host log yet" rather
 * than erroring.
 */
export function readHostLog(limit?: number): OrchestratorEvent[] {
  const rows = readEventLog({ logFile: hostLogTarget() });
  const bounded = limit === undefined ? rows : limit === 0 ? [] : rows.slice(-limit);
  return bounded.slice().reverse();
}

/**
 * The persistent host log's raw JSONL lines as on disk — verbatim, blank lines dropped, in
 * file (oldest-first) order — bounded to the most recent `limit` when given. A missing
 * `host.jsonl` reads empty. This is what `host log --json` passes through untouched, so the
 * bytes stay faithful for `jq`/`grep` rather than being reparsed and re-serialised (#169).
 */
export function readHostLogLines(limit?: number): string[] {
  const target = hostLogTarget();
  if (!existsSync(target)) return [];
  const lines = readFileSync(target, "utf8").split("\n").filter(Boolean);
  return limit === undefined ? lines : limit === 0 ? [] : lines.slice(-limit);
}

/**
 * Render one stamped host-log row as a single human-readable line — timestamp, event kind, then
 * its salient fields as compact JSON. A pure function over a row so it is unit-testable without
 * spawning the CLI (#169); a row carrying nothing beyond `ts`/`event` renders those two alone,
 * with no trailing `{}`.
 */
export function renderHostEvent(row: BaseEvent): string {
  const { ts, event, ...data } = row as BaseEvent & Record<string, unknown>;
  const rest = Object.keys(data).length ? ` ${JSON.stringify(data)}` : "";
  return `${ts} ${event}${rest}`;
}

/** A `Logger` whose captured rows are readable as typed events — see `memoryLogger`. */
export interface MemoryLogger extends Logger {
  /** Every row emitted so far, in order, typed as the dashboard reads them back. */
  readonly events: OrchestratorEvent[];
}

/**
 * A silent, in-memory logger: it captures each stamped row into `.events` and writes nothing to
 * disk and echoes nothing to the console (the console echo is a file-adapter property this adapter
 * simply lacks). For tests and callers that want to assert on emitted events without a real log.
 */
export function memoryLogger(): MemoryLogger {
  const events: OrchestratorEvent[] = [];
  const write = (event: string, data: Record<string, unknown> = {}): void => {
    events.push(stampRow(event, data) as OrchestratorEvent);
  };
  return { log: write, events } as MemoryLogger;
}

/** A per-process sequence for gate-log names, so two gates finishing in the same millisecond differ. */
let gateLogSeq = 0;

/**
 * Persist a gate's full output; the event log carries only the path. The name is
 * `gate-<ts>-<n>.log`: `<n>` disambiguates gates within this process, and the exclusive create
 * (`wx`) — retrying with the next `<n>` on `EEXIST` — keeps a parallel task's process from ever
 * overwriting another's log (#478).
 */
export function writeGateLog(stateDir: string, cmd: string, res: { stdout?: string; stderr?: string; exitCode: number }) {
  const body = `$ ${cmd}\n--- stdout ---\n${res.stdout ?? ""}\n--- stderr ---\n${res.stderr ?? ""}\n--- exit: ${res.exitCode} ---\n`;
  const ts = Date.now();
  mkdirSync(`${stateDir}/logs`, { recursive: true });
  for (;;) {
    const outFile = `${stateDir}/logs/gate-${ts}-${gateLogSeq++}.log`;
    try {
      writeFileSync(outFile, body, { flag: "wx" });
      return outFile;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
  }
}

export const tail = (s: string, lines: number) => s.split("\n").slice(-lines).join("\n");
