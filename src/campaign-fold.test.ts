// The campaign fold's own tests (ADR 0019): replay an event log through `reduceCampaign` and
// assert each issue's derived state — its lifecycle and every per-issue field the fold returns —
// plus the plan-level facts the scenario turns on. The wider reader tests live in
// `dashboard-lifecycle.test.ts`; these pin the fold's per-issue bookkeeping, one scenario each.
import test from "node:test";
import assert from "node:assert/strict";
import { campaignSettled, issueLifecycle, reduceCampaign, waveState, type ReducedCampaign } from "./campaign-fold.ts";
import { event } from "./event-log.ts";

/** Everything the fold derived about one issue, gathered from the returned maps and sets. Absent
 * values and false flags are left out, so an expected literal names only what is set. */
function issueState(r: ReducedCampaign, id: string, opts: { alive?: boolean } = {}): Record<string, unknown> {
  const state: Record<string, unknown> = {
    lifecycle: issueLifecycle(r, id, opts),
    outcome: r.outcomes.get(id),
    detail: r.details.get(id),
    session: r.sessions.get(id),
    title: r.titles.get(id),
    mergedAt: r.mergedAt.get(id),
    pendingGreen: r.pendingGreen.has(id),
    answered: r.answered.has(id),
    conflictParked: r.conflictParked.has(id),
    pruned: r.pruned.has(id),
    grafted: r.grafted.has(id),
  };
  return Object.fromEntries(Object.entries(state).filter(([, v]) => v !== undefined && v !== false));
}

test("a question-parked issue pruned then grafted back is no longer pruned, reads grafted and unstarted, and shows its chip once in the wave it joined (#662)", () => {
  const reduced = reduceCampaign([
    event("campaign-start", { ts: "t0", waves: [["1"], ["2"], ["3"]], slots: 2, titles: { "2": "Two" } }),
    event("wave-start", { ts: "t1", index: 0, tasks: ["1"] }),
    event("wave-done", { ts: "t2", index: 0, merged: ["1"] }),
    event("wave-start", { ts: "t3", index: 1, tasks: ["2"] }),
    event("parked", { ts: "t4", taskId: "2", reason: "question" }),
    event("campaign-parked", { ts: "t5", reason: "question" }),
    event("prune", { ts: "t6", target: "2", removed: ["2"], dropped: ["2"] }),
    event("graft", { ts: "t7", ids: ["2"], blockedBy: {}, fileKeys: {} }),
  ]);
  assert.deepEqual(issueState(reduced, "2"), {
    lifecycle: { state: "unstarted" },
    detail: "Grafted into the campaign",
    title: "Two",
    grafted: true,
  });
  assert.deepEqual(issueState(reduced, "1"), {
    lifecycle: { state: "completed" },
    outcome: "completed",
    detail: "Merged into base",
    mergedAt: "t2",
  });
  // Its chip moved: once in the layout, in the wave it joined, with the wave it left gone.
  assert.deepEqual(reduced.waves, [["1"], ["3"], ["2"]]);
  assert.deepEqual(reduced.layout, [["1"], ["3"], ["2"]]);
  assert.equal(reduced.startedWaves, 1);
});

test("a prune that empties a started wave leaves the pruned issue in its display wave and the next wave unstarted (#635)", () => {
  const reduced = reduceCampaign([
    event("campaign-start", { ts: "t0", waves: [["1"], ["2"], ["3"]], slots: 2 }),
    event("wave-start", { ts: "t1", index: 0, tasks: ["1"] }),
    event("wave-done", { ts: "t2", index: 0, merged: ["1"] }),
    event("wave-start", { ts: "t3", index: 1, tasks: ["2"] }),
    event("parked", { ts: "t4", taskId: "2", reason: "question" }),
    event("campaign-parked", { ts: "t5", reason: "question" }),
    event("prune", { ts: "t6", target: "2", removed: ["2"], dropped: ["2"] }),
  ]);
  assert.deepEqual(issueState(reduced, "2"), {
    lifecycle: { state: "parked", reason: "question" },
    outcome: "parked",
    detail: "Pruned out of the campaign",
    pruned: true,
  });
  assert.deepEqual(issueState(reduced, "3"), { lifecycle: { state: "unstarted" } });
  assert.deepEqual(reduced.waves, [["1"], ["3"]]);
  assert.deepEqual(reduced.layout, [["1"], ["2"], ["3"]]);
  // Only wave 0 started: the prune emptied wave 1, and #3's wave never had a `wave-start`.
  assert.equal(reduced.startedWaves, 1);
});

test("a park, its answer and the re-admit's spawn move the issue parked → answered → running, keeping its session", () => {
  const parkedAndAnswered = [
    event("campaign-start", { ts: "t0", waves: [["7"]], slots: 1 }),
    event("wave-start", { ts: "t1", index: 0, tasks: ["7"] }),
    event("spawn", { ts: "t2", taskId: "7", running: 1, left: 0 }),
    event("turn", { ts: "t3", taskId: "7", turn: 0, summary: "asked", sessionId: "s-1" }),
    event("parked", { ts: "t4", taskId: "7", reason: "question", detail: "which API?" }),
    event("answered", { ts: "t5", taskId: "7", source: "cli" }),
  ];
  const answered = reduceCampaign(parkedAndAnswered);
  assert.deepEqual(issueState(answered, "7"), {
    lifecycle: { state: "parked", reason: "question" },
    outcome: "parked",
    detail: "Parked: which API?",
    session: "s-1",
    answered: true,
  });
  // A live campaign owns the re-admit, so the answered park reads running there.
  assert.deepEqual(issueLifecycle(answered, "7", { alive: true }), { state: "running" });

  const readmitted = reduceCampaign([...parkedAndAnswered, event("spawn", { ts: "t6", taskId: "7", running: 1, left: 0 })]);
  assert.deepEqual(issueState(readmitted, "7"), {
    lifecycle: { state: "running" },
    outcome: "running",
    detail: "Running in an agent slot (1 active, 0 waiting)",
    session: "s-1",
  });
  assert.equal(readmitted.parkReasons.has("7"), false);

  const merged = reduceCampaign([
    ...parkedAndAnswered,
    event("spawn", { ts: "t6", taskId: "7", running: 1, left: 0 }),
    event("green", { ts: "t7", taskId: "7", branch: "agent/7", commits: [] }),
    event("merged", { ts: "t8", taskId: "7" }),
  ]);
  assert.deepEqual(issueState(merged, "7"), {
    lifecycle: { state: "completed" },
    outcome: "completed",
    detail: "Merged into base",
    session: "s-1",
    mergedAt: "t8",
  });
});

test("a conflict park holds its green out of the base and its wave open until the issue re-merges", () => {
  const held = [
    event("campaign-start", { ts: "t0", waves: [["5", "6"]], slots: 2 }),
    event("wave-start", { ts: "t1", index: 0, tasks: ["5", "6"] }),
    event("green", { ts: "t2", taskId: "5", branch: "agent/5", commits: [] }),
    event("merged", { ts: "t3", taskId: "5" }),
    event("green", { ts: "t4", taskId: "6", branch: "agent/6", commits: [] }),
    event("parked", { ts: "t5", taskId: "6", reason: "conflict", detail: "CONFLICT a.ts" }),
    event("wave-done", { ts: "t6", index: 0, merged: ["5"] }),
  ];
  const parked = reduceCampaign(held);
  assert.deepEqual(issueState(parked, "6"), {
    lifecycle: { state: "parked", reason: "conflict" },
    outcome: "running",
    detail: "Parked on a merge conflict — resolve the conflict",
    pendingGreen: true,
    conflictParked: true,
  });
  // The conflict-parked member keeps its wave open, so a redrive re-enters it.
  assert.deepEqual([...parked.closedWaves], []);
  assert.equal(parked.currentWave, 0);

  const remerged = reduceCampaign([
    ...held,
    event("wave-start", { ts: "t7", index: 0, tasks: ["6"] }),
    event("wave-done", { ts: "t8", index: 0, merged: ["5", "6"] }),
  ]);
  assert.deepEqual(issueState(remerged, "6"), {
    lifecycle: { state: "completed" },
    outcome: "completed",
    detail: "Merged into base",
    mergedAt: "t8",
  });
  // #5 merged first, so the later wave-done keeps its original stamp.
  assert.equal(remerged.mergedAt.get("5"), "t3");
  assert.deepEqual([...remerged.closedWaves], [0]);
  assert.equal(remerged.currentWave, -1);
});

test("a red base parks the wave while its merged members stay completed; a member's re-merge lifts its hold", () => {
  const events = [
    event("campaign-start", { ts: "t0", waves: [["1", "2"], ["3"]], slots: 2 }),
    event("wave-start", { ts: "t1", index: 0, tasks: ["1", "2"] }),
    event("green", { ts: "t2", taskId: "1", branch: "agent/1", commits: [] }),
    event("merged", { ts: "t3", taskId: "1" }),
    event("green", { ts: "t4", taskId: "2", branch: "agent/2", commits: [] }),
    event("merged", { ts: "t5", taskId: "2" }),
    event("base-gate", { ts: "t6", index: 0, green: false, detail: "red" }),
    event("campaign-parked", { ts: "t7", index: 0, reason: "red-base", detail: "red" }),
  ];
  const reduced = reduceCampaign(events);
  for (const [id, ts] of [
    ["1", "t3"],
    ["2", "t5"],
  ]) {
    assert.deepEqual(issueState(reduced, id), {
      lifecycle: { state: "completed" },
      outcome: "completed",
      detail: "Merged into base",
      mergedAt: ts,
    });
  }
  assert.deepEqual([...reduced.redBase].sort(), ["1", "2"]);
  assert.equal(reduced.parkedWave, 0);
  assert.equal(reduced.inFlightWave, -1);
  assert.equal(reduced.ungatedMerge, false);
  const wave = reduced.waves[0].map((id) => ({ status: issueLifecycle(reduced, id).state }));
  assert.equal(waveState(wave, { redBase: true }), "parked");
  assert.equal(campaignSettled(events), false);

  const lifted = reduceCampaign([...events, event("merged", { ts: "t8", taskId: "1" })]);
  assert.deepEqual([...lifted.redBase], ["2"]);
  assert.equal(lifted.mergedAt.get("1"), "t3");
  assert.equal(lifted.ungatedMerge, true);
});

test("a dead run with no stop marker crash-folds its in-flight issue to parked{crash}, never its pending green", () => {
  const events = [
    event("campaign-start", { ts: "t0", waves: [["1", "2", "3"]], slots: 3 }),
    event("wave-start", { ts: "t1", index: 0, tasks: ["1", "2", "3"] }),
    event("spawn", { ts: "t2", taskId: "1", running: 1, left: 2 }),
    event("turn", { ts: "t3", taskId: "1", turn: 0, summary: "working", sessionId: "s-1" }),
    event("spawn", { ts: "t4", taskId: "2", running: 2, left: 1 }),
    event("green", { ts: "t5", taskId: "2", branch: "agent/2", commits: [] }),
  ];
  const dead = reduceCampaign(events, { alive: false });
  assert.deepEqual(issueState(dead, "1"), {
    lifecycle: { state: "parked", reason: "crash" },
    outcome: "parked",
    detail: "Crashed — the run died with no verdict; redrive",
    session: "s-1",
  });
  assert.equal(dead.parkReasons.get("1"), "crash");
  assert.deepEqual(issueState(dead, "2"), {
    lifecycle: { state: "running" },
    outcome: "running",
    detail: "Green on agent/2 — pending merge onto the base",
    pendingGreen: true,
  });
  assert.deepEqual(issueState(dead, "3"), { lifecycle: { state: "unstarted" } });

  // A live or unknown run never crash-folds.
  for (const reduced of [reduceCampaign(events), reduceCampaign(events, { alive: true })]) {
    assert.deepEqual(issueLifecycle(reduced, "1"), { state: "running" });
    assert.equal(reduced.parkReasons.has("1"), false);
  }
  // A stop marker since the latest wave-start means a clean stop, not a crash.
  const stopped = reduceCampaign([...events, event("campaign-parked", { ts: "t6", index: 0, reason: "question" })], {
    alive: false,
  });
  assert.deepEqual(issueLifecycle(stopped, "1"), { state: "running" });
});

test("a failed issue carries its failure cause — merge after a pending green, run otherwise — and its latest failed event's detail line", () => {
  const start = [
    event("campaign-start", { ts: "t0", waves: [["685"]], slots: 1 }),
    event("wave-start", { ts: "t1", index: 0, tasks: ["685"] }),
    event("spawn", { ts: "t2", taskId: "685", running: 1, left: 0 }),
  ];
  const green = event("green", { ts: "t3", taskId: "685", branch: "agent/685", commits: [] });
  const mergeFailed = reduceCampaign([
    ...start,
    green,
    event("failed", { ts: "t4", taskId: "685", detail: "error: Your local changes…\nAborting" }),
  ]);
  assert.deepEqual(issueState(mergeFailed, "685"), {
    lifecycle: { state: "failed", cause: "merge" },
    outcome: "failed",
    detail: "Failed (merge): error: Your local changes…",
    pendingGreen: true,
  });

  const runFailed = reduceCampaign([...start, event("failed", { ts: "t4", taskId: "685", detail: "run exited 1" })]);
  assert.deepEqual(issueState(runFailed, "685"), {
    lifecycle: { state: "failed", cause: "run" },
    outcome: "failed",
    detail: "Failed (run): run exited 1",
  });

  const bare = reduceCampaign([...start, event("failed", { ts: "t4", taskId: "685" })]);
  assert.equal(bare.details.get("685"), "Failed (run)");
});

test("an override re-run of a merge failure that fails again fails as run", () => {
  const reduced = reduceCampaign([
    event("campaign-start", { ts: "t0", waves: [["685"]], slots: 1 }),
    event("wave-start", { ts: "t1", index: 0, tasks: ["685"] }),
    event("spawn", { ts: "t2", taskId: "685", running: 1, left: 0 }),
    event("green", { ts: "t3", taskId: "685", branch: "agent/685", commits: [] }),
    event("failed", { ts: "t4", taskId: "685", detail: "error: Your local changes…" }),
    event("spawn", { ts: "t5", taskId: "685", running: 1, left: 0 }),
    event("failed", { ts: "t6", taskId: "685", detail: "gate red" }),
  ]);
  assert.deepEqual(issueLifecycle(reduced, "685"), { state: "failed", cause: "run" });
  assert.equal(reduced.details.get("685"), "Failed (run): gate red");
});
