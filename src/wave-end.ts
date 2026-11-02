/**
 * How a campaign wave's drain ends (design §2.3, §5 step 5), decided once as a value and announced
 * from one table. A wave end is the wave's status — `completed`, `failed`, or `parked` with a
 * `ParkReason` — plus the facts each surface names: what merged, which members failed, which are
 * held (with their reasons), which later dependents a conflict strands, and whether an operator stop
 * ended it. Code name only: "settle" is taken (`campaignSettled` means every member merged).
 */
import { isFailedOutcome } from "./child-run.ts";
import { normalize } from "./issue-id.ts";
import { notice, type Notice } from "./notice.ts";
import { failureDetailLine } from "./failure-detail.ts";
import type { FailureCause, ParkReason } from "./park-reasons.ts";
import type { StrandedImpact } from "./prune.ts";
import { formatStop, formatWaveDone, stopRecovery, type Stop, type StopFailedIssue } from "./report.ts";

/** Everything the decision reads: the wave's members and outcomes, its integration result, the
 * on-disk parked records, the operator stop that ended it (if one did), and the dependents a
 * conflict strands (already computed by the effects step — empty unless the wave holds). */
export interface WaveEndInput {
  index: number;
  tasks: string[];
  outcomes: Record<string, string>;
  integration: { merged: string[]; parked?: { detail: string }; conflictParked: string[] };
  records: readonly { taskId: string; reason: ParkReason }[];
  /** the operator stop that ends this wave — a `--now` stop that landed during it, or a stop
   * requested before it started (`beforeWave`, nothing run or merged). */
  operatorStop?: { signal: string; beforeWave?: boolean };
  /** the later dependents a conflict strands, left unpruned — empty unless the wave holds. */
  stranded: StrandedImpact[];
  /** each failed member's failure cause and the full `detail` of its latest `failed` event, keyed by
   * issue id — read off the event log. A failed member missing here reads cause `run`, no detail. */
  failures: Record<string, { cause: FailureCause; detail?: string }>;
}

interface WaveEndFacts {
  index: number;
  merged: string[];
  failed: StopFailedIssue[];
  /** set when the merged base gated red: its gate report. */
  redBase?: { detail: string };
  /** set when an operator stop ended the wave; `inFlight` is every member that did not go green. */
  operatorStop?: { signal: string; beforeWave: boolean; inFlight: string[] };
  /** the parked members holding the wave, each with its parked record's reason (absent with no record). */
  held: { taskId: string; reason?: ParkReason }[];
  /** the greens a merge conflict pulled from integration, parked `conflict`. */
  conflicted: string[];
  stranded: StrandedImpact[];
}

/** The reasons a wave's drain can park on — a `crash` is found by reconciliation and a `cleared` hold
 * is folded after a prune, so neither is ever decided here. */
export type WaveEndParkReason = Exclude<ParkReason, "crash" | "cleared">;

export type WaveEnd = WaveEndFacts & ({ status: "completed" } | { status: "failed" } | { status: "parked"; reason: WaveEndParkReason });

/**
 * The wave-level reason a `campaign-parked` carries when a member holds the wave (design §2.1
 * rule 2 — written, never inferred): a held member's own `question`/`stalled` reason wins over a
 * conflict (an answerable hold is the more actionable one to surface), else `conflict` for a
 * conflict-only hold. Reads the reason off the on-disk parked records; a member with no record
 * (a stub, or a race) defaults to `question`, the answerable hold. Pure over the record set.
 * An `outdated-agent` member outranks them all (#444): no member can run until the image is
 * rebuilt, so answering a question first would only park again.
 */
export function waveParkReason(
  parkedTasks: string[],
  conflictParked: string[],
  records: readonly { taskId: string; reason: ParkReason }[],
): Exclude<WaveEndParkReason, "red-base"> {
  if (parkedTasks.some((t) => records.find((r) => normalize(r.taskId) === normalize(t))?.reason === "outdated-agent"))
    return "outdated-agent";
  for (const t of parkedTasks) {
    const rec = records.find((r) => normalize(r.taskId) === normalize(t));
    if (rec?.reason === "stalled") return "stalled";
    if (rec?.reason === "question") return "question";
  }
  // No answerable (question/stalled) member held the wave. A `stopped` member — a signalled run —
  // gives the wave reason `stopped`: redrive-only, so the wave surfaces that rather than a reply.
  for (const t of parkedTasks) {
    if (records.find((r) => normalize(r.taskId) === normalize(t))?.reason === "stopped") return "stopped";
  }
  if (parkedTasks.length) return "question";
  return "conflict";
}

/** Decide how the wave ends, in the §5 step 5 order: failed > red base > operator stop > held > completed. */
export function decideWaveEnd(input: WaveEndInput): WaveEnd {
  const facts: WaveEndFacts = {
    index: input.index,
    merged: input.integration.merged,
    failed: input.tasks
      .filter((t) => isFailedOutcome(input.outcomes[t]))
      .map((taskId) => ({ taskId, ...(input.failures[taskId] ?? { cause: "run" }) })),
    held: [],
    conflicted: [],
    stranded: [],
  };
  if (facts.failed.length) return { ...facts, status: "failed" };
  const { parked } = input.integration;
  if (parked) return { ...facts, status: "parked", reason: "red-base", redBase: { detail: parked.detail } };
  const stop = input.operatorStop;
  if (stop) {
    const inFlight = input.tasks.filter((t) => input.outcomes[t] !== "green");
    const operatorStop = { signal: stop.signal, beforeWave: !!stop.beforeWave, inFlight };
    return { ...facts, status: "parked", reason: "stopped", operatorStop };
  }
  // The base gated green and nothing stopped it: any parked member or conflict-parked green holds the wave.
  const parkedTasks = input.tasks.filter((t) => input.outcomes[t] === "parked");
  const { conflictParked } = input.integration;
  if (parkedTasks.length || conflictParked.length) {
    const held = parkedTasks.map((taskId) => {
      const reason = input.records.find((r) => normalize(r.taskId) === normalize(taskId))?.reason;
      return reason ? { taskId, reason } : { taskId };
    });
    const reason = waveParkReason(parkedTasks, conflictParked, input.records);
    return { ...facts, status: "parked", reason, held, conflicted: conflictParked, stranded: input.stranded };
  }
  return { ...facts, status: "completed" };
}

/** What the announcement needs beyond the wave end: where it ran and how the campaign is named. */
export interface WaveEndContext {
  project: string;
  baseBranch: string;
  /** the campaign's wave count. */
  total: number;
  campaignName?: string;
}

/** An information-only report printed after a wave end's line. */
export type WaveEndReport = "slow-gates" | "base-gates" | "time-split";

/** How one wave end is announced: its stop-marker event, its outbound notice, its terminal line, and
 * the reports that follow the line, in order. */
export interface WaveEndAnnouncement {
  event:
    | { name: "campaign-failed"; data: { index: number; detail?: string } }
    | { name: "campaign-parked"; data: { index: number; reason: ParkReason; detail?: string } }
    | { name: "wave-done"; data: { index: number; merged: string[] } };
  notice: Notice;
  line: string;
  reports: WaveEndReport[];
}

/**
 * Render each conflicted issue and the dependents it stranded as `#640 → #701, #702`, one per line —
 * the shared body both conflict notices show (this one and `--auto-prune`'s), so a human reads the
 * same blast radius whether the campaign paused or pruned on.
 */
export function describeConflictImpacts(impacts: StrandedImpact[]): string {
  return impacts.map((i) => `  #${i.target} → ${i.dropped.map((d) => `#${d}`).join(", ")}`).join("\n");
}

/** The nine ways a wave ends, as the terminal names them — `formatStop`'s kinds plus `wave-done`. */
type WaveEndKind = Stop["kind"] | "wave-done";

function waveEndKind(end: WaveEnd): WaveEndKind {
  if (end.status === "completed") return "wave-done";
  if (end.status === "failed") return "failed";
  switch (end.reason) {
    case "red-base":
      return "red-base";
    case "stopped":
      return end.operatorStop ? "stopped" : "member-stopped";
    case "outdated-agent":
      return "outdated-agent";
    case "conflict":
      return end.stranded.length ? "stranded-conflict" : "conflict";
    case "question":
    case "stalled":
      return "issue-parked";
  }
}

/** One table row: the terminal stop (its line and the recovery both surfaces read), the event's
 * `detail`, and the notice's signal line and optional detail tail. `wave-done` has no stop. */
interface WaveEndRow {
  stop?: Stop;
  detail?: string;
  signal: string;
  noticeDetail?: string;
}

const issues = (ids: string[]): string => ids.map((id) => `#${id}`).join(", ");
const greens = (merged: string[]): string => merged.join(", ") || "none";

/** The one table from each wave end to what announces it. A new park reason adds a row here. */
const WAVE_END_ROWS: Record<WaveEndKind, (end: WaveEnd, ctx: WaveEndContext) => WaveEndRow> = {
  "wave-done": (end) => ({ signal: end.merged.join(", ") || "nothing" }),
  failed: (end, { total, baseBranch }) => {
    const ids = end.failed.map((f) => f.taskId).join(", ");
    return {
      stop: { kind: "failed", index: end.index, total, failed: end.failed, merged: end.merged },
      detail: `${ids} failed`,
      signal: `${ids} failed — greens (${greens(end.merged)}) kept merged on ${baseBranch}, campaign stopped. The failed branch/worktree are kept.`,
      noticeDetail: end.failed
        .map((f) => {
          const line = failureDetailLine(f.detail);
          return line ? `#${f.taskId} (${f.cause}): ${line}` : `#${f.taskId} (${f.cause})`;
        })
        .join("\n"),
    };
  },
  "red-base": (end, { total, baseBranch }) => ({
    stop: { kind: "red-base", index: end.index, total, merged: end.merged },
    detail: end.redBase?.detail,
    signal: `Base gated red, no attributable culprit — greens (${greens(end.merged)}) kept on ${baseBranch}, campaign paused.`,
    noticeDetail: end.redBase?.detail,
  }),
  stopped: (end, { total, baseBranch }) => {
    const stop = end.operatorStop!;
    return {
      stop: { kind: "stopped", index: end.index, total, merged: end.merged },
      detail: stop.beforeWave
        ? `stopped by an operator (${stop.signal}) before wave ${end.index + 1}`
        : `stopped by an operator (${stop.signal}) — in flight: ${stop.inFlight.join(", ") || "none"}`,
      signal: `Stopped by an operator — greens (${greens(end.merged)}) kept on ${baseBranch}, campaign paused.`,
    };
  },
  "issue-parked": (end, { total, baseBranch }) => {
    const parked = end.held.map((h) => h.taskId);
    return {
      stop: { kind: "issue-parked", index: end.index, total, parked, merged: end.merged },
      detail: `parked, awaiting a human: ${parked.join(", ")}`,
      signal: `${issues(parked)} awaiting a human — greens (${greens(end.merged)}) kept on ${baseBranch}, campaign paused.`,
    };
  },
  "member-stopped": (end, { total, baseBranch }) => {
    const parked = end.held.map((h) => h.taskId);
    return {
      stop: { kind: "member-stopped", index: end.index, total, parked, merged: end.merged },
      detail: `parked, awaiting a human: ${parked.join(", ")}`,
      signal: `${issues(parked)} stopped mid-run — greens (${greens(end.merged)}) kept on ${baseBranch}, campaign paused.`,
    };
  },
  "outdated-agent": (end, { total, baseBranch }) => {
    const outdated = end.held.filter((h) => h.reason === "outdated-agent").map((h) => h.taskId);
    return {
      stop: { kind: "outdated-agent", index: end.index, total, parked: outdated, merged: end.merged },
      detail: `parked, awaiting a human: ${end.held.map((h) => h.taskId).join(", ")}`,
      signal: `${issues(outdated)}: the agent CLI is too old for the model — greens (${greens(end.merged)}) kept on ${baseBranch}, campaign paused.`,
    };
  },
  conflict: (end, { total, baseBranch }) => ({
    stop: { kind: "conflict", index: end.index, total, conflicted: end.conflicted, merged: end.merged },
    detail: `merge conflict: ${end.conflicted.join(", ")} parked, awaiting a human`,
    signal: `Merge conflict on ${issues(end.conflicted)} — greens (${greens(end.merged)}) kept on ${baseBranch}, campaign paused.`,
  }),
  "stranded-conflict": (end, { total, baseBranch }) => {
    const stranded = end.stranded.flatMap((i) => i.dropped);
    return {
      stop: { kind: "stranded-conflict", index: end.index, total, stranded, merged: end.merged },
      detail: `stranded conflict: a merge conflict stranded ${issues(stranded)} in later waves`,
      signal: `A merge conflict stranded dependents in later waves — greens kept on ${baseBranch}, campaign paused.`,
      noticeDetail: `Conflicted → orphaned:\n${describeConflictImpacts(end.stranded)}`,
    };
  },
};

/**
 * Announce a wave end from its table row: the stop-marker event (`campaign-failed`, `campaign-parked`
 * with its reason, or `wave-done`), the outbound notice — a stop's alerts on the `failure` channel with
 * the same recovery its terminal line prints — the terminal line, and the reports after it: slow gates
 * and the time split after `wave-done`, base gates only after a stop before the wave started, else slow
 * gates and base gates. Pure, so each wave end's wording is checkable without running a campaign.
 */
export function announceWaveEnd(end: WaveEnd, ctx: WaveEndContext): WaveEndAnnouncement {
  const row = WAVE_END_ROWS[waveEndKind(end)](end, ctx);
  const { index } = end;
  if (end.status === "completed")
    return {
      event: { name: "wave-done", data: { index, merged: end.merged } },
      notice: notice({
        emoji: "✅",
        project: ctx.project,
        state: "WAVE",
        context: `${index + 1} merged${ctx.campaignName ? ` “${ctx.campaignName}”` : ""}`,
        signal: row.signal,
        category: "success",
        event: "wave-done",
      }),
      line: formatWaveDone(index, ctx.total, { merged: end.merged }),
      reports: ["slow-gates", "time-split"],
    };
  const stop = row.stop!;
  const event: WaveEndAnnouncement["event"] =
    end.status === "failed"
      ? { name: "campaign-failed", data: { index, detail: row.detail } }
      : { name: "campaign-parked", data: { index, reason: end.reason, detail: row.detail } };
  return {
    event,
    notice: notice({
      emoji: end.status === "failed" ? "❌" : "🅿️",
      project: ctx.project,
      state: end.status === "failed" ? "FAILED" : "PARKED",
      context: `wave ${index + 1}`,
      signal: row.signal,
      recover: stopRecovery(stop),
      detail: row.noticeDetail,
      category: "failure",
      event: event.name,
    }),
    line: formatStop(stop),
    reports: end.operatorStop?.beforeWave ? ["base-gates"] : ["slow-gates", "base-gates"],
  };
}
