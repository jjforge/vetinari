import test from "node:test";
import assert from "node:assert/strict";
import { event } from "./event-log.ts";
import type { ParkedRecord } from "./state.ts";
import { admissionOf, readCampaign } from "./campaign-read.ts";
import { Refusal } from "./refusal.ts";
import { unreadableParkedRefusal } from "./state.ts";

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

// A redrive's resume wave (design §7): 101 merged, 102 a crash that left a session on its branch and
// no parked record, 103 never started.
const resumeWave = [
  event("campaign-start", { ts: "2026-09-02T04:00:00.000Z", waves: [["101", "102", "103"]], slots: 3 }),
  event("wave-start", { ts: "2026-09-02T04:01:00.000Z", index: 0, tasks: ["101", "102", "103"] }),
  event("spawn", { ts: "2026-09-02T04:02:00.000Z", taskId: "101", running: 1, left: 2 }),
  event("spawn", { ts: "2026-09-02T04:02:01.000Z", taskId: "102", running: 2, left: 1 }),
  event("turn", { ts: "2026-09-02T04:03:00.000Z", taskId: "102", turn: 0, sessionId: "sess-102", summary: "" }),
  event("green", { ts: "2026-09-02T04:04:00.000Z", taskId: "101", branch: "agent/101", commits: [] }),
  event("merged", { ts: "2026-09-02T04:05:00.000Z", taskId: "101" }),
];
const resumable = { resumable: true, branchHasCommits: () => true };

test("admissionOf resumes a crashed member's session and runs the rest fresh (design §7)", () => {
  const read = readCampaign(resumeWave, [], "live");
  assert.deepEqual(admissionOf(read, "102", resumable), { kind: "resumed", session: "sess-102" });
  assert.deepEqual(admissionOf(read, "103", resumable), { kind: "fresh" }, "an unstarted member has no session to resume");
});

test("admissionOf runs a crashed member fresh when its session cannot be resumed — no commits / non-resumable (design §7)", () => {
  const read = readCampaign(resumeWave, [], "live");
  assert.deepEqual(admissionOf(read, "102", { resumable: false, branchHasCommits: () => true }), { kind: "fresh" }, "non-resumable");
  assert.deepEqual(admissionOf(read, "102", { resumable: true, branchHasCommits: () => false }), { kind: "fresh" }, "no commits");
});

// The prior run of the resume wave stopped with 201 parked on a question (its session recorded) and
// 202 failed. Each test supplies the parked records the redrive finds on disk.
const parkedAndFailed = [
  event("campaign-start", { ts: "2026-09-02T04:00:00.000Z", waves: [["201", "202"]], slots: 2 }),
  event("wave-start", { ts: "2026-09-02T04:01:00.000Z", index: 0, tasks: ["201", "202"] }),
  event("spawn", { ts: "2026-09-02T04:02:00.000Z", taskId: "201", running: 1, left: 1 }),
  event("spawn", { ts: "2026-09-02T04:02:01.000Z", taskId: "202", running: 2, left: 0 }),
  event("turn", { ts: "2026-09-02T04:09:00.000Z", taskId: "201", turn: 0, sessionId: "sess-201", summary: "" }),
  event("parked", { ts: "2026-09-02T04:10:00.000Z", taskId: "201", reason: "question" }),
  event("failed", { ts: "2026-09-02T04:11:00.000Z", taskId: "202" }),
  event("campaign-parked", { ts: "2026-09-02T04:12:00.000Z" }),
];
const answered = (rec: ParkedRecord): ParkedRecord => ({ ...rec, answer: "use A", answeredAt: "2026-09-02T05:00:00.000Z" });

test("admissionOf never resumes an answered park, and refuses a failed member (design §7)", () => {
  const read = readCampaign(parkedAndFailed, [answered(record("201", "question"))], "live");
  assert.deepEqual(admissionOf(read, "201", resumable), { kind: "fresh" }, "the child re-admits by consuming the answer");
  assert.deepEqual(admissionOf(read, "202", resumable), { kind: "refused" });
});

test("admissionOf holds an unanswered question park, but not a stopped or outdated-agent one", () => {
  assert.deepEqual(admissionOf(readCampaign(parkedAndFailed, [record("201", "question")], "live"), "201", resumable), { kind: "held" });
  for (const reason of ["stopped", "outdated-agent"] as const) {
    const read = readCampaign(parkedAndFailed, [record("201", reason)], "live");
    assert.deepEqual(admissionOf(read, "201", resumable), { kind: "fresh" }, reason);
  }
});

test("admissionOf refuses a failed member, even one holding an answered record", () => {
  const read = readCampaign(parkedAndFailed, [answered(record("202", "question"))], "live");
  assert.deepEqual(admissionOf(read, "202", resumable), { kind: "refused" });
});

test("admissionOf banks a merged member and one whose green is still pending, even after a failure", () => {
  assert.deepEqual(admissionOf(readCampaign(resumeWave, [], "live"), "101", resumable), { kind: "banked" }, "merged");
  const pending = [...parkedAndFailed, event("green", { ts: "2026-09-02T05:10:00.000Z", taskId: "201", branch: "agent/201", commits: [] })];
  assert.deepEqual(admissionOf(readCampaign(pending, [], "live"), "201", resumable), { kind: "banked" }, "pending green");
  const failedThenGreen = [
    ...parkedAndFailed.slice(0, 7),
    event("green", { ts: "2026-09-02T04:11:30.000Z", taskId: "202", branch: "agent/202", commits: [] }),
    event("failed", { ts: "2026-09-02T04:11:40.000Z", taskId: "202" }),
  ];
  const read = readCampaign(failedThenGreen, [], "live");
  assert.equal(read.loggedOutcome("202"), "failed");
  assert.deepEqual(admissionOf(read, "202", resumable), { kind: "banked" }, "a failed member with a pending green");
});

test("readCampaign keeps the raw parked records and the fold's outcome before the record overlay", () => {
  const raw = answered(record("202", "question"));
  const read = readCampaign(parkedAndFailed, [raw], "live");
  assert.deepEqual(read.records, [raw]);
  assert.deepEqual(read.record("202"), raw);
  assert.equal(read.record("201"), undefined);
  assert.equal(read.hasRecord("202"), true);
  assert.equal(read.hasRecord("201"), false);
  assert.equal(read.lifecycle("202").state, "parked", "the overlay forces the record's issue parked");
  assert.equal(read.loggedOutcome("202"), "failed", "but the logged outcome is the fold's");
  assert.equal(read.loggedOutcome("201"), "parked");
});

test("a torn parked record exists for the read, refuses on read, and refuses only a parked member's admission", () => {
  const torn = (taskId: string) => [{ taskId, path: `/p/parked/${taskId}.json` }];
  const parked = readCampaign(parkedAndFailed, [], "live", torn("201"));
  assert.equal(parked.hasRecord("201"), true);
  const refusal = (e: unknown) => e instanceof Refusal && e.message === unreadableParkedRefusal("/p/parked/201.json", "201").message;
  assert.throws(() => parked.record("201"), refusal);
  assert.throws(() => admissionOf(parked, "201", resumable), refusal, "a parked member reads its record, so it refuses");

  const running = readCampaign(resumeWave, [], "live", torn("102"));
  assert.deepEqual(admissionOf(running, "102", resumable), { kind: "fresh" }, "a running member never reads its record");
});

test("readCampaign carries the latest stop marker's detail and each failed issue's latest `failed` detail (#709)", () => {
  const events = [
    event("campaign-start", { waves: [["801"]], slots: 1 }),
    event("campaign-parked", { index: 0, reason: "stopped", detail: "an earlier campaign's stop" }),
    event("campaign-start", { waves: [["801", "802"]], slots: 2 }),
    event("wave-start", { index: 0, tasks: ["801", "802"] }),
    event("failed", { taskId: "801", detail: "first try" }),
    event("campaign-parked", { index: 0, reason: "red-base", detail: "base gated red\nsecond line" }),
    event("failed", { taskId: "801", detail: "Updating 1a2b..3c4d\nerror: Your local changes" }),
    event("campaign-failed", { index: 0, detail: "801 failed" }),
    event("campaign-done", { waves: 1 }),
  ];
  const read = readCampaign(events, [], "dead");
  assert.equal(read.stopDetail, "801 failed", "a campaign-done is not a stop marker");
  assert.equal(read.failedDetails.get("801"), "Updating 1a2b..3c4d\nerror: Your local changes");
  assert.equal(read.failedDetails.has("802"), false);

  const superseded = readCampaign(events.slice(0, 4), [], "dead");
  assert.equal(superseded.stopDetail, undefined, "a superseded campaign's stop marker is not this campaign's");
});
