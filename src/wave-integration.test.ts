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
import { hasParked, readParked } from "./state.ts";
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
