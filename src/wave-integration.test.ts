import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ResolvedConfig } from "./config.ts";
import type { IntegrateResult } from "./merge.ts";
import { loggerForRun } from "./log.ts";
import { makeReporter } from "./report.ts";
import { readEventLog } from "./event-log.ts";
import { answerParked, hasParked, readParked, writeParkedRecord } from "./state.ts";
import { integrateCampaignWave, type WaveIntegrationRun } from "./wave-integration.ts";

const waveCfg = (): ResolvedConfig => {
  const stateDir = join(mkdtempSync(join(tmpdir(), "vetinari-wave-integration-")), ".vetinari.local");
  mkdirSync(stateDir, { recursive: true });
  const logFile = join(stateDir, "orchestrator.jsonl");
  return {
    project: "harness",
    stateDir,
    parkedDir: join(stateDir, "parked"),
    logFile,
    baseBranch: "base",
    branchPrefix: "agent/",
    log: loggerForRun({ logFile }),
    fetchTask: async () => "",
  } as unknown as ResolvedConfig;
};

const pass = (r: Partial<IntegrateResult>): IntegrateResult => ({ merged: [], alreadyMerged: [], conflicts: [], mergeFailed: [], ...r });

const conflictOn = (taskId: string) => ({ taskId, paths: ["f.txt"], base: "abc1234", detail: "CONFLICT" });

/**
 * A wave-integration run over `outcomes` with only the agent turn and the merge pass faked: each
 * `integrate` call takes the next of `passes` (recording the greens it was handed), and each re-run
 * answers from `rerunOutcome` (recording who re-ran, with what sessions and prompts).
 */
const fakeRun = (
  outcomes: Record<string, string>,
  passes: Partial<IntegrateResult>[],
  rerunOutcome: (id: string) => string = () => "green",
  stopState: { requested?: boolean; now?: boolean } = {},
) => {
  const cfg = waveCfg();
  const integrated: string[][] = [];
  const reruns: { ids: string[]; prompts: Record<string, string> }[] = [];
  const held: string[][] = [];
  let drains = 0;
  const run: WaveIntegrationRun = {
    cfg,
    integrate: async (_cfg, greens) => {
      integrated.push(greens);
      return pass(passes[integrated.length - 1] ?? { merged: greens });
    },
    rerun: async (ids, _sessions, prompts) => {
      reruns.push({ ids, prompts });
      return Object.fromEntries(ids.map((id) => [id, rerunOutcome(id)]));
    },
    reporter: makeReporter({ json: false, out: () => {} }),
    stop: {
      drain: async (fn) => {
        drains++;
        return fn();
      },
      stopRequested: () => !!stopState.requested || !!stopState.now,
      stoppingNow: () => !!stopState.now,
    },
    state: { index: 0, outcomes },
    hold: async (members) => void held.push(members),
  };
  return { cfg, run, integrated, reruns, held, drains: () => drains };
};

const wave = (tasks: string[], over: Partial<Parameters<typeof integrateCampaignWave>[1]> = {}) => ({
  tasks,
  total: 1,
  regate: false,
  regateUngated: false,
  stoppedBeforeIntegration: false,
  ...over,
});

test("a clean first pass merges every green in one pass, re-running nothing and parking nothing", async () => {
  const { run, integrated, reruns } = fakeRun({ "101": "green", "102": "green" }, [{ merged: ["101", "102"] }]);

  const result = await integrateCampaignWave(run, wave(["101", "102"]));

  assert.deepEqual(result, { merged: ["101", "102"], alreadyMerged: [], parked: undefined, conflictParked: [], mergeFailed: [] });
  assert.deepEqual(integrated, [["101", "102"]]);
  assert.deepEqual(reruns, []);
});

test("a merge collision is re-run once by its own agent with the conflict prompt, and its green merges on a second pass", async () => {
  const { cfg, run, integrated, reruns, held } = fakeRun({ "101": "green", "102": "green" }, [
    { merged: ["101"], conflicts: [conflictOn("102")] },
    { merged: ["102"] },
  ]);

  const result = await integrateCampaignWave(run, wave(["101", "102"]));

  assert.deepEqual(result, { merged: ["101", "102"], alreadyMerged: [], parked: undefined, conflictParked: [], mergeFailed: [] });
  assert.deepEqual(integrated, [["101", "102"], ["102"]], "the retried green goes through a second pass");
  assert.deepEqual(
    reruns.map((r) => r.ids),
    [["102"]],
  );
  assert.match(reruns[0].prompts["102"], /f\.txt/, "the retry's prompt names the conflicted path");
  assert.deepEqual(held, [["102"]], "the retry's parks get the grace hold");
  const readmit = readEventLog(cfg).find((e) => e.event === "re-admit");
  assert.deepEqual(readmit && { taskId: readmit.taskId, reason: (readmit as { reason?: string }).reason }, {
    taskId: "102",
    reason: "conflict",
  });
  assert.equal(hasParked(cfg, "102"), false, "a first collision parks nothing");
});

test("a retried merge that collides again parks `conflict` and holds the member", async () => {
  const { cfg, run, reruns } = fakeRun({ "101": "green", "102": "green" }, [
    { merged: ["101"], conflicts: [conflictOn("102")] },
    { conflicts: [conflictOn("102")] },
  ]);

  const result = await integrateCampaignWave(run, wave(["101", "102"]));

  assert.deepEqual(result.merged, ["101"]);
  assert.deepEqual(result.conflictParked, ["102"]);
  assert.equal(reruns.length, 1, "a collision is retried once, never twice");
  assert.equal(readParked(cfg, "102", { requireSession: false }).reason, "conflict");
  assert.ok(readEventLog(cfg).some((e) => e.event === "parked" && e.taskId === "102" && e.reason === "conflict"));
});

test("a red base on the retry pass parks the wave red-base and skips the late re-admit", async () => {
  const { cfg, run, reruns } = fakeRun({ "101": "green", "102": "green", "103": "parked" }, [
    { merged: ["101"], conflicts: [conflictOn("102")] },
    { merged: ["102"], parked: { reason: "red-base", detail: "GATE FAILED" } },
  ]);
  writeParkedRecord(cfg, { taskId: "103", reason: "question", branch: "agent/103", question: "which way?" });
  answerParked(cfg, "103", "left");

  const result = await integrateCampaignWave(run, wave(["101", "102", "103"]));

  assert.deepEqual(result.merged, ["101", "102"]);
  assert.deepEqual(result.parked, { reason: "red-base", detail: "GATE FAILED" });
  assert.deepEqual(
    reruns.map((r) => r.ids),
    [["102"]],
    "the answered 103 is not re-admitted onto a red base",
  );
});

test("a red first-pass base outranks a collision: no retry is run", async () => {
  const { run, reruns } = fakeRun({ "101": "green", "102": "green" }, [
    { merged: ["101"], conflicts: [conflictOn("102")], parked: { reason: "red-base", detail: "GATE FAILED" } },
  ]);

  const result = await integrateCampaignWave(run, wave(["101", "102"]));

  assert.deepEqual(result.parked, { reason: "red-base", detail: "GATE FAILED" });
  assert.deepEqual(result.conflictParked, []);
  assert.deepEqual(reruns, []);
});

test("a merge that fails with no unmerged paths becomes a failed member, never retried", async () => {
  const outcomes = { "101": "green", "102": "green" };
  const { run, reruns } = fakeRun(outcomes, [{ merged: ["101"], mergeFailed: ["102"] }]);

  const result = await integrateCampaignWave(run, wave(["101", "102"]));

  assert.deepEqual(result.mergeFailed, ["102"]);
  assert.equal(run.state.outcomes["102"], "error(merge failed)");
  assert.deepEqual(reruns, []);
});

/** Park `taskId` on a question and deliver its answer — an answer landing after the drain. */
const answerLate = (cfg: ResolvedConfig, taskId: string) => {
  writeParkedRecord(cfg, { taskId, reason: "question", branch: `agent/${taskId}`, question: "which way?" });
  answerParked(cfg, taskId, "left");
};

test("a park answered after the drain is re-admitted with its answer and its green merges on one more pass", async () => {
  const { cfg, run, integrated, reruns } = fakeRun({ "101": "green", "102": "parked" }, [{ merged: ["101"] }, { merged: ["102"] }]);
  answerLate(cfg, "102");

  const result = await integrateCampaignWave(run, wave(["101", "102"]));

  assert.deepEqual(result.merged, ["101", "102"]);
  assert.deepEqual(integrated, [["101"], ["102"]]);
  assert.deepEqual(reruns, [{ ids: ["102"], prompts: {} }], "a re-admit carries no conflict prompt: the answer is its prompt");
  assert.equal(run.state.outcomes["102"], "green");
});

test("a late re-admit skips an answered `outdated-agent` member and re-runs only the answerable one", async () => {
  const outcomes = { "101": "green", "102": "parked", "103": "parked" };
  const { cfg, run, integrated, reruns } = fakeRun(outcomes, [{ merged: ["101"] }, { merged: ["102"] }]);
  answerLate(cfg, "102");
  writeParkedRecord(cfg, { taskId: "103", reason: "outdated-agent", branch: "agent/103", question: "rebuild" });
  answerParked(cfg, "103", "rebuilt");

  const result = await integrateCampaignWave(run, wave(["101", "102", "103"]));

  assert.deepEqual(reruns, [{ ids: ["102"], prompts: {} }]);
  assert.deepEqual(integrated, [["101"], ["102"]]);
  assert.deepEqual(result.merged, ["101", "102"]);
  assert.equal(run.state.outcomes["103"], "parked");
});

test("a late re-admit's collision parks `conflict` at once, with no retry", async () => {
  const { cfg, run, reruns } = fakeRun({ "101": "green", "102": "parked" }, [{ merged: ["101"] }, { conflicts: [conflictOn("102")] }]);
  answerLate(cfg, "102");

  const result = await integrateCampaignWave(run, wave(["101", "102"]));

  assert.deepEqual(result.conflictParked, ["102"]);
  assert.equal(reruns.length, 1, "only the re-admit ran — its collision is not retried");
  assert.equal(readParked(cfg, "102", { requireSession: false }).reason, "conflict");
});

test("under a --now stop neither the conflict retry nor the late re-admit runs", async () => {
  const { cfg, run, integrated, reruns } = fakeRun(
    { "101": "green", "102": "green", "103": "parked" },
    [{ merged: ["101"], conflicts: [conflictOn("102")] }],
    () => "green",
    { now: true },
  );
  answerLate(cfg, "103");

  const result = await integrateCampaignWave(run, wave(["101", "102", "103"]));

  assert.deepEqual(result.merged, ["101"]);
  assert.deepEqual(integrated, [["101", "102"]]);
  assert.deepEqual(reruns, []);
});

test("a --now stop that landed before integration runs no pass at all", async () => {
  const { run, integrated } = fakeRun({ "101": "green" }, [], () => "green", { now: true });

  const result = await integrateCampaignWave(run, wave(["101"], { stoppedBeforeIntegration: true }));

  assert.deepEqual(result, { merged: [], alreadyMerged: [], parked: undefined, conflictParked: [], mergeFailed: [] });
  assert.deepEqual(integrated, []);
});

test("under a graceful stop the conflict retry runs to its verdict as part of the drain, but the late re-admit does not", async () => {
  const { cfg, run, integrated, reruns, drains } = fakeRun(
    { "101": "green", "102": "green", "103": "parked" },
    [{ merged: ["101"], conflicts: [conflictOn("102")] }, { merged: ["102"] }],
    () => "green",
    { requested: true },
  );
  answerLate(cfg, "103");

  const result = await integrateCampaignWave(run, wave(["101", "102", "103"]));

  assert.deepEqual(result.merged, ["101", "102"]);
  assert.deepEqual(integrated, [["101", "102"], ["102"]]);
  assert.deepEqual(
    reruns.map((r) => r.ids),
    [["102"]],
    "only the retry re-ran; the answered 103 waits",
  );
  assert.equal(drains(), 1, "the retry's re-run is a drain");
});
