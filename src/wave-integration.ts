/**
 * Integrating a wave (design §6): the whole sequence that lands a drained wave's greens on the base —
 * the first merge pass, the one in-wave retry of each merge collision by the issue's own agent, the
 * late-answer re-admit (design §5 step 3), folding every pass, parking a second collision `conflict`,
 * and marking a merge failure as a failed member. `integrateGreens` (`merge.ts`) is the single pass;
 * this module decides which passes run and what they leave behind. Internal to the campaign: its
 * adapters (the merge pass, the re-run drain, the stop questions, the grace hold) are the campaign's
 * own, passed in.
 */
import type { ResolvedConfig } from "./config.ts";
import { agentSelectionFor } from "./sandbox.ts";
import { parkMergeConflict, type IntegrateResult, type MergeConflict, type integrateGreens } from "./merge.ts";
import { mergeConflictPrompt, perMergeCheckPrompt } from "./loop.ts";
import { defaultFileSet, hasFileSetMarker, ticketProse } from "./fileset.ts";
import { scanParked } from "./state.ts";
import { readCampaign, type CampaignRead } from "./campaign-read.ts";
import { normalize } from "./issue-id.ts";
import { readEventLog, reduceCampaign } from "./status.ts";
import type { Reporter } from "./report.ts";
import type { CampaignStop } from "./campaign-stop.ts";

/**
 * A fresh `live` read of the campaign — the event log and every parked record as they stand now —
 * for a campaign-loop decision about its parked members. Built anew at each decision point (and
 * each grace poll), so it never answers from a stale snapshot. Only `record(id)` reads a record's
 * contents, so a torn record refuses exactly where its contents are needed.
 */
export function freshCampaignRead(cfg: ResolvedConfig): CampaignRead {
  const scan = scanParked(cfg);
  return readCampaign(readEventLog(cfg), scan.records, "live", scan.unreadable);
}

/** Whether `taskId`'s parked record holds a delivered answer; a torn record throws its `Refusal`. */
export const answeredIn = (read: CampaignRead, taskId: string): boolean => read.hasRecord(taskId) && read.record(taskId)?.answer != null;

/**
 * Re-run `taskIds` in this wave and return their outcomes, keyed as `queue` reports them — the
 * campaign's `queue` through its `spawnRun`. `resumeSessions`/`resumePrompts` carry a merge-conflict
 * retry's session and prompt per member (design §6); a late-answer re-admit passes neither.
 */
export type WaveRerun = (
  taskIds: string[],
  resumeSessions: Record<string, string>,
  resumePrompts: Record<string, string>,
) => Promise<Record<string, string>>;

/** The campaign's run context a wave's integration reads and updates. */
export interface WaveIntegrationRun {
  cfg: ResolvedConfig;
  /** One merge pass with its per-merge checks and the merged-base gate (`CampaignDeps.integrate`). */
  integrate: typeof integrateGreens;
  rerun: WaveRerun;
  reporter: Reporter;
  /** The run's stop state: every re-run is a drain, and the stop questions gate the later passes. */
  stop: Pick<CampaignStop, "drain" | "stopRequested" | "stoppingNow">;
  /** The wave in flight, and its per-member outcomes — updated by every re-run and merge failure. */
  state: { index: number; outcomes: Record<string, string> };
  /** The wave-boundary grace hold (design §5 step 5), which a conflict retry's parks get too. */
  hold: (members: string[]) => Promise<void>;
}

/** The per-wave inputs: its members, the plan's length, and whether the merged base is re-gated. */
export interface WaveIntegrationInput {
  tasks: string[];
  total: number;
  /** Re-gate the merged base even though nothing new merges (a redrive of a `red-base` wave, design §7). */
  regate: boolean;
  /** …because a crash left a merge ungated (design §7), which the terminal says. */
  regateUngated: boolean;
  /** A `--now` stop landed before integration: no pass runs. */
  stoppedBeforeIntegration: boolean;
}

/** What a wave's integration — its first pass plus any merge-conflict retry or late-answer pass — left behind. */
export interface CampaignWaveIntegration {
  merged: string[];
  alreadyMerged: string[];
  parked: IntegrateResult["parked"];
  /** The greens a retried merge collided with again — the only collisions that park (design §6). */
  conflictParked: string[];
  /** The greens whose merge failed with no unmerged paths — each now a failed member (design §6). */
  mergeFailed: string[];
}

/**
 * The fileKeys a member's brief declares, for the vetinari-paths check (ADR 0026): its issue fetched
 * now — a human authorizes a `vetinari/` change by editing the issue, so it is never the plan's
 * snapshot — and always resolved with the default, file-level resolver, whatever the project's
 * `fileSet`: the check is about which files the brief names, and a package-scoped resolver's keys are
 * directories. Less nothing (`waivedFiles` waive planning collisions, not this check). Only an
 * explicit marker line declares: with none, the resolver's whole-body fallback would read prose as
 * cites, so the brief declares nothing.
 */
const declaredKeysFor =
  (cfg: ResolvedConfig) =>
  async (taskId: string): Promise<string[]> => {
    const prose = ticketProse(String(await cfg.fetchTask(taskId)));
    if (!hasFileSetMarker(prose)) return [];
    return defaultFileSet()(prose).files;
  };

/**
 * Integrate the wave's greens into the base, retrying each merge collision once (design §6), then
 * re-admitting any parked member answered since the drain (design §5 step 3).
 */
export async function integrateCampaignWave(run: WaveIntegrationRun, wave: WaveIntegrationInput): Promise<CampaignWaveIntegration> {
  const { cfg, reporter, stop, state: s } = run;
  const { tasks, total, regate, regateUngated, stoppedBeforeIntegration } = wave;
  const greens = tasks.filter((t) => s.outcomes[t] === "green");

  if (regateUngated && !stoppedBeforeIntegration)
    reporter.line(`wave ${s.index + 1}/${total}: re-gating — its merges were never gated (the campaign died before its base gate)`);
  const first: IntegrateResult = stoppedBeforeIntegration
    ? { merged: [], alreadyMerged: [], conflicts: [], mergeFailed: [], parked: undefined }
    : await run.integrate(cfg, greens, undefined, s.index, { regate, declaredKeysOf: declaredKeysFor(cfg) });
  let merged = first.merged;
  let alreadyMerged = first.alreadyMerged;
  let parked = first.parked;
  const mergeFailed = [...first.mergeFailed];
  const conflictParked: string[] = [];

  // A later integration pass folds into the wave's result; its collisions park `conflict` (design §6).
  const fold = (pass: IntegrateResult | undefined) => {
    if (!pass) return;
    merged = [...merged, ...pass.merged];
    alreadyMerged = [...alreadyMerged, ...pass.alreadyMerged];
    mergeFailed.push(...pass.mergeFailed);
    parked = pass.parked;
    for (const conflict of pass.conflicts) {
      parkMergeConflict(cfg, conflict);
      conflictParked.push(conflict.taskId);
    }
  };
  // A merge collision is retried once by the issue's own agent before it parks (design §6). Only
  // on a base the first pass left green — a red base outranks it and parks the wave below — and
  // never once a `--now` stop has landed.
  if (first.conflicts.length && !parked && !stop.stoppingNow()) fold(await retryCampaignConflicts(run, first.conflicts));
  // An answer that landed after the drain — past any grace window, during integration — gets one
  // last re-check before the wave can park on it, whatever `parkGraceSeconds` is (design §5 step 3).
  // Only on a green base, and never once any stop is pending.
  if (!parked && !stop.stopRequested()) fold(await readmitLateAnswers(run, tasks));
  // A merge that failed with no unmerged paths is a failed member (design §6): `integrateGreens`
  // logged its `failed`, and its wave resolves as for any failed member.
  for (const t of mergeFailed) s.outcomes[t] = "error(merge failed)";
  return { merged, alreadyMerged, parked, conflictParked, mergeFailed };
}

/**
 * Each collided green is re-admitted into this wave: a `re-admit` just before its spawn (no park,
 * no record, no notice), its last session resumed with the conflict prompt on a resumable provider,
 * else a fresh re-entry carrying the prompt. The retry's own verdict stands; a green goes through a
 * second integration pass — returned here — where only a second collision parks `conflict`.
 */
async function retryCampaignConflicts(run: WaveIntegrationRun, conflicts: MergeConflict[]): Promise<IntegrateResult | undefined> {
  const { cfg, stop, state: s } = run;
  const retry = conflicts.map((conflict) => conflict.taskId);
  const { resumable } = agentSelectionFor(cfg);
  const { sessions } = reduceCampaign(readEventLog(cfg));
  const retrySessions: Record<string, string> = {};
  const retryPrompts: Record<string, string> = {};
  for (const conflict of conflicts) {
    // A merge undone because a `perMerge` gate went red on it (#617) carries the gate and its output.
    const check = conflict.gate ? { gate: conflict.gate, detail: conflict.detail } : {};
    cfg.log.log("re-admit", { taskId: conflict.taskId, reason: "conflict", paths: conflict.paths, base: conflict.base, ...check });
    const sid = resumable ? sessions.get(normalize(conflict.taskId)) : undefined;
    if (sid) retrySessions[conflict.taskId] = sid;
    retryPrompts[conflict.taskId] = conflict.gate
      ? perMergeCheckPrompt(conflict.gate, conflict.detail, conflict.base, cfg.baseBranch, conflict.paths)
      : mergeConflictPrompt(conflict.paths, conflict.base, cfg.baseBranch);
  }
  const ran = await stop.drain(() => run.rerun(retry, retrySessions, retryPrompts));
  s.outcomes = { ...s.outcomes, ...ran };
  await run.hold(retry);
  const retriedGreens = retry.filter((t) => s.outcomes[t] === "green");
  if (retriedGreens.length && !stop.stoppingNow())
    return run.integrate(cfg, retriedGreens, undefined, s.index, { declaredKeysOf: declaredKeysFor(cfg) });
  return undefined;
}

/**
 * The final re-check before a wave parks on its parked members (design §5 step 3): each one whose
 * record has since been answered re-runs with its answer in this wave, and its green goes through
 * one more integration pass — returned here, as `retryCampaignConflicts` returns its own. A member
 * answered after this check is left to `answer`'s own path, so nothing loops.
 */
async function readmitLateAnswers(run: WaveIntegrationRun, tasks: string[]): Promise<IntegrateResult | undefined> {
  const { cfg, stop, state: s } = run;
  // An `outdated-agent` member (#444) has nothing to answer.
  const read = freshCampaignRead(cfg);
  const outdatedAgentIds = new Set(read.records.filter((r) => r.reason === "outdated-agent").map((r) => normalize(r.taskId)));
  const answered = tasks.filter((t) => s.outcomes[t] === "parked" && !outdatedAgentIds.has(normalize(t)) && answeredIn(read, t));
  if (!answered.length) return undefined;
  const ran = await stop.drain(() => run.rerun(answered, {}, {}));
  s.outcomes = { ...s.outcomes, ...ran };
  const greens = answered.filter((t) => s.outcomes[t] === "green");
  if (greens.length && !stop.stoppingNow()) return run.integrate(cfg, greens, undefined, s.index, { declaredKeysOf: declaredKeysFor(cfg) });
  return undefined;
}
