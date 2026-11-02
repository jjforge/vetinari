// Tests for a campaign's roll-ups (campaign-rollup.ts), each built off an event-log fixture
// through `buildStatus`, never a hand-built status, so every case is a state the real fold emits.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ResolvedConfig } from "./config.ts";
import { campaignRollup } from "./campaign-rollup.ts";
import { buildStatus, type CampaignStatus, liveWaves } from "./dashboard-status.ts";
import { redriveAllowed } from "./dashboard-visual-state.ts";
import { writeParkedRecord } from "./state.ts";
import { event } from "./event-log.ts";

/** A project's status off `events` (and any parked records `parked` names), read the way the
 * dashboard reads it. */
const statusOf = (events: unknown[], parked: string[] = []): CampaignStatus => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-rollup-"));
  mkdirSync(join(dir, "logs"), { recursive: true });
  mkdirSync(join(dir, "parked"), { recursive: true });
  writeFileSync(join(dir, "logs", "orchestrator.jsonl"), events.map((e) => JSON.stringify(e)).join("\n") + (events.length ? "\n" : ""));
  const cfg = {
    project: "demo",
    stateDir: dir,
    parkedDir: join(dir, "parked"),
    logFile: join(dir, "logs", "orchestrator.jsonl"),
  } as ResolvedConfig;
  for (const taskId of parked) writeParkedRecord(cfg, { taskId, reason: "question", branch: `agent/${taskId}`, question: "Which?" });
  return buildStatus(cfg);
};

/** Wave 1 pruned empty before the loop ran, then wave 2 (loop-facing index 0) in flight. */
const prunedFirstWaveRunning = [
  event("campaign-start", { ts: "2026-11-02T08:00:00.000Z", waves: [["101"], ["201"], ["301"]], slots: 1 }),
  event("prune", { ts: "2026-11-02T08:01:00.000Z", target: "101", removed: ["101"], dropped: [] }),
  event("wave-start", { ts: "2026-11-02T08:02:00.000Z", index: 0, tasks: ["201"] }),
  event("spawn", { ts: "2026-11-02T08:03:00.000Z", taskId: "201" }),
];

test("after a prune empties wave 1, the wave in flight is numbered over every display wave", () => {
  const rollup = campaignRollup(statusOf(prunedFirstWaveRunning));
  assert.equal(rollup.waveInFlight?.number, 2);
  assert.equal(rollup.waveCount, 3);
  assert.equal(rollup.liveWaveCount, 2);
});

test("a parked record that outlived its log reads `parked` with records, while the bare fold stays `unstarted`", () => {
  const rollup = campaignRollup(statusOf([], ["601"]));
  assert.equal(rollup.withRecords, "parked");
  assert.equal(rollup.fold, "unstarted");
});

test("a failed fold stays `failed` with records, a park beside it notwithstanding", () => {
  const rollup = campaignRollup(
    statusOf(
      [
        event("campaign-start", { ts: "2026-11-02T08:00:00.000Z", waves: [["101", "102"]], slots: 2 }),
        event("wave-start", { ts: "2026-11-02T08:01:00.000Z", index: 0, tasks: ["101", "102"] }),
        event("spawn", { ts: "2026-11-02T08:02:00.000Z", taskId: "101" }),
        event("spawn", { ts: "2026-11-02T08:02:01.000Z", taskId: "102" }),
        event("failed", { ts: "2026-11-02T08:03:00.000Z", taskId: "101" }),
        event("parked", { ts: "2026-11-02T08:04:00.000Z", taskId: "102", reason: "question", detail: "Which?" }),
      ],
      ["102"],
    ),
  );
  assert.equal(rollup.fold, "failed");
  assert.equal(rollup.withRecords, "failed");
});

test("the counts per issue state and the plan's issue count leave out pruned issues", () => {
  const rollup = campaignRollup(
    statusOf([
      event("campaign-start", { ts: "2026-11-02T08:00:00.000Z", waves: [["101", "102"], ["201"], ["301"]], slots: 2 }),
      event("prune", { ts: "2026-11-02T08:01:00.000Z", target: "102", removed: ["102", "301"], dropped: [] }),
      event("wave-start", { ts: "2026-11-02T08:02:00.000Z", index: 0, tasks: ["101"] }),
      event("spawn", { ts: "2026-11-02T08:03:00.000Z", taskId: "101" }),
    ]),
  );
  assert.deepEqual(rollup.counts, { unstarted: 1, running: 1, parked: 0, completed: 0, failed: 0 });
  assert.equal(rollup.issueCount, 2);
});

test("while a wave is parked no wave is in flight, and the next wave to run is the parked one", () => {
  const rollup = campaignRollup(
    statusOf([
      ...prunedFirstWaveRunning,
      event("green", { ts: "2026-11-02T08:04:00.000Z", taskId: "201", branch: "agent/201", commits: [] }),
      event("merged", { ts: "2026-11-02T08:05:00.000Z", taskId: "201" }),
      event("wave-done", { ts: "2026-11-02T08:06:00.000Z", index: 0, merged: ["201"] }),
      event("wave-start", { ts: "2026-11-02T08:07:00.000Z", index: 1, tasks: ["301"] }),
      event("spawn", { ts: "2026-11-02T08:08:00.000Z", taskId: "301" }),
      event("parked", { ts: "2026-11-02T08:09:00.000Z", taskId: "301", reason: "question", detail: "Which?" }),
    ]),
  );
  assert.equal(rollup.fold, "parked");
  assert.equal(rollup.waveInFlight, undefined);
  assert.equal(rollup.nextToRun?.number, 3);
  assert.deepEqual(
    rollup.nextToRun?.wave.issues.map((issue) => issue.issueNumber),
    ["301"],
  );
});

test("a fully pruned plan keeps its display waves but has nothing live: no wave to run, no issues", () => {
  const rollup = campaignRollup(
    statusOf([
      event("campaign-start", { ts: "2026-11-02T08:00:00.000Z", waves: [["101"], ["201"]], slots: 1 }),
      event("prune", { ts: "2026-11-02T08:01:00.000Z", target: "101", removed: ["101", "201"], dropped: [] }),
    ]),
  );
  assert.equal(rollup.waveCount, 2);
  assert.equal(rollup.liveWaveCount, 0);
  assert.equal(rollup.issueCount, 0);
  assert.equal(rollup.waveInFlight, undefined);
  assert.equal(rollup.nextToRun, undefined);
});

// `/status`, the project page's redrive gate and the redrive route read the bare fold, so neither
// an empty log with a record nor a fully pruned plan reads as a held campaign there: `/status`
// says UNSTARTED and both redrive gates refuse, as on the base branch.
for (const [name, events, parked] of [
  ["an empty live log with a parked record", [], ["601"]],
  [
    "a fully pruned plan",
    [
      event("campaign-start", { ts: "2026-11-02T08:00:00.000Z", waves: [["101"], ["201"]], slots: 1 }),
      event("prune", { ts: "2026-11-02T08:01:00.000Z", target: "101", removed: ["101", "201"], dropped: [] }),
    ],
    [],
  ],
] as const) {
  test(`the bare fold the gateway and both redrive gates read is \`unstarted\` for ${name}, so redrive refuses`, () => {
    const status = statusOf([...events], [...parked]);
    const { fold } = campaignRollup(status);
    assert.equal(fold, "unstarted");
    assert.deepEqual(redriveAllowed(fold, false, liveWaves(status)), { allowed: false, reason: "no campaign to redrive" });
  });
}
