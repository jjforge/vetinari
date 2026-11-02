import test from "node:test";
import assert from "node:assert/strict";
import { event } from "./event-log.ts";
import type { ParkedRecord } from "./state.ts";
import { readCampaign } from "./campaign-read.ts";

// A crashed wave: 801 parked on a question and was answered, 802 still in flight when the log ends
// with no stop marker. Whether the run is still there is the liveness mode's to say.
const crashedWithAnsweredPark = [
  event("campaign-start", { ts: "2026-09-02T04:00:00.000Z", waves: [["801", "802"], ["803"]], slots: 2 }),
  event("wave-start", { ts: "2026-09-02T04:01:00.000Z", index: 0, tasks: ["801", "802"] }),
  event("spawn", { ts: "2026-09-02T04:02:00.000Z", taskId: "801", running: 1, left: 1 }),
  event("spawn", { ts: "2026-09-02T04:02:01.000Z", taskId: "802", running: 2, left: 0 }),
  event("parked", { ts: "2026-09-02T04:10:00.000Z", taskId: "801", reason: "question", detail: "Which?" }),
  event("answered", { ts: "2026-09-02T04:20:00.000Z", taskId: "801", source: "ui" }),
];

test("readCampaign under `live` reads an answered park running and leaves an in-flight issue running", () => {
  const read = readCampaign(crashedWithAnsweredPark, [], "live");
  assert.deepEqual(read.lifecycle("801"), { state: "running" });
  assert.deepEqual(read.lifecycle("802"), { state: "running" });
});

test("readCampaign under `dead` keeps an answered park parked and crash-folds an in-flight issue", () => {
  const read = readCampaign(crashedWithAnsweredPark, [], "dead");
  assert.deepEqual(read.lifecycle("801"), { state: "parked", reason: "question" });
  assert.deepEqual(read.lifecycle("802"), { state: "parked", reason: "crash" });
});

test("readCampaign under `unknown` applies neither the answered overlay nor the crash fold", () => {
  const read = readCampaign(crashedWithAnsweredPark, [], "unknown");
  assert.deepEqual(read.lifecycle("801"), { state: "parked", reason: "question" });
  assert.deepEqual(read.lifecycle("802"), { state: "running" });
  assert.deepEqual(read.lifecycle("803"), { state: "unstarted" });
});

const record = (taskId: string, reason: ParkedRecord["reason"]): ParkedRecord => ({
  taskId,
  parkedAt: "2026-09-02T04:30:00.000Z",
  reason,
  branch: `agent/${taskId}`,
  question: "Which?",
});

// One wave in flight (901, 902) with 903 queued behind it; 902 parked on a question and was answered.
const inFlight = [
  event("campaign-start", { ts: "2026-09-02T04:00:00.000Z", waves: [["901", "902"], ["903"]], slots: 2 }),
  event("wave-start", { ts: "2026-09-02T04:01:00.000Z", index: 0, tasks: ["901", "902"] }),
  event("spawn", { ts: "2026-09-02T04:02:00.000Z", taskId: "901", running: 1, left: 1 }),
  event("spawn", { ts: "2026-09-02T04:02:01.000Z", taskId: "902", running: 2, left: 0 }),
  event("parked", { ts: "2026-09-02T04:10:00.000Z", taskId: "902", reason: "question" }),
  event("answered", { ts: "2026-09-02T04:20:00.000Z", taskId: "902", source: "ui" }),
];

for (const liveness of ["live", "dead", "unknown"] as const) {
  test(`readCampaign under \`${liveness}\` lets an unanswered in-plan parked record force parked with its reason`, () => {
    const read = readCampaign(inFlight, [record("901", "stalled")], liveness);
    assert.deepEqual(read.lifecycle("901"), { state: "parked", reason: "stalled" });
    assert.deepEqual(
      read.parked.map((p) => p.taskId),
      ["901"],
    );
  });

  test(`readCampaign under \`${liveness}\` lets an out-of-plan parked record force nothing`, () => {
    const read = readCampaign(inFlight, [record("777", "stalled")], liveness);
    assert.equal(read.lifecycle("777").state, "unstarted");
    assert.deepEqual(read.parked, []);
  });
}

test("readCampaign reads an answered in-plan parked record running under `live`, and parked otherwise", () => {
  const records = [record("902", "question")];
  const live = readCampaign(inFlight, records, "live");
  assert.deepEqual(live.lifecycle("902"), { state: "running" });
  assert.deepEqual(live.parked, [], "a live campaign owns the re-admit, so the park is no longer held");
  for (const liveness of ["dead", "unknown"] as const) {
    const read = readCampaign(inFlight, records, liveness);
    assert.deepEqual(read.lifecycle("902"), { state: "parked", reason: "question" }, liveness);
    assert.deepEqual(
      read.parked.map((p) => p.taskId),
      ["902"],
      liveness,
    );
  }
});
