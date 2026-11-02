// A campaign's roll-ups, answered once off its `CampaignStatus`: what every surface that summarises
// a campaign (the statusline, `/status`, the landing card, the v1 routes, the project page) formats
// instead of re-deriving. The pruned-wave and pruned-member rules live here, so no surface has to
// know how to combine `liveWaves` with the fold.
import { type CampaignState, type IssueStatus, campaignState } from "./campaign-fold.ts";
import { type CampaignStatus, type StatusWave, liveWaves } from "./dashboard-status.ts";

/** A live wave picked out by a roll-up, with its display number: `index + 1` over every display
 * wave, a pruned-empty one included — as the project page, the event log, the statusline and
 * `/status` number it — never its position among the live waves. */
export interface CampaignRollupWave {
  wave: StatusWave;
  number: number;
}

export interface CampaignRollup {
  /** the bare campaign fold over the live waves — what `/status`, both redrive gates, the graft
   * affordance and the landing card's finished-campaign check read. */
  fold: CampaignState;
  /** the fold with the parked-record rule: a listed parked record turns a non-`failed` fold into
   * `parked` (a `failed` fold stays `failed`), so a park that outlived its log still reads held —
   * what the landing card and the v1 routes read. */
  withRecords: CampaignState;
  /** how many of the live plan's issues are in each lifecycle state — a pruned issue left the plan
   * and counts in none. Keyed in the v1 API's wire order. */
  counts: Record<IssueStatus, number>;
  /** how many issues the live plan holds, pruned ones left out. */
  issueCount: number;
  /** the first live wave that is `running`; absent when none is. */
  waveInFlight?: CampaignRollupWave;
  /** the first live wave not `completed` — the one a stop lets finish and a redrive re-enters;
   * absent when no live wave remains to run. */
  nextToRun?: CampaignRollupWave;
  /** every display wave, a pruned-empty one included — the denominator for a wave's number. */
  waveCount: number;
  /** the waves left in the plan once a prune's emptied waves are dropped. */
  liveWaveCount: number;
}

const numbered = (wave: StatusWave | undefined): CampaignRollupWave | undefined => (wave ? { wave, number: wave.index + 1 } : undefined);

/** A campaign's roll-ups off its status. */
export function campaignRollup(status: Pick<CampaignStatus, "waves" | "parked">): CampaignRollup {
  const live = liveWaves(status);
  const fold = campaignState(live.map((wave) => wave.status));
  const issues = live.flatMap((wave) => wave.issues).filter((issue) => issue.membership !== "pruned");
  const counts: Record<IssueStatus, number> = { unstarted: 0, running: 0, parked: 0, completed: 0, failed: 0 };
  for (const issue of issues) counts[issue.status]++;
  return {
    fold,
    withRecords: status.parked.length && fold !== "failed" ? "parked" : fold,
    counts,
    issueCount: issues.length,
    waveInFlight: numbered(live.find((wave) => wave.status === "running")),
    nextToRun: numbered(live.find((wave) => wave.status !== "completed")),
    waveCount: status.waves.length,
    liveWaveCount: live.length,
  };
}
