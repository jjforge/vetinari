// The campaign read (ADR 0019): one pure question — "where is each issue?" — every display and CLI
// reader asks, so the statusline, the issue sheet, the dashboard and `vetinari parked` cannot
// disagree. It folds the log with `reduceCampaign` (which slices it to the current campaign) and
// applies, once, the overlays the readers each used to apply or skip: the crash fold, the
// parked-record overlay and the answered overlay. Callers read the log and parked records at the
// edge; this module does no I/O.
import {
  type IssueLifecycle,
  type ReducedCampaign,
  answeredAwaitingReadmit,
  issueLifecycle,
  parkReasonFromEvent,
  reduceCampaign,
} from "./campaign-fold.ts";
import type { OrchestratorEvent } from "./event-log.ts";
import { normalize } from "./issue-id.ts";
import { PARK_REASON_FACTS } from "./park-reasons.ts";
import { type ParkedRecord, type UnreadableParked, unreadableParkedRefusal } from "./state.ts";

/**
 * What the reader knows about the campaign process behind the log:
 * - `live` — a campaign lease is held. An answered park awaiting its re-admit reads `running`.
 * - `dead` — the run is known to be gone (an archived read, or no lease held). An in-flight issue
 *   with no stop marker since the latest `wave-start` reads `parked{crash}` (design §7).
 * - `unknown` — the lease probe failed, or the reader cannot probe. Neither overlay applies.
 */
export type CampaignLiveness = "live" | "dead" | "unknown";

/** The liveness mode a lease probe gives: `live` when it finds a campaign lease, `dead` when it
 * finds none, `unknown` when the probe itself throws. */
export const livenessFromProbe = (probe: () => boolean): CampaignLiveness => {
  try {
    return probe() ? "live" : "dead";
  } catch {
    return "unknown";
  }
};

/** A project's campaign as every reader sees it: the reduced plan, and each issue's lifecycle. */
export interface CampaignRead extends ReducedCampaign {
  /** the issue's lifecycle with every overlay applied — the one answer to "where is it?". */
  lifecycle(id: string): IssueLifecycle;
  /** the in-plan parked records ({@link parkedInCurrentPlan}) still held on a human — what the
   * parked panel, `/status` and `vetinari parked` read (#685). Under `live`, an answered park the
   * campaign will re-admit is no longer held, so it drops out (it reads `running`). */
  parked: ParkedRecord[];
  /** every parked record the read was given, unfiltered by plan or answer. */
  records: ParkedRecord[];
  /** whether a parked file exists for the issue — readable or torn. Never throws. */
  hasRecord(id: string): boolean;
  /** the issue's raw parked record, if any; throws the torn-record `Refusal` for a torn one. */
  record(id: string): ParkedRecord | undefined;
  /** the fold's outcome for the issue before the parked-record overlay. */
  loggedOutcome(id: string): string | undefined;
  /** the `detail` of the current campaign's latest stop marker (`campaign-parked` or
   * `campaign-failed` — never `campaign-done`), if it carries one. */
  stopDetail?: string;
  /** issue id → the full `detail` of its latest `failed` event in the current campaign. */
  failedDetails: Map<string, string>;
}

/**
 * The one rule for which parked records count (#379) — the project page and the landing (its card
 * and cross-repo queue, off `status.parked`) both read it through {@link readCampaign}, so the two
 * surfaces never disagree. A record counts when its issue is in the current campaign's plan (the
 * reducer's pruned loop-facing `waves`, folded from the latest `campaign-start` only, so a
 * superseded campaign's records drop out), not in a closed wave, and its issue has not merged —
 * `completed` is terminal (design §2.2), so a record that outlived a since-merged issue is a stale
 * straggler, not a park (#465). An empty plan — the live log archived or emptied — keeps every
 * surviving record, so a park that outlived its log still counts (#232).
 */
export const parkedInCurrentPlan = (
  records: ParkedRecord[],
  plan: { waves: string[][]; closedWaves: Set<number>; outcomes: Map<string, string> },
): ParkedRecord[] => {
  const activeIssueNumbers = new Set(plan.waves.flat());
  const closedIssueNumbers = new Set([...plan.closedWaves].flatMap((index) => plan.waves[index] ?? []));
  return records.filter((parked) => {
    const issueNumber = normalize(parked.taskId);
    return (
      (!activeIssueNumbers.size || activeIssueNumbers.has(issueNumber)) &&
      !closedIssueNumbers.has(issueNumber) &&
      plan.outcomes.get(issueNumber) !== "completed"
    );
  });
};

/**
 * Read a project's campaign from its event log and parked records, under a liveness mode. The fold
 * slices the log to the current campaign and, under `dead`, crash-folds its in-flight issues; each
 * in-plan parked record then forces its issue `parked` with the record's reason (a park outlives
 * the log line that made it); and under `live` an answered park awaiting re-admit reads `running`.
 */
export function readCampaign(
  events: OrchestratorEvent[],
  records: ParkedRecord[],
  liveness: CampaignLiveness,
  unreadable: UnreadableParked[] = [],
): CampaignRead {
  const alive = liveness === "live" ? true : liveness === "dead" ? false : undefined;
  const reduced = reduceCampaign(events, { alive });
  const logged = new Map(reduced.outcomes);
  const torn = new Map(unreadable.map((u) => [normalize(u.taskId), u]));
  const byId = new Map(records.map((r) => [normalize(r.taskId), r]));
  const inPlan = parkedInCurrentPlan(records, reduced);
  for (const parked of inPlan) {
    const taskId = normalize(parked.taskId);
    reduced.outcomes.set(taskId, "parked");
    reduced.parkReasons.set(taskId, parkReasonFromEvent(parked.reason));
    reduced.details.set(taskId, `Parked: ${parked.reason}`);
  }
  return {
    ...reduced,
    lifecycle: (id) => issueLifecycle(reduced, id, { alive }),
    parked: inPlan.filter((parked) => !answeredAwaitingReadmit(reduced, normalize(parked.taskId), alive)),
    records,
    hasRecord: (id) => byId.has(normalize(id)) || torn.has(normalize(id)),
    record: (id) => {
      const t = torn.get(normalize(id));
      if (t) throw unreadableParkedRefusal(t.path, t.taskId);
      return byId.get(normalize(id));
    },
    loggedOutcome: (id) => logged.get(normalize(id)),
    ...stopAndFailureDetails(events),
  };
}

/** The current campaign's latest stop-marker `detail` and each issue's latest `failed` detail. */
const stopAndFailureDetails = (events: OrchestratorEvent[]): Pick<CampaignRead, "stopDetail" | "failedDetails"> => {
  const start = events.findLastIndex((e) => e.event === "campaign-start" && Array.isArray(e.waves));
  const current = start >= 0 ? events.slice(start) : events;
  let stopDetail: string | undefined;
  const failedDetails = new Map<string, string>();
  for (const e of current) {
    if (e.event === "campaign-parked" || e.event === "campaign-failed") stopDetail = e.detail;
    else if (e.event === "failed" && e.taskId) {
      const id = normalize(String(e.taskId));
      if (typeof e.detail === "string") failedDetails.set(id, e.detail);
      else failedDetails.delete(id);
    }
  }
  return { ...(stopDetail !== undefined ? { stopDetail } : {}), failedDetails };
};

/** How a wave member enters its wave's drain — the glossary's **Admission**. */
export interface Admission {
  kind: "fresh" | "resumed" | "banked" | "held" | "refused";
  /** the recorded session a `resumed` member continues. */
  session?: string;
}

/**
 * A wave member's {@link Admission} (design §7), decided in this order:
 * - `banked` — merged, or a pending green (which reads `running`, design §2.2): integration lands
 *   it without a run.
 * - `refused` — it failed on a prior run, even with a record beside it; a redrive won't run it.
 * - `held` — logged `parked` with an unanswered record whose reason asks something; a `stopped` or
 *   `outdated-agent` record never holds. Only this rule reads the record's contents, so a torn
 *   record refuses here and nowhere else.
 * - `resumed` — a crash with no record, a recorded session, a resumable provider and commits on
 *   its branch: it continues that session.
 * - `fresh` — anything else, an answered park included (the child consumes the answer).
 * Pure apart from the injected `branchHasCommits`.
 */
export function admissionOf(
  read: CampaignRead,
  id: string,
  opts: { resumable: boolean; branchHasCommits: (id: string) => boolean },
): Admission {
  const taskId = normalize(id);
  const outcome = read.loggedOutcome(taskId);
  if (outcome === "completed" || read.pendingGreen.has(taskId)) return { kind: "banked" };
  if (outcome === "failed") return { kind: "refused" };
  if (outcome === "parked" && read.hasRecord(taskId)) {
    const rec = read.record(taskId);
    if (rec && rec.answer == null && !PARK_REASON_FACTS[rec.reason]?.asksNothing) return { kind: "held" };
  }
  const session = read.sessions.get(taskId);
  if (opts.resumable && !read.hasRecord(taskId) && session && opts.branchHasCommits(taskId)) return { kind: "resumed", session };
  return { kind: "fresh" };
}
