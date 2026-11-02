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
import type { ParkedRecord } from "./state.ts";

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
export function readCampaign(events: OrchestratorEvent[], records: ParkedRecord[], liveness: CampaignLiveness): CampaignRead {
  const alive = liveness === "live" ? true : liveness === "dead" ? false : undefined;
  const reduced = reduceCampaign(events, { alive });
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
  };
}
