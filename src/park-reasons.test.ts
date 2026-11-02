import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  campaignHold,
  FAILURE_CAUSE_FACTS,
  PARK_REASON_FACTS,
  recoverySentence,
  type CampaignHoldInput,
  type ParkReason,
} from "./park-reasons.ts";

// One row per reason, five facts each — the reason-by-question table every surface reads (#685).
// The moves are today's text, unchanged (#578); only `stopped` has a distinct campaign-level move.
test("PARK_REASON_FACTS answers every park reason's five facts, one row per reason (#685)", () => {
  const rows: Record<
    ParkReason,
    [answerable: boolean, asksNothing: boolean, writesParkedRecord: boolean, issueMove: string, campaignMove: string]
  > = {
    question: [true, false, true, "answer it", "answer it"],
    stalled: [
      true,
      false,
      true,
      "read the turn log, then answer with guidance or `vetinari prune <id>`",
      "read the turn log, then answer with guidance or `vetinari prune <id>`",
    ],
    conflict: [
      false,
      false,
      true,
      "resolve the conflict on the base, then `vetinari redrive`",
      "resolve the conflict on the base, then `vetinari redrive`",
    ],
    "red-base": [
      false,
      false,
      false,
      "fix forward on the base, then `vetinari redrive`",
      "fix forward on the base, then `vetinari redrive`",
    ],
    crash: [false, false, false, "`vetinari redrive`", "`vetinari redrive`"],
    stopped: [
      false,
      true,
      true,
      "`vetinari redrive` to resume the campaign, or `vetinari run <id>` for a standalone run",
      "`vetinari redrive` to resume it",
    ],
    "outdated-agent": [
      false,
      true,
      true,
      "update the agent CLI in the project's sandbox (`vetinari build` for the default Docker image), then `vetinari redrive`",
      "update the agent CLI in the project's sandbox (`vetinari build` for the default Docker image), then `vetinari redrive`",
    ],
    cleared: [false, true, false, "`vetinari redrive`", "`vetinari redrive`"],
  };
  const expected = Object.fromEntries(
    Object.entries(rows).map(([reason, [answerable, asksNothing, writesParkedRecord, issueMove, campaignMove]]) => [
      reason,
      { answerable, asksNothing, writesParkedRecord, issueMove, campaignMove },
    ]),
  );
  assert.deepEqual(PARK_REASON_FACTS, expected);
});

test("recoverySentence names the issue, capitalises the move and ends it with a period (#578)", () => {
  assert.equal(recoverySentence(PARK_REASON_FACTS.conflict.issueMove, "7"), "Resolve the conflict on the base, then `vetinari redrive`.");
  // A leading backtick is left as is.
  assert.equal(
    recoverySentence(PARK_REASON_FACTS.stopped.issueMove, "12"),
    "`vetinari redrive` to resume the campaign, or `vetinari run 12` for a standalone run.",
  );
});

test("FAILURE_CAUSE_FACTS carries each failure cause's move, rendered through recoverySentence", () => {
  assert.deepEqual(FAILURE_CAUSE_FACTS, {
    run: { move: "read the run log, then `vetinari prune <id>` or `vetinari redrive --override`" },
    merge: { move: "fix the checkout, then `vetinari redrive`" },
  });
  assert.equal(
    recoverySentence(FAILURE_CAUSE_FACTS.run.move, "685"),
    "Read the run log, then `vetinari prune 685` or `vetinari redrive --override`.",
  );
  assert.equal(recoverySentence(FAILURE_CAUSE_FACTS.merge.move, "685"), "Fix the checkout, then `vetinari redrive`.");
  assert.equal(recoverySentence(PARK_REASON_FACTS.cleared.campaignMove, "685"), "`vetinari redrive`.");
});

test("the .toString() copy of recoverySentence shipped to the dashboard behaves as the import (#578)", () => {
  // The sheet inlines the function's source; evaluated alone it must need nothing from this module.
  const shipped = new Function(`return ${recoverySentence.toString()}`)() as typeof recoverySentence;
  for (const [move, issue] of [
    [PARK_REASON_FACTS.conflict.issueMove, "7"],
    [PARK_REASON_FACTS.stopped.issueMove, "12"],
    [PARK_REASON_FACTS.stalled.issueMove, "3"],
    [PARK_REASON_FACTS.crash.issueMove, "1"],
  ]) {
    assert.equal(shipped(move, issue), recoverySentence(move, issue));
  }
  assert.equal(
    shipped(PARK_REASON_FACTS.stopped.issueMove, "12"),
    "`vetinari redrive` to resume the campaign, or `vetinari run 12` for a standalone run.",
  );
});

test("no recovery surface tells the human to resolve a conflict on the branch (#578)", () => {
  for (const file of ["report.ts", "modes.ts", "gateway.ts", "cli-dispatch.ts", "merge.ts", "dashboard-assets.ts"]) {
    const source = readFileSync(new URL(`./${file}`, import.meta.url), "utf8");
    assert.ok(!source.includes("on the branch then"), `${file} still says "on the branch then"`);
  }
});

type HoldWave = CampaignHoldInput["waves"][number];
const doneWave: HoldWave = { status: "completed", issues: [{ id: "1", status: "completed" }] };

test("campaignHold names a dead campaign's red-base hold, its move and stop detail, with no holding issue", () => {
  const hold = campaignHold({
    waves: [doneWave, { status: "parked", reason: "red-base", issues: [{ id: "2", status: "completed" }] }],
    liveness: "dead",
    stopDetail: "gate red",
  });
  assert.deepEqual(hold, {
    state: "parked",
    wave: 2,
    reason: "red-base",
    move: "Fix forward on the base, then `vetinari redrive`.",
    holding: [],
    detail: "gate red",
  });
});

test("campaignHold answers each parked reason with its move, holding issues and detail", () => {
  const unstarted = [
    { id: "2", status: "unstarted" as const },
    { id: "3", status: "unstarted" as const },
  ];
  const cases: { wave: HoldWave; reason: ParkReason; move: string; holding: string[]; detail?: string }[] = [
    {
      wave: { status: "parked", reason: "red-base", issues: [{ id: "2", status: "completed" }] },
      reason: "red-base",
      move: "Fix forward on the base, then `vetinari redrive`.",
      holding: [],
      detail: "operator stop",
    },
    {
      wave: { status: "parked", reason: "stopped", issues: unstarted },
      reason: "stopped",
      move: "`vetinari redrive` to resume it.",
      holding: [],
      detail: "operator stop",
    },
    { wave: { status: "parked", reason: "cleared", issues: unstarted }, reason: "cleared", move: "`vetinari redrive`.", holding: [] },
    { wave: { status: "parked", reason: "crash", issues: unstarted }, reason: "crash", move: "`vetinari redrive`.", holding: [] },
    {
      wave: {
        status: "parked",
        issues: [
          { id: "2", status: "completed" },
          { id: "3", status: "parked", reason: "question" },
        ],
      },
      reason: "question",
      move: "Answer it.",
      holding: ["3"],
      detail: "operator stop",
    },
    {
      wave: {
        status: "parked",
        issues: [
          { id: "2", status: "parked", reason: "conflict" },
          { id: "3", status: "parked", reason: "conflict" },
        ],
      },
      reason: "conflict",
      move: "Resolve the conflict on the base, then `vetinari redrive`.",
      holding: ["2", "3"],
      detail: "operator stop",
    },
  ];
  for (const { wave, reason, move, holding, detail } of cases) {
    const hold = campaignHold({ waves: [doneWave, wave], liveness: "dead", stopDetail: "operator stop" });
    assert.deepEqual(hold, { state: "parked", wave: 2, reason, move, holding, ...(detail ? { detail } : {}) }, reason);
  }
});

test("campaignHold lists a mid-wave operator stop's stopped members as holding", () => {
  const hold = campaignHold({
    waves: [
      {
        status: "parked",
        reason: "stopped",
        issues: [
          { id: "4", status: "parked", reason: "stopped" },
          { id: "5", status: "completed" },
          { id: "6", status: "parked", reason: "stopped" },
        ],
      },
    ],
    liveness: "dead",
  });
  assert.equal(hold?.state, "parked");
  assert.deepEqual(hold.state === "parked" && [hold.reason, hold.holding], ["stopped", ["4", "6"]]);
});

test("campaignHold names a stalled member's id in its prune move", () => {
  const hold = campaignHold({
    waves: [{ status: "parked", issues: [{ id: "42", status: "parked", reason: "stalled" }] }],
    liveness: "dead",
  });
  assert.ok(hold?.state === "parked" && hold.move.includes("`vetinari prune 42`"), JSON.stringify(hold));
});

test("campaignHold's wave reason outranks a member's, and the first parked member's reason outranks later ones", () => {
  const redBase = campaignHold({
    waves: [{ status: "parked", reason: "red-base", issues: [{ id: "7", status: "parked", reason: "conflict" }] }],
    liveness: "dead",
  });
  assert.ok(redBase?.state === "parked");
  assert.deepEqual([redBase.reason, redBase.holding], ["red-base", []]);
  const question = campaignHold({
    waves: [
      {
        status: "parked",
        issues: [
          { id: "8", status: "parked", reason: "question" },
          { id: "9", status: "parked", reason: "conflict" },
        ],
      },
    ],
    liveness: "dead",
  });
  assert.ok(question?.state === "parked");
  assert.deepEqual([question.reason, question.holding], ["question", ["8"]]);
});

test("campaignHold lists a mid-wave crash's crashed members as holding", () => {
  const hold = campaignHold({
    waves: [
      {
        status: "parked",
        issues: [
          { id: "10", status: "parked", reason: "crash" },
          { id: "11", status: "parked", reason: "crash" },
        ],
      },
    ],
    liveness: "dead",
  });
  assert.ok(hold?.state === "parked");
  assert.deepEqual([hold.reason, hold.holding, hold.detail], ["crash", ["10", "11"], undefined]);
});

test("campaignHold lists a failed wave's failures with their cause, detail line and move", () => {
  const mergeDetail = "Updating 1a2b..3c4d\nerror: Your local changes to the following files would be overwritten by merge";
  const hold = campaignHold({
    waves: [
      doneWave,
      {
        status: "failed",
        issues: [
          { id: "20", status: "failed", cause: "merge", failedDetail: mergeDetail },
          { id: "21", status: "completed" },
          { id: "22", status: "failed", cause: "run", failedDetail: "exit code 1" },
          { id: "23", status: "failed" },
        ],
      },
    ],
    liveness: "dead",
    stopDetail: "operator stop",
  });
  assert.deepEqual(hold, {
    state: "failed",
    wave: 2,
    holding: ["20", "22", "23"],
    failed: [
      {
        id: "20",
        cause: "merge",
        detailLine: "error: Your local changes to the following files would be overwritten by merge",
        detail: mergeDetail,
        move: "Fix the checkout, then `vetinari redrive`.",
      },
      {
        id: "22",
        cause: "run",
        detailLine: "exit code 1",
        detail: "exit code 1",
        move: "Read the run log, then `vetinari prune 22` or `vetinari redrive --override`.",
      },
      { id: "23", cause: "run", move: "Read the run log, then `vetinari prune 23` or `vetinari redrive --override`." },
    ],
  });
});

test("campaignHold counts the held wave over every display wave, pruned ones included", () => {
  const hold = campaignHold({
    waves: [
      { status: "parked", reason: "red-base", pruned: true, issues: [{ id: "30", status: "parked", reason: "conflict" }] },
      doneWave,
      { status: "parked", reason: "stopped", issues: [{ id: "31", status: "unstarted" }] },
    ],
    liveness: "dead",
  });
  assert.ok(hold?.state === "parked");
  assert.deepEqual([hold.wave, hold.reason], [3, "stopped"]);
});

test("campaignHold has no answer unless a held wave sits on a dead campaign", () => {
  const held: HoldWave = { status: "parked", reason: "stopped", issues: [{ id: "40", status: "unstarted" }] };
  for (const liveness of ["live", "unknown"] as const) {
    assert.equal(campaignHold({ waves: [doneWave, held], liveness }), undefined, liveness);
  }
  assert.equal(campaignHold({ waves: [doneWave, doneWave], liveness: "dead" }), undefined);
  assert.equal(campaignHold({ waves: [], liveness: "dead" }), undefined);
  // A live wave before the held one that is not completed — an order the fold never produces.
  const running: HoldWave = { status: "running", issues: [{ id: "41", status: "running" }] };
  assert.equal(campaignHold({ waves: [running, held], liveness: "dead" }), undefined);
  // A parked wave with neither its own reason nor a parked member.
  assert.equal(campaignHold({ waves: [{ status: "parked", issues: [{ id: "42", status: "unstarted" }] }], liveness: "dead" }), undefined);
});
