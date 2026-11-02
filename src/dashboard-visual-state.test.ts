import test from "node:test";
import assert from "node:assert/strict";
import {
  dotClass,
  freezeIntent,
  graftCarry,
  issueMoves,
  paneActivity,
  reasonWord,
  redriveAllowed,
  resumeIntent,
  stopAllowed,
  tailCollapseIntent,
  tallyDotClass,
} from "./dashboard-visual-state.ts";
import { reconstructIssueDetail } from "./dashboard-model.ts";

test("reasonWord maps each ParkReason from the single enum to its display word (#295)", () => {
  // The one mapping from the `ParkReason` enum to the word every surface prints beside
  // `parked` — no reason-string regexes, just the enum. `red-base` reads as two words;
  // the rest are their enum value verbatim.
  assert.equal(reasonWord("question"), "question");
  assert.equal(reasonWord("stalled"), "stalled");
  assert.equal(reasonWord("conflict"), "conflict");
  assert.equal(reasonWord("crash"), "crash");
  assert.equal(reasonWord("red-base"), "red base");
});

test("dotClass maps a status to its dot state-class fragment (verbatim today)", () => {
  assert.equal(dotClass("running"), "running");
  assert.equal(dotClass("parked"), "parked");
  assert.equal(dotClass("pruned"), "pruned");
});

test("tallyDotClass stills a 0-running tally dot with idle but keeps the blue (§5, #100)", () => {
  // A running dot pulses to signal work; a "0 running" tally has none, so it reads
  // idle (no pulse) while staying the running blue.
  assert.equal(tallyDotClass({ kind: "running", count: 0 }), "running idle");
  assert.equal(tallyDotClass({ kind: "running", count: 1 }), "running");
  // Only running-at-zero is idle — parked/queued never pulse, so a zero of those is plain.
  assert.equal(tallyDotClass({ kind: "parked", count: 0 }), "parked");
  assert.equal(tallyDotClass({ kind: "queued", count: 0 }), "queued");
  assert.equal(tallyDotClass({ kind: "parked", count: 3 }), "parked");
});

test("freezeIntent ages the 'last activity Ns ago' readout from now (#210, #337)", () => {
  // The readout means page liveness — the last time any live surface visibly appended —
  // so its word names that event, never grid freshness (#337).
  const intent = freezeIntent({ lastUpdate: 1000, now: 6000 });
  assert.equal(intent.updatedText, "last activity 5s ago");
});

test("freezeIntent reads a quiet '—' before the first activity (null lastUpdate, #337)", () => {
  // Both pages seed lastUpdate to null and show a dash until the first activity — no fake zero.
  const intent = freezeIntent({ lastUpdate: null, now: 5000 });
  assert.equal(intent.updatedText, "—");
});

test("redriveAllowed allows a redrive only for a stopped campaign whose lease is dead (design §7, §11, #325)", () => {
  // The whole-campaign safety rule: redrive is safe only when the campaign's fold is
  // stopped (parked or failed — a crash folds its in-flight members to parked{crash})
  // AND no campaign process for the project still holds the host lease.
  assert.deepEqual(redriveAllowed("parked", false, []), { allowed: true, reason: "" });
  assert.deepEqual(redriveAllowed("failed", false, []), { allowed: true, reason: "" });
});

test("redriveAllowed refuses while a campaign process still holds the lease, with a one-line reason (#325)", () => {
  // The observed bug: redrive fired on a draining wave started a second campaign process
  // over the live one. A live lease is the strongest signal there is a process to collide with.
  assert.deepEqual(redriveAllowed("parked", true, []), { allowed: false, reason: "a campaign process is still running" });
  assert.deepEqual(redriveAllowed("failed", true, []), { allowed: false, reason: "a campaign process is still running" });
  // A running fold reads as a live process too, whatever the lease probe returned.
  assert.deepEqual(redriveAllowed("running", false, []), { allowed: false, reason: "a campaign process is still running" });
});

test("redriveAllowed refuses a settled or never-run campaign — nothing to pick back up (#325)", () => {
  // A completed campaign is settled (every wave closed); an unstarted/empty one has no
  // stopped campaign to resume. Neither is a redrive target, so each greys with its reason.
  assert.deepEqual(redriveAllowed("completed", false, []), { allowed: false, reason: "the campaign is settled — nothing to redrive" });
  assert.deepEqual(redriveAllowed("unstarted", false, []), { allowed: false, reason: "no campaign to redrive" });
});

test("redriveAllowed allows a campaign stopped between waves — a wave completed, a later one never entered (#366)", () => {
  // Pruning the last non-completed member of a wave folds it to `completed`, so the campaign
  // folds to `unstarted` while a later wave of real work is still pending. That is a campaign
  // stopped between waves, not one that never ran: redrive is its only way forward.
  const waves = [
    { status: "completed", issues: [{ membership: "member" }, { membership: "pruned" }] },
    { status: "unstarted", issues: [{ membership: "member" }] },
  ];
  assert.deepEqual(redriveAllowed("unstarted", false, waves), { allowed: true, reason: "" });
  // The lease still gates it — a live process is a collision whatever the fold says.
  assert.deepEqual(redriveAllowed("unstarted", true, waves), { allowed: false, reason: "a campaign process is still running" });
});

test("redriveAllowed still refuses a never-run campaign, and one whose only pending wave was pruned away (#366)", () => {
  const unstarted = { status: "unstarted", issues: [{ membership: "member" }] };
  const completed = { status: "completed", issues: [{ membership: "member" }] };
  assert.deepEqual(redriveAllowed("unstarted", false, []), { allowed: false, reason: "no campaign to redrive" });
  assert.deepEqual(redriveAllowed("unstarted", false, [unstarted, unstarted]), { allowed: false, reason: "no campaign to redrive" });
  // A wave whose every member is pruned folds to `unstarted`, but it is not pending work.
  const prunedAway = { status: "unstarted", issues: [{ membership: "pruned" }, { membership: "pruned" }] };
  assert.deepEqual(redriveAllowed("unstarted", false, [completed, prunedAway]), { allowed: false, reason: "no campaign to redrive" });
});

test("paneActivity counts a visible append — new lines, pane open and following (#198)", () => {
  // A live-tail/host-log frame that visibly adds lines is a co-equal update: it resets
  // the live-bar's freshness clock, just like a wave/feed refresh.
  assert.equal(paneActivity({ appended: 3, open: true, following: true }), true);
  assert.equal(paneActivity({ appended: 1, open: true, following: true }), true);
});

test("tailCollapseIntent folds the pane closed whenever there are no agents to show (#330)", () => {
  // No runner → collapsed, whichever way it was open before; the head bar holds its space
  // but there is nothing to display.
  assert.deepEqual(tailCollapseIntent({ agents: 0, open: true, manualCollapse: false }), { open: false });
  assert.deepEqual(tailCollapseIntent({ agents: 0, open: false, manualCollapse: false }), { open: false });
});

test("tailCollapseIntent auto-re-expands a pane that only closed because it had no agents (#330)", () => {
  // Collapsed automatically (manualCollapse false) → the next agent re-opens it.
  assert.deepEqual(tailCollapseIntent({ agents: 1, open: false, manualCollapse: false }), { open: true });
});

test("tailCollapseIntent leaves an operator's own collapse folded when agents return (#330)", () => {
  // The operator used the toggle (manualCollapse true) → agents appearing must not override it.
  assert.deepEqual(tailCollapseIntent({ agents: 2, open: false, manualCollapse: true }), { open: false });
  // An already-open pane with agents stays open regardless of the flag.
  assert.deepEqual(tailCollapseIntent({ agents: 2, open: true, manualCollapse: false }), { open: true });
  assert.deepEqual(tailCollapseIntent({ agents: 2, open: true, manualCollapse: true }), { open: true });
});

test("issueMoves offers reply and prune for a question or stalled park — redrive is a campaign move, not an issue one (#325)", () => {
  // A question or a stall wants a human answer, so both carry reply + prune. Redrive picks up
  // the whole campaign (design §7, §11), so it is a project-page control, never an issue move.
  assert.deepEqual(issueMoves({ status: "parked", reason: "question" }), { reply: true, prune: true });
  assert.deepEqual(issueMoves({ status: "parked", reason: "stalled" }), { reply: true, prune: true });
});

test("issueMoves reads a reasonless legacy park as a question (#307)", () => {
  // A park written before the reason enum existed still reads as an answerable question.
  assert.deepEqual(issueMoves({ status: "parked" }), { reply: true, prune: true });
});

test("issueMoves drops reply for a conflict, red-base or crash park — prune only (#325)", () => {
  // These are fixed forward on the base and redriven, never answered per-issue: no reply,
  // just prune (the fix-forward instruction rides the sheet notice; redrive is on the page).
  for (const reason of ["conflict", "red-base", "crash"] as const) {
    assert.deepEqual(issueMoves({ status: "parked", reason }), { reply: false, prune: true });
  }
});

test("issueMoves drops reply for a `stopped` park — prune only (a signalled run cannot be answered)", () => {
  assert.deepEqual(issueMoves({ status: "parked", reason: "stopped" }), { reply: false, prune: true });
});

test("issueMoves offers no reply once an answer is delivered — parked with no live campaign, or running while one re-admits it", () => {
  const answeredAt = "2026-09-02T04:20:00.000Z";
  assert.deepEqual(issueMoves({ status: "parked", reason: "question", answeredAt }), { reply: false, prune: true });
  assert.deepEqual(issueMoves({ status: "running", answeredAt }), { reply: false, prune: true });
  // An unanswered question still wants its reply.
  assert.deepEqual(issueMoves({ status: "parked", reason: "question" }), { reply: true, prune: true });
});

test("issueMoves offers prune for a failed issue (#325)", () => {
  // The wire status is `failed` (the `IssueStatus` enum), the string `/api/issue` ships and the
  // sheet's move rule keys on — one word now (design §13.1), so a failed issue gets its Prune move.
  assert.deepEqual(issueMoves({ status: "failed" }), { reply: false, prune: true });
});

test("issueMoves keys on the exact status /api/issue emits for a failed issue, so its sheet renders Prune (#317)", () => {
  // The single shared fixture: a member the agent could not make green. The status
  // `reconstructIssueDetail` folds is precisely what `/api/issue` serializes and the sheet
  // feeds back into `issueMoves` — assert the two agree so the wire word and the rule can't drift.
  const events = [
    { event: "campaign-start", ts: "2026-08-01T00:00:00.000Z", waves: [["101"]] },
    { event: "spawn", ts: "2026-08-01T00:01:00.000Z", taskId: "101" },
    { event: "failed", ts: "2026-08-01T00:05:00.000Z", taskId: "101" },
  ] as unknown as Parameters<typeof reconstructIssueDetail>[0];
  const wireStatus = reconstructIssueDetail(events, "101", { liveness: "unknown", parked: [] }).status;
  assert.equal(wireStatus, "failed");
  assert.deepEqual(issueMoves({ status: wireStatus }), { reply: false, prune: true });
});

test("issueMoves offers only prune for a running or unstarted issue (#307)", () => {
  assert.deepEqual(issueMoves({ status: "running" }), { reply: false, prune: true });
  assert.deepEqual(issueMoves({ status: "unstarted" }), { reply: false, prune: true });
});

test("issueMoves offers nothing for a completed issue (#307)", () => {
  assert.deepEqual(issueMoves({ status: "completed" }), { reply: false, prune: false });
});

test("issueMoves offers nothing for an archived (read-only) issue, whatever its state (#307)", () => {
  // An archived run is read-only — no move mutates a finished campaign's log.
  assert.deepEqual(issueMoves({ status: "parked", reason: "question", archived: true }), { reply: false, prune: false });
  assert.deepEqual(issueMoves({ status: "failed", archived: true }), { reply: false, prune: false });
});

test("paneActivity ignores a frame that adds no visible lines (#198)", () => {
  // No fresh lines is not an update.
  assert.equal(paneActivity({ appended: 0, open: true, following: true }), false);
});

test("paneActivity ignores appends the pane doesn't show — collapsed or follow-paused (#198)", () => {
  // A collapsed pane, or one whose own follow is paused so frames only buffer, presents
  // nothing new — presentation is frozen, so freshness is too.
  assert.equal(paneActivity({ appended: 5, open: false, following: true }), false);
  assert.equal(paneActivity({ appended: 5, open: true, following: false }), false);
  assert.equal(paneActivity({ appended: 5, open: false, following: false }), false);
});

test("graftCarry carries ids typed but not yet submitted across the swap (#329)", () => {
  // The soft-refresh swaps #live-region whole and the server renders the ids input with no
  // value, so the fresh node arrives empty; graftCarry decides that the typed ids are put back.
  assert.deepEqual(graftCarry({ ids: "101 102", error: "", busy: false }), {
    ids: "101 102",
    error: "",
    invalid: false,
    busy: false,
  });
});

test("graftCarry carries the value captured at replace-time, so ids typed during the fetch window win (#329)", () => {
  // The refresh re-fetches the page, then swaps the node. If ids are captured before the
  // fetch, an id typed while it was in flight is clobbered; captured immediately before the
  // swap, the later value is what graftCarry is handed — and it carries exactly that. The
  // reducer is a faithful function of its input, so the later capture wins over the earlier.
  const earlier = graftCarry({ ids: "101 102", error: "", busy: false });
  const later = graftCarry({ ids: "101 102 103", error: "", busy: false });
  assert.equal(earlier.ids, "101 102");
  assert.equal(later.ids, "101 102 103");
  assert.notEqual(later.ids, earlier.ids);
});

test("graftCarry carries an inline error alongside its ids and keeps the submit disabled (#329)", () => {
  // A blur validation showing an error for the typed ids survives the swap with the same
  // text, and invalid is set so the fresh submit stays disabled for the same reason.
  assert.deepEqual(graftCarry({ ids: "101 999", error: "#999 — not found", busy: false }), {
    ids: "101 999",
    error: "#999 — not found",
    invalid: true,
    busy: false,
  });
});

test("graftCarry carries the in-flight state so a shelling graft still reads as busy after the swap (#329, #327)", () => {
  // While a graft POST is shelling the form is aria-busy and the button reads "grafting…";
  // a refresh landing then must not reset it to an at-rest form — the operator loses the
  // only signal their graft was accepted. busy is carried whether or not ids remain.
  assert.deepEqual(graftCarry({ ids: "101 102", error: "", busy: true }), {
    ids: "101 102",
    error: "",
    invalid: false,
    busy: true,
  });
  assert.deepEqual(graftCarry({ ids: "", error: "", busy: true }), {
    ids: "",
    error: "",
    invalid: false,
    busy: true,
  });
});

test("resumeIntent reconnects only after a hide longer than the threshold (#351)", () => {
  // A backgrounded tab has its SSE connection silently closed by iOS ~20s in — no error
  // event, readyState still OPEN — so a resume must decide to reconnect from how long the
  // page was hidden, never from the (lying) stream state. The threshold sits below that
  // ~20s window, so a hide past it always reconnects and a brief hide never does.
  const now = 1_000_000;
  // A page that was never hidden (no recorded hiddenAt) never reconnects — a page that was
  // never backgrounded is unaffected.
  assert.deepEqual(resumeIntent({ hiddenAt: null, now }), { reconnect: false });
  // Hidden well past the threshold (the OS-close case) → reconnect.
  assert.deepEqual(resumeIntent({ hiddenAt: now - 30_000, now }), { reconnect: true });
  // Hidden only briefly (a desktop tab-flick) → no reconnect, so the connect ring's
  // re-fetch cost is not paid on every glance away.
  assert.deepEqual(resumeIntent({ hiddenAt: now - 2_000, now }), { reconnect: false });
  // Exactly at the threshold does not yet reconnect; a hair past it does.
  assert.deepEqual(resumeIntent({ hiddenAt: now - 10_000, now }), { reconnect: false });
  assert.deepEqual(resumeIntent({ hiddenAt: now - 10_001, now }), { reconnect: true });
});

test("graftCarry carries nothing for an empty, untouched field (#329)", () => {
  // An empty field with no graft in flight is left exactly as the server rendered it —
  // nothing is restored that was not there. Whitespace-only counts as empty.
  assert.deepEqual(graftCarry({ ids: "", error: "", busy: false }), {
    ids: "",
    error: "",
    invalid: false,
    busy: false,
  });
  assert.deepEqual(graftCarry({ ids: "   ", error: "", busy: false }), {
    ids: "",
    error: "",
    invalid: false,
    busy: false,
  });
});

test("stopAllowed offers a stop only while a campaign process holds the lease (#432)", () => {
  assert.deepEqual(stopAllowed(true), { allowed: true, reason: "" });
  assert.deepEqual(stopAllowed(false), { allowed: false, reason: "no campaign running" });
});
