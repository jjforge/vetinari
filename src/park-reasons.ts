import { campaignState, type IssueStatus, type WaveStatus } from "./campaign-fold.ts";
import type { CampaignLiveness } from "./campaign-read.ts";
import { failureDetailLine } from "./failure-detail.ts";

/**
 * The one park-reason enum (design §2.3), the reason on the parked record, the
 * `parked` event, the reducer, the gateway and the dashboard. `detail` carries the
 * specifics — which `stalled` (budget / idle / no-commit), the conflict output, the
 * gate tail — so the reason itself stays a small closed set:
 * - `question` — the run loop hit `BLOCKED`; an answer resumes it.
 * - `stalled`  — turn budget, idle timeout, or an empty `COMPLETE`; an answer guides it.
 * - `conflict` — the integrator hit a merge conflict; a human resolves and redrives.
 * - `red-base` — the merged base gated red; fix-forward or prune, then redrive.
 * - `crash`    — reconciliation found a dead run with no stop marker since the latest `wave-start`; redrive.
 * - `stopped`  — a person stopped the run (SIGINT/SIGTERM, or SIGHUP from a closed terminal) before it
 *   reached a verdict; its work is kept. It cannot be answered — `vetinari run <id>` continues a
 *   standalone run, a redrive a campaign.
 * - `outdated-agent` — the agent CLI is too old for the model; update the agent CLI (`vetinari
 *   build` for the default Docker image), then redrive. Like `stopped`, it cannot be answered.
 * - `cleared`  — a stopped campaign whose hold a prune removed, with unrun waves left; redrive. Folded
 *   onto its next unrun wave, never logged and never announced.
 */
export type ParkReason = "question" | "stalled" | "conflict" | "red-base" | "crash" | "stopped" | "outdated-agent" | "cleared";

/**
 * Why an issue is `failed` (glossary **Failure cause**), derived from the log with no event field:
 * - `run`   — the run ended without a green: it errored or exited non-zero.
 * - `merge` — it went green, but the green could not land for a non-conflict reason (a `failed`
 *   while its green is still pending, with no `spawn` since that green).
 */
export type FailureCause = "run" | "merge";

/**
 * Everything a surface needs to know about one park reason (glossary **Answerable park** /
 * **Redrive-only park**). Each move is a lower-case phrase with no trailing period, commands in
 * backticks, `<id>` where the issue id belongs; render it with {@link recoverySentence}.
 */
export interface ParkReasonFacts {
  /** a reply resumes it (`question`, `stalled`); every other reason is a redrive-only park. */
  answerable: boolean;
  /** the park asks the human nothing (#444): never announced per issue, no grace wait, and its
   * record is consumed when the run next starts — a redrive (or `vetinari run <id>`) re-runs it. */
  asksNothing: boolean;
  /** the park leaves a per-issue parked record; `red-base`/`crash` write none (`src/archive.ts`),
   * so only the campaign's own fold sees them ({@link campaignParkHold}). */
  writesParkedRecord: boolean;
  /** the move one parked issue asks of the human (user guide park reasons, #578). */
  issueMove: string;
  /** the move when the whole campaign is held and no issue is named (the `parked` listing,
   * `/status`) — so a `stopped` campaign never prints `vetinari run <id>` with a blank id (#403). */
  campaignMove: string;
}

/**
 * The one table of park-reason facts — read by the CLI, the gateway, the run loop, the campaign
 * report, the merge record and the dashboard sheet, so no surface can drift from another. Keyed by
 * `ParkReason`, so a new reason does not compile until every fact is filled in.
 */
export const PARK_REASON_FACTS: Record<ParkReason, ParkReasonFacts> = {
  question: { answerable: true, asksNothing: false, writesParkedRecord: true, issueMove: "answer it", campaignMove: "answer it" },
  stalled: {
    answerable: true,
    asksNothing: false,
    writesParkedRecord: true,
    issueMove: "read the turn log, then answer with guidance or `vetinari prune <id>`",
    campaignMove: "read the turn log, then answer with guidance or `vetinari prune <id>`",
  },
  conflict: {
    answerable: false,
    asksNothing: false,
    writesParkedRecord: true,
    issueMove: "resolve the conflict on the base, then `vetinari redrive`",
    campaignMove: "resolve the conflict on the base, then `vetinari redrive`",
  },
  "red-base": {
    answerable: false,
    asksNothing: false,
    writesParkedRecord: false,
    issueMove: "fix forward on the base, then `vetinari redrive`",
    campaignMove: "fix forward on the base, then `vetinari redrive`",
  },
  crash: {
    answerable: false,
    asksNothing: false,
    writesParkedRecord: false,
    issueMove: "`vetinari redrive`",
    campaignMove: "`vetinari redrive`",
  },
  stopped: {
    answerable: false,
    asksNothing: true,
    writesParkedRecord: true,
    issueMove: "`vetinari redrive` to resume the campaign, or `vetinari run <id>` for a standalone run",
    campaignMove: "`vetinari redrive` to resume it",
  },
  "outdated-agent": {
    answerable: false,
    asksNothing: true,
    writesParkedRecord: true,
    issueMove: "update the agent CLI in the project's sandbox (`vetinari build` for the default Docker image), then `vetinari redrive`",
    campaignMove: "update the agent CLI in the project's sandbox (`vetinari build` for the default Docker image), then `vetinari redrive`",
  },
  cleared: {
    answerable: false,
    asksNothing: true,
    writesParkedRecord: false,
    issueMove: "`vetinari redrive`",
    campaignMove: "`vetinari redrive`",
  },
};

/**
 * The move each {@link FailureCause} asks of the human — the failed counterpart of a park reason's
 * move, in the same form (render it with {@link recoverySentence}). A plain redrive refuses a `run`
 * failure (re-run it with `--override`) but lands a `merge` failure's pending green.
 */
export const FAILURE_CAUSE_FACTS: Record<FailureCause, { move: string }> = {
  run: { move: "read the run log, then `vetinari prune <id>` or `vetinari redrive --override`" },
  merge: { move: "fix the checkout, then `vetinari redrive`" },
};

/**
 * A park move as a sentence about one issue: `<id>` replaced by `issue`, the first letter
 * upper-cased (a leading backtick is left as is), and a closing period.
 *
 * Shipped to the dashboard via `.toString()` like `reasonWord`, so it must stay
 * self-contained: no imports, no closures over module scope.
 */
export function recoverySentence(move: string, issue: string): string {
  const named = move.split("<id>").join(issue);
  return named.charAt(0).toUpperCase() + named.slice(1) + ".";
}

/**
 * The campaign as {@link campaignParkHold} reads it: its waves (a pruned one flagged, as the
 * display waves carry it) with each wave's own hold and its members' lifecycles, and the parked
 * records still held in the current plan. A `CampaignStatus` is one as it stands; the CLI builds
 * one from `reduceCampaign`.
 */
export interface ParkHoldCampaign {
  waves: readonly {
    status: WaveStatus;
    reason?: ParkReason;
    pruned?: boolean;
    issues: readonly { status: IssueStatus; reason?: ParkReason }[];
  }[];
  /** the in-plan parked records still held on a human — answered parks a live campaign will
   * re-admit are not among them. Only their presence is read. */
  parked: readonly unknown[];
}

/**
 * The redrive-only reason a parked campaign is held on when no parked record is listed — so a
 * surface that lists only the records (`vetinari parked`, `/status`) can name the hold and its
 * campaign-level move instead of misreporting a parked campaign as idle (#391). `red-base`/`crash`
 * write no record at all; a `conflict`/`stopped`/`outdated-agent` record outside the current plan
 * is not listed either. Reads live waves only — a pruned wave is out of the plan — and returns the
 * parked wave's own redrive-only reason, else the first parked member's. Undefined when the
 * campaign does not fold to `parked`, or when any parked record is listed (it names the hold itself).
 */
export function campaignParkHold(campaign: ParkHoldCampaign): ParkReason | undefined {
  if (campaign.parked.length) return undefined;
  const waves = campaign.waves.filter((wave) => !wave.pruned);
  if (campaignState(waves.map((wave) => wave.status)) !== "parked") return undefined;
  const redriveOnly = (reason: ParkReason | undefined): reason is ParkReason =>
    reason !== undefined && !PARK_REASON_FACTS[reason].answerable;
  const waveReason = waves.find((wave) => redriveOnly(wave.reason))?.reason;
  if (waveReason) return waveReason;
  for (const wave of waves)
    for (const issue of wave.issues) if (issue.status === "parked" && redriveOnly(issue.reason)) return issue.reason;
  return undefined;
}

/**
 * The campaign as {@link campaignHold} reads it, everything passed in by the caller: the display
 * waves in order (a pruned one flagged) with each member's lifecycle, whether the campaign's
 * process is alive, and the latest stop marker's `detail`.
 */
export interface CampaignHoldInput {
  waves: readonly {
    status: WaveStatus;
    reason?: ParkReason;
    pruned?: boolean;
    issues: readonly {
      id: string;
      status: IssueStatus;
      reason?: ParkReason;
      cause?: FailureCause;
      /** the full `detail` of the issue's latest `failed` event. */
      failedDetail?: string;
    }[];
  }[];
  liveness: CampaignLiveness;
  /** the latest stop marker's `detail`. */
  stopDetail?: string;
}

/** One failed issue holding a `failed` campaign: its cause, the detail worth showing, and its move. */
export interface CampaignHoldFailure {
  id: string;
  cause: FailureCause;
  /** {@link failureDetailLine} of `detail`. */
  detailLine?: string;
  detail?: string;
  move: string;
}

/**
 * A stopped campaign's answer — why it is held and what the human does next. `wave` is the held
 * wave's 1-based position over all display waves, pruned ones included; `holding` names the issues
 * holding it (none for a wave-level hold no member is parked on).
 */
export type CampaignHold =
  | { state: "parked"; wave: number; reason: ParkReason; move: string; holding: string[]; detail?: string }
  | { state: "failed"; wave: number; holding: string[]; failed: CampaignHoldFailure[] };

/**
 * Whether a campaign is stopped, why, and what next — the one answer the CLI, `/status` and the
 * project page read. Stopped means a held wave (the first live wave that is `parked` or `failed`,
 * every live wave before it `completed`) on a `dead` campaign; anything else is undefined.
 *
 * A parked hold's reason is the held wave's own (`red-base`, `stopped`, `cleared`, wave-level
 * `crash`), else its first parked member's; the members parked on that reason are the holding
 * issues, and the first of them names the move's `<id>`. A failed hold lists each failed member
 * with its cause (`run` when none is derived), its detail line and its move.
 */
export function campaignHold(input: CampaignHoldInput): CampaignHold | undefined {
  if (input.liveness !== "dead") return undefined;
  const index = input.waves.findIndex((wave) => !wave.pruned && (wave.status === "parked" || wave.status === "failed"));
  if (index < 0 || input.waves.slice(0, index).some((wave) => !wave.pruned && wave.status !== "completed")) return undefined;
  const held = input.waves[index]!;
  if (held.status === "failed") {
    const failed = held.issues
      .filter((issue) => issue.status === "failed")
      .map(({ id, cause = "run", failedDetail: detail }) => {
        const entry: CampaignHoldFailure = { id, cause, move: recoverySentence(FAILURE_CAUSE_FACTS[cause].move, id) };
        const detailLine = failureDetailLine(detail);
        if (detailLine !== undefined) entry.detailLine = detailLine;
        if (detail !== undefined) entry.detail = detail;
        return entry;
      });
    return { state: "failed", wave: index + 1, holding: failed.map((entry) => entry.id), failed };
  }
  const parked = held.issues.filter((issue) => issue.status === "parked");
  const reason = held.reason ?? parked[0]?.reason;
  if (!reason) return undefined;
  const holding = parked.filter((issue) => issue.reason === reason).map((issue) => issue.id);
  const hold: CampaignHold = {
    state: "parked",
    wave: index + 1,
    reason,
    move: recoverySentence(PARK_REASON_FACTS[reason].campaignMove, holding[0] ?? ""),
    holding,
  };
  if (input.stopDetail !== undefined && reason !== "crash" && reason !== "cleared") hold.detail = input.stopDetail;
  return hold;
}
