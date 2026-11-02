import test from "node:test";
import assert from "node:assert/strict";
import { announceWaveEnd, decideWaveEnd, type WaveEnd, type WaveEndAnnouncement, type WaveEndInput } from "./wave-end.ts";

/** A wave of three members that all went green and merged, nothing held, no stop — the plain close. */
const input = (over: Partial<WaveEndInput> = {}): WaveEndInput => ({
  index: 1,
  tasks: ["101", "102", "103"],
  outcomes: { "101": "green", "102": "green", "103": "green" },
  integration: { merged: ["101", "102", "103"], conflictParked: [] },
  records: [],
  stranded: [],
  failures: {},
  ...over,
});

// --- decideWaveEnd: how a wave's drain ends, as a value -------------------------------------------

test("a wave whose members all merged on a green base is completed", () => {
  const end = decideWaveEnd(input());
  assert.equal(end.status, "completed");
  assert.deepEqual(end.merged, ["101", "102", "103"]);
});

test("a failed member beside a red base reads failed — failure outranks every park", () => {
  const end = decideWaveEnd(
    input({
      outcomes: { "101": "green", "102": "error(1)", "103": "green" },
      integration: { merged: ["101", "103"], parked: { detail: "GATE FAILED" }, conflictParked: [] },
    }),
  );
  assert.equal(end.status, "failed");
  assert.deepEqual(end.failed, [{ taskId: "102", cause: "run" }]);
  assert.deepEqual(end.merged, ["101", "103"]);
});

test("a red base beside a held member reads red-base, carrying the gate report", () => {
  const end = decideWaveEnd(
    input({
      outcomes: { "101": "green", "102": "parked", "103": "green" },
      integration: { merged: ["101", "103"], parked: { detail: "GATE FAILED" }, conflictParked: [] },
      records: [{ taskId: "102", reason: "question" }],
    }),
  );
  assert.equal(end.status, "parked");
  assert.equal(end.status === "parked" && end.reason, "red-base");
  assert.deepEqual(end.redBase, { detail: "GATE FAILED" });
});

test("an operator stop mid-wave parks `stopped`, naming the members still in flight", () => {
  const end = decideWaveEnd(
    input({
      outcomes: { "101": "green", "102": "parked", "103": "parked" },
      integration: { merged: ["101"], conflictParked: [] },
      records: [{ taskId: "102", reason: "stopped" }],
      operatorStop: { signal: "SIGINT" },
    }),
  );
  assert.equal(end.status === "parked" && end.reason, "stopped");
  assert.deepEqual(end.operatorStop, { signal: "SIGINT", beforeWave: false, inFlight: ["102", "103"] });
});

test("a red base outranks an operator stop", () => {
  const end = decideWaveEnd(
    input({ integration: { merged: ["101"], parked: { detail: "red" }, conflictParked: [] }, operatorStop: { signal: "SIGTERM" } }),
  );
  assert.equal(end.status === "parked" && end.reason, "red-base");
  assert.equal(end.operatorStop, undefined);
});

test("an operator stop before a wave started parks `stopped` with nothing merged", () => {
  const end = decideWaveEnd(
    input({
      tasks: [],
      outcomes: {},
      integration: { merged: [], conflictParked: [] },
      operatorStop: { signal: "SIGINT", beforeWave: true },
    }),
  );
  assert.equal(end.status === "parked" && end.reason, "stopped");
  assert.deepEqual(end.merged, []);
  assert.deepEqual(end.operatorStop, { signal: "SIGINT", beforeWave: true, inFlight: [] });
});

test("a held member parks the wave on its own reason, listing every held member with its record's reason", () => {
  const end = decideWaveEnd(
    input({
      outcomes: { "101": "green", "102": "parked", "103": "parked" },
      integration: { merged: ["101"], conflictParked: [] },
      records: [
        { taskId: "102", reason: "stopped" },
        { taskId: "103", reason: "question" },
      ],
    }),
  );
  assert.equal(end.status === "parked" && end.reason, "question");
  assert.deepEqual(end.held, [
    { taskId: "102", reason: "stopped" },
    { taskId: "103", reason: "question" },
  ]);
});

test("a held member whose run was signalled parks the wave `stopped` with no operator stop behind it", () => {
  const end = decideWaveEnd(
    input({
      outcomes: { "101": "green", "102": "parked", "103": "green" },
      integration: { merged: ["101", "103"], conflictParked: [] },
      records: [{ taskId: "102", reason: "stopped" }],
    }),
  );
  assert.equal(end.status === "parked" && end.reason, "stopped");
  assert.equal(end.operatorStop, undefined);
});

test("a held member on an outdated agent parks the wave `outdated-agent`", () => {
  const end = decideWaveEnd(
    input({
      outcomes: { "101": "parked", "102": "parked", "103": "green" },
      integration: { merged: ["103"], conflictParked: [] },
      records: [
        { taskId: "101", reason: "question" },
        { taskId: "102", reason: "outdated-agent" },
      ],
    }),
  );
  assert.equal(end.status === "parked" && end.reason, "outdated-agent");
});

test("a conflict that strands nothing parks the wave `conflict` with no stranded dependents", () => {
  const end = decideWaveEnd(input({ integration: { merged: ["101", "103"], conflictParked: ["102"] } }));
  assert.equal(end.status === "parked" && end.reason, "conflict");
  assert.deepEqual(end.conflicted, ["102"]);
  assert.deepEqual(end.stranded, []);
});

test("a conflict that strands later dependents parks the wave `conflict`, carrying what it strands", () => {
  const stranded = [{ target: "102", removed: ["102", "201"], dropped: ["201"] }];
  const end = decideWaveEnd(input({ integration: { merged: ["101", "103"], conflictParked: ["102"] }, stranded }));
  assert.equal(end.status === "parked" && end.reason, "conflict");
  assert.deepEqual(end.stranded, stranded);
});

// --- announceWaveEnd: one table row per wave end — its event, notice, terminal line and reports ----

const ctx = { project: "acme", baseBranch: "main", total: 3, campaignName: "spring" };
const facts = { index: 1, merged: ["101"], failed: [], held: [], conflicted: [], stranded: [] };

/** The recovery each surface prints: the notice's `Recover:` line and the terminal's `recover:` line. */
const recoveries = (a: WaveEndAnnouncement): [string | undefined, string | undefined] => [
  /^Recover: (.*)$/m.exec(a.notice.text)?.[1],
  /^recover: (.*)$/m.exec(a.line)?.[1],
];

test("a completed wave logs `wave-done`, sends the success notice, and prints the merged line, slow gates and time split", () => {
  const a = announceWaveEnd({ ...facts, merged: ["101", "102"], status: "completed" }, ctx);
  assert.deepEqual(a.event, { name: "wave-done", data: { index: 1, merged: ["101", "102"] } });
  assert.deepEqual(a.notice, { category: "success", event: "wave-done", text: "✅ acme · WAVE · 2 merged “spring”\n101, 102" });
  assert.equal(a.line, "✔ wave 2/3 merged #101, #102");
  assert.deepEqual(a.reports, ["slow-gates", "time-split"]);
});

test("a failed wave logs `campaign-failed` and both surfaces give each failed issue its cause's move", () => {
  const failed = [
    { taskId: "102", cause: "run" as const, detail: "error(1)" },
    { taskId: "103", cause: "merge" as const },
  ];
  const a = announceWaveEnd({ ...facts, failed, status: "failed" }, ctx);
  assert.deepEqual(a.event, { name: "campaign-failed", data: { index: 1, detail: "102, 103 failed" } });
  const recover =
    "#102 (run): Read the run log, then `vetinari prune 102` or `vetinari redrive --override`. " +
    "#103 (merge): Fix the checkout, then `vetinari redrive`.";
  assert.deepEqual(a.notice, {
    category: "failure",
    event: "campaign-failed",
    text:
      "❌ acme · FAILED · wave 2\n" +
      "102, 103 failed — greens (101) kept merged on main, campaign stopped. The failed branch/worktree are kept.\n" +
      `Recover: ${recover}\n\n#102 (run): error(1)\n#103 (merge)`,
  });
  assert.equal(
    a.line,
    `✖ campaign failed at wave 2/3 — #102 (run), #103 (merge) failed; merged #101 kept, 1 wave not started\nrecover: ${recover}`,
  );
  assert.deepEqual(a.reports, ["slow-gates", "base-gates"]);
});

test("a red-base wave's notice and terminal line give the same recovery, and the notice carries the gate report", () => {
  const a = announceWaveEnd({ ...facts, redBase: { detail: "GATE FAILED" }, status: "parked", reason: "red-base" }, ctx);
  assert.deepEqual(a.event, { name: "campaign-parked", data: { index: 1, reason: "red-base", detail: "GATE FAILED" } });
  const recover = "Fix forward on the base, then `vetinari redrive` (or `vetinari prune <id>`).";
  assert.deepEqual(recoveries(a), [recover, recover]);
  assert.deepEqual(a.notice, {
    category: "failure",
    event: "campaign-parked",
    text:
      "🅿️ acme · PARKED · wave 2\n" +
      "Base gated red, no attributable culprit — greens (101) kept on main, campaign paused.\n" +
      `Recover: ${recover}\n\nGATE FAILED`,
  });
  assert.equal(
    a.line,
    `🅿 campaign parked at wave 2/3 — merged base is red (red-base); merged #101 kept, 1 wave not started\nrecover: ${recover}`,
  );
  assert.deepEqual(a.reports, ["slow-gates", "base-gates"]);
});

test("an operator stop mid-wave logs the signal and what was in flight, and recovers with a plain redrive", () => {
  const operatorStop = { signal: "SIGINT", beforeWave: false, inFlight: ["102"] };
  const a = announceWaveEnd({ ...facts, operatorStop, status: "parked", reason: "stopped" }, ctx);
  assert.deepEqual(a.event, {
    name: "campaign-parked",
    data: { index: 1, reason: "stopped", detail: "stopped by an operator (SIGINT) — in flight: 102" },
  });
  const recover = "`vetinari redrive` to resume it.";
  assert.equal(
    a.notice.text,
    "🅿️ acme · PARKED · wave 2\nStopped by an operator — greens (101) kept on main, campaign paused.\n" + `Recover: ${recover}`,
  );
  assert.equal(a.line, `🅿 campaign parked at wave 2/3 — stopped; merged #101 kept, 1 wave not started\nrecover: ${recover}`);
  assert.deepEqual(a.reports, ["slow-gates", "base-gates"]);
});

test("an operator stop before a wave started names that wave, kept nothing new, and reports base gates only", () => {
  const operatorStop = { signal: "SIGTERM", beforeWave: true, inFlight: [] };
  const a = announceWaveEnd({ ...facts, merged: [], operatorStop, status: "parked", reason: "stopped" }, ctx);
  assert.deepEqual(a.event, {
    name: "campaign-parked",
    data: { index: 1, reason: "stopped", detail: "stopped by an operator (SIGTERM) before wave 2" },
  });
  assert.match(a.notice.text, /greens \(none\) kept on main/);
  assert.equal(
    a.line,
    "🅿 campaign parked at wave 2/3 — stopped; merged nothing kept, 1 wave not started\nrecover: `vetinari redrive` to resume it.",
  );
  assert.deepEqual(a.reports, ["base-gates"]);
});

test("a wave held on a question says the answer resumes the campaign, and only a prune needs a redrive", () => {
  const held = [{ taskId: "102", reason: "question" as const }, { taskId: "103" }];
  const a = announceWaveEnd({ ...facts, held, status: "parked", reason: "question" }, ctx);
  assert.deepEqual(a.event, {
    name: "campaign-parked",
    data: { index: 1, reason: "question", detail: "parked, awaiting a human: 102, 103" },
  });
  const recover =
    'Answer with `vetinari answer 102 "…"` (the campaign resumes on its own), or `vetinari prune 102` then `vetinari redrive`.';
  assert.equal(
    a.notice.text,
    "🅿️ acme · PARKED · wave 2\n#102, #103 awaiting a human — greens (101) kept on main, campaign paused.\n" + `Recover: ${recover}`,
  );
  assert.equal(
    a.line,
    `🅿 campaign parked at wave 2/3 — #102, #103 awaiting a human; merged #101 kept, 1 wave not started\nrecover: ${recover}`,
  );
  assert.deepEqual(a.reports, ["slow-gates", "base-gates"]);
});

test("a wave held on a stall reads the same answerable-hold recovery as a question", () => {
  const a = announceWaveEnd({ ...facts, held: [{ taskId: "102", reason: "stalled" }], status: "parked", reason: "stalled" }, ctx);
  assert.equal(a.event.name === "campaign-parked" && a.event.data.reason, "stalled");
  assert.deepEqual(recoveries(a), [
    'Answer with `vetinari answer 102 "…"` (the campaign resumes on its own), or `vetinari prune 102` then `vetinari redrive`.',
    'Answer with `vetinari answer 102 "…"` (the campaign resumes on its own), or `vetinari prune 102` then `vetinari redrive`.',
  ]);
});

test("a wave held by a member whose run was stopped points at redrive or a prune, never at answering", () => {
  const a = announceWaveEnd({ ...facts, held: [{ taskId: "102", reason: "stopped" }], status: "parked", reason: "stopped" }, ctx);
  assert.deepEqual(a.event, { name: "campaign-parked", data: { index: 1, reason: "stopped", detail: "parked, awaiting a human: 102" } });
  const recover = "`vetinari redrive` to resume it (or `vetinari prune 102`).";
  assert.equal(
    a.notice.text,
    "🅿️ acme · PARKED · wave 2\n#102 stopped mid-run — greens (101) kept on main, campaign paused.\n" + `Recover: ${recover}`,
  );
  assert.equal(
    a.line,
    `🅿 campaign parked at wave 2/3 — #102 stopped mid-run (stopped); merged #101 kept, 1 wave not started\nrecover: ${recover}`,
  );
});

test("a wave held on an outdated agent names only the outdated members and points at updating the agent CLI", () => {
  const held = [
    { taskId: "102", reason: "outdated-agent" as const },
    { taskId: "103", reason: "question" as const },
  ];
  const a = announceWaveEnd({ ...facts, held, status: "parked", reason: "outdated-agent" }, ctx);
  assert.deepEqual(a.event, {
    name: "campaign-parked",
    data: { index: 1, reason: "outdated-agent", detail: "parked, awaiting a human: 102, 103" },
  });
  const recover = "Update the agent CLI in the project's sandbox (`vetinari build` for the default Docker image), then `vetinari redrive`.";
  assert.equal(
    a.notice.text,
    "🅿️ acme · PARKED · wave 2\n#102: the agent CLI is too old for the model — greens (101) kept on main, campaign paused.\n" +
      `Recover: ${recover}`,
  );
  assert.equal(
    a.line,
    `🅿 campaign parked at wave 2/3 — #102: the agent CLI is too old for the model (outdated-agent); merged #101 kept, 1 wave not started\nrecover: ${recover}`,
  );
});

test("a plain conflict asks for it to be resolved on the base, then a redrive — or a prune of the conflicted issue", () => {
  const a = announceWaveEnd({ ...facts, conflicted: ["640"], status: "parked", reason: "conflict" }, ctx);
  assert.deepEqual(a.event, {
    name: "campaign-parked",
    data: { index: 1, reason: "conflict", detail: "merge conflict: 640 parked, awaiting a human" },
  });
  const recover = "Resolve the conflict on the base, then `vetinari redrive` (or `vetinari prune 640`).";
  assert.equal(
    a.notice.text,
    "🅿️ acme · PARKED · wave 2\nMerge conflict on #640 — greens (101) kept on main, campaign paused.\n" + `Recover: ${recover}`,
  );
  assert.equal(
    a.line,
    `🅿 campaign parked at wave 2/3 — merge conflict on #640 (conflict); merged #101 kept, 1 wave not started\nrecover: ${recover}`,
  );
});

test("a stranded conflict names what it strands and offers a redrive after resolving, or --auto-prune", () => {
  const stranded = [{ target: "640", removed: ["640", "701"], dropped: ["701"] }];
  const a = announceWaveEnd({ ...facts, conflicted: ["640"], stranded, status: "parked", reason: "conflict" }, ctx);
  assert.deepEqual(a.event, {
    name: "campaign-parked",
    data: { index: 1, reason: "conflict", detail: "stranded conflict: a merge conflict stranded #701 in later waves" },
  });
  const recover = "Resolve the conflict on the base, then `vetinari redrive`, or `vetinari redrive --auto-prune`.";
  assert.equal(
    a.notice.text,
    "🅿️ acme · PARKED · wave 2\nA merge conflict stranded dependents in later waves — greens kept on main, campaign paused.\n" +
      `Recover: ${recover}\n\nConflicted → orphaned:\n  #640 → #701`,
  );
  assert.equal(
    a.line,
    `🅿 campaign parked at wave 2/3 — conflict stranded #701 in a later wave; merged #101 kept, 1 wave not started\nrecover: ${recover}`,
  );
});

test("every stop's notice and terminal line give the same recovery, and no notice renders a retired word", () => {
  const ends: WaveEnd[] = [
    { ...facts, failed: [{ taskId: "102", cause: "run" }], status: "failed" },
    { ...facts, redBase: { detail: "red" }, status: "parked", reason: "red-base" },
    { ...facts, operatorStop: { signal: "SIGINT", beforeWave: false, inFlight: [] }, status: "parked", reason: "stopped" },
    { ...facts, held: [{ taskId: "102" }], status: "parked", reason: "question" },
    { ...facts, held: [{ taskId: "102", reason: "stopped" }], status: "parked", reason: "stopped" },
    { ...facts, held: [{ taskId: "102", reason: "outdated-agent" }], status: "parked", reason: "outdated-agent" },
    { ...facts, conflicted: ["640"], status: "parked", reason: "conflict" },
    {
      ...facts,
      conflicted: ["640"],
      stranded: [{ target: "640", removed: ["640", "701"], dropped: ["701"] }],
      status: "parked",
      reason: "conflict",
    },
  ];
  for (const end of ends) {
    const a = announceWaveEnd(end, ctx);
    const [notice, line] = recoveries(a);
    assert.ok(notice, a.notice.text);
    assert.equal(notice, line);
    assert.ok(!/quarantin|wave-park|batch|queue|--resume/i.test(a.notice.text), a.notice.text);
  }
});

// --- a failed wave names each failure's cause, reason and move ------------------------------------

const MERGE_DETAIL =
  "Updating 1a2b..3c4d\nerror: Your local changes to the following files would be overwritten by merge:\n\tsrc/a.ts\nAborting";

test("a merge failure's notice says why and both surfaces give the merge move", () => {
  const end = decideWaveEnd(
    input({
      outcomes: { "101": "green", "102": "error(merge failed)", "103": "green" },
      integration: { merged: ["101", "103"], conflictParked: [] },
      failures: { "102": { cause: "merge", detail: MERGE_DETAIL } },
    }),
  );
  const a = announceWaveEnd(end, ctx);
  assert.match(a.notice.text, /^#102 \(merge\): error: Your local changes to the following files would be overwritten by merge:$/m);
  for (const recover of recoveries(a)) assert.match(recover ?? "", /#102 \(merge\): Fix the checkout, then `vetinari redrive`\./);
  assert.match(a.line.split("\n")[0], /#102 \(merge\)/);
});
