// Tests for the campaign/project surface — waves, chips and archived runs
// (dashboard-render-project.ts, via the status barrel).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ResolvedConfig } from "./config.ts";
import {
  stateColor,
  STATE_DOT_CSS,
  ISSUE_DETAIL_SHEET_SCRIPT,
  REPO_DROPDOWN_SCRIPT,
  ARCHIVE_LIST_SCRIPT,
  GRAFT_SCRIPT,
  STOP_SCRIPT,
} from "./dashboard-assets.ts";
import {
  archiveRowMatches,
  archiveStatusConfig,
  buildStatus,
  buildStatusWithIssueNames,
  cappedRawRows,
  event,
  highlightJsonLine,
  renderStatusPage,
  type CampaignStatus,
} from "./status.ts";
import { withEnv } from "./test-support.ts";

const cfgFor = (dir: string): ResolvedConfig =>
  ({
    project: "demo",
    image: "img",
    baseBranch: "main",
    branchPrefix: "agent/",
    gates: [{ cmd: "npm test" }],
    maxTurns: 6,
    idleTimeoutSeconds: 600,
    stateDir: dir,
    parkedDir: join(dir, "parked"),
    logFile: join(dir, "logs", "orchestrator.jsonl"),
    promptFile: "prompt.md",
    fetchTask: (id: string) => id,
  }) as ResolvedConfig;

const writeJsonl = (path: string, events: unknown[]) => writeFileSync(path, events.map((e) => JSON.stringify(e)).join("\n") + "\n");

const seedState = (dir: string, events: unknown[]) => {
  mkdirSync(join(dir, "logs"), { recursive: true });
  mkdirSync(join(dir, "parked"), { recursive: true });
  writeJsonl(join(dir, "logs", "orchestrator.jsonl"), events);
};

// A minimal reconstructed run status for an archived row's campaign pane — a
// single closed wave holding one completed issue chip.
const archStatus = (issue: string): CampaignStatus => ({
  project: "beta",
  waves: [
    {
      index: 0,
      status: "completed",
      issues: [{ issueNumber: issue, status: "completed" }],
    },
  ],
  parked: [],
});

test("green live dots pulse when live even with zero running — they track the stream, not work (§5, #100)", () => {
  // Regression guard for the misdirected first #100 attempt: it hung a running-gate on the
  // green dot so an idle campaign (0 running) stopped pulsing. The green dots must stay live.
  const idle = renderStatusPage({
    project: "beta",
    waves: [{ index: 0, status: "running", issues: [{ issueNumber: "1", status: "completed" }] }],
    parked: [],
  });
  assert.doesNotMatch(idle, /data-running/);
  assert.match(idle, /\.live-indicator::before \{[^}]*animation: chip-pulse[^}]*infinite/);
});
test("status dots never shrink under flex fill pressure — one shared base gives .dot/.repo-dot/.tail-dot/.lv-dot flex:none (#234)", () => {
  const campaign = renderStatusPage(
    {
      project: "beta",
      waves: [
        {
          index: 0,
          status: "running",
          issues: [{ issueNumber: "212", status: "running" }],
        },
      ],
      parked: [],
    },
    { prune: true },
  );
  // A wave-member row is a flex container whose ellipsised title exerts fill pressure;
  // a status dot with the default flex:0 1 auto collapses horizontally by a title-length
  // dependent amount, rendering as a pill or bar instead of a circle (#234). The four
  // status dots share one base rule so the "small solid circle that never shrinks"
  // invariant — border-radius + flex:none — is written once, not four times.
  assert.match(campaign, /\.dot, \.repo-dot, \.tail-dot, \.lv-dot \{[^}]*flex: none[^}]*\}/);
  assert.match(campaign, /\.dot, \.repo-dot, \.tail-dot, \.lv-dot \{[^}]*border-radius: 999px[^}]*\}/);
});
test("renderStatusPage greys the Redrive campaign control with a one-line reason while a campaign process is live (#325)", () => {
  // Redrive picks up the whole campaign (design §7, §11): a campaign control on the project
  // page, never an issue move. While a campaign process still holds the lease — the observed
  // bug fired it on a draining wave — it renders disabled with the reason, and no dialog opens.
  const live = renderStatusPage(
    {
      project: "beta",
      name: "checkout revamp",
      waves: [{ index: 0, status: "running", issues: [{ issueNumber: "201", status: "running" }] }],
      parked: [],
    },
    { prune: true, graft: true, leaseLive: true, baseBranch: "main" },
  );
  assert.match(live, /class="redrive-btn"[^>]*data-redrive-open[^>]*disabled/);
  assert.match(live, /class="redrive-reason">a campaign process is still running</);
  // The old always-fires red-base banner is gone — the greyed-until-safe control replaces it.
  assert.doesNotMatch(live, /class="redrive-banner"/);
  // No confirm dialog renders while the control is disabled — there is nothing to confirm.
  assert.doesNotMatch(live, /class="redrive-dialog"/);
});
test("renderStatusPage enables the Redrive control with a naming confirm dialog when the campaign is stopped and the lease is dead (#325)", () => {
  // A campaign parked on a red base with no live process is exactly when a redrive is safe:
  // the fold is stopped and the lease is dead (design §7, §11). The control enables and opens
  // a dialog naming what will happen — the campaign, the wave it re-enters, its members, the base.
  const parked = renderStatusPage(
    {
      project: "beta",
      name: "checkout revamp",
      waves: [
        { index: 0, status: "completed", issues: [{ issueNumber: "101", status: "completed" }] },
        {
          index: 1,
          status: "parked",
          reason: "red-base",
          issues: [
            { issueNumber: "201", status: "completed" },
            { issueNumber: "202", status: "completed" },
          ],
        },
      ],
      parked: [],
    },
    { prune: true, graft: true, leaseLive: false, baseBranch: "main" },
  );
  // Enabled: the button opens the dialog and is not disabled.
  assert.match(parked, /<button type="button" class="redrive-btn" data-redrive-open>Redrive<\/button>/);
  assert.doesNotMatch(parked, /class="redrive-btn"[^>]*disabled/);
  // The dialog names the campaign, the resume wave (wave 2), its members and the base.
  assert.match(parked, /<dialog class="redrive-dialog" data-redrive-dialog>/);
  assert.match(parked, /Redrive <strong>checkout revamp<\/strong>: re-enters wave 2 — #201, #202 — on <code>main<\/code>/);
  // Only Confirm POSTs /redrive (project-scoped, no taskId); Cancel is the default (autofocus)
  // and does not submit.
  assert.match(
    parked,
    /<form method="post" action="\/redrive" class="redrive-dialog-actions" data-redrive-form><input type="hidden" name="project" value="beta" \/>/,
  );
  assert.match(parked, /<button type="button" class="redrive-cancel" data-redrive-cancel autofocus>Cancel<\/button>/);
  assert.match(parked, /<button type="submit" class="redrive-confirm" data-redrive-confirm>Redrive<\/button>/);
  // The dialog carries one inline status element — where a refusal, a startup death or the
  // "started" note lands once the confirm is sent by fetch (#369). Hidden until it has words.
  assert.match(parked, /<p class="redrive-status" data-redrive-status role="status" hidden><\/p><\/dialog>/);
  // The page ships the dialog's open/cancel wiring, re-run on live refresh like graft.
  assert.match(parked, /function wireRedrive\(\)/);
  assert.match(parked, /wireRedrive\(\);/);
});
test("renderStatusPage enables the Redrive control for a campaign stopped between waves after a prune (#366)", () => {
  // Wave 0's only parked member was pruned, so wave 0 folds `completed` and the campaign folds
  // `unstarted` — yet wave 1 has never run. That is a stopped campaign, not a never-run one, so
  // the control enables and the dialog names the wave a redrive re-enters.
  const stopped = renderStatusPage(
    {
      project: "jjforge",
      name: "forge",
      waves: [
        {
          index: 0,
          status: "completed",
          issues: [
            { issueNumber: "776", status: "completed" },
            { issueNumber: "348", status: "parked", membership: "pruned" },
            { issueNumber: "74", status: "completed" },
          ],
        },
        { index: 1, status: "unstarted", issues: [{ issueNumber: "10", status: "unstarted" }] },
      ],
      parked: [],
    },
    { prune: true, graft: true, leaseLive: false, baseBranch: "main" },
  );
  assert.match(stopped, /<button type="button" class="redrive-btn" data-redrive-open>Redrive<\/button>/);
  assert.doesNotMatch(stopped, /class="redrive-btn"[^>]*disabled/);
  assert.match(stopped, /Redrive <strong>forge<\/strong>: re-enters wave 2 — #10 — on <code>main<\/code>/);
});
test("renderStatusPage greys the Redrive control on a settled campaign — nothing to redrive (#325)", () => {
  // Every wave closed → the campaign is settled; there is no stopped campaign to pick up, so
  // the control is disabled with that reason (the graft affordance renders nothing, as before).
  const settled = renderStatusPage(
    {
      project: "beta",
      waves: [{ index: 0, status: "completed", issues: [{ issueNumber: "101", status: "completed" }] }],
      parked: [],
    },
    { prune: true, graft: true, leaseLive: false, baseBranch: "main" },
  );
  assert.match(settled, /class="redrive-btn"[^>]*disabled/);
  assert.match(settled, /class="redrive-reason">the campaign is settled — nothing to redrive</);
});
test("the Redrive control reads the risky-action coral — enabled button, dialog outline and confirm (#328)", () => {
  // Redrive discards/re-runs work, so it is a risky action (Appendix A): its enabled button and
  // its confirm surface wear the risky-action coral (--color-red), not the plain teal accent a
  // benign link wears. The greyed-unless-safe disabled state stays neutral — colour is never the
  // only channel, the confirm dialog and the disabled-with-reason are the load-bearing guards.
  const page = renderStatusPage(
    {
      project: "beta",
      waves: [{ index: 0, status: "parked", reason: "red-base", issues: [{ issueNumber: "201", status: "completed" }] }],
      parked: [],
    },
    { prune: true, graft: true, leaseLive: false, baseBranch: "main" },
  );
  // The enabled button wears coral.
  assert.match(page, /\.redrive-btn \{[^}]*background: var\(--color-red\)/);
  // Its disabled state stays neutral (the grey greyed-out control), untouched.
  assert.match(page, /\.redrive-btn:disabled \{[^}]*border: 1px solid var\(--color-secondary\)/);
  // The confirm dialog is the 1px-outline confirmation treatment, in coral.
  assert.match(page, /\.redrive-dialog \{[^}]*border: 1px solid var\(--color-red\)/);
  // The Confirm button wears coral too.
  assert.match(page, /\.redrive-confirm \{[^}]*background: var\(--color-red\)/);
});
// A campaign in flight on its second wave — wave 1 completed, wave 2 running — so the Stop
// control's "wave N" (the first not-completed display wave, from 1) reads wave 2.
const stopCampaign = (stopPending?: boolean): CampaignStatus => ({
  project: "beta",
  name: "checkout revamp",
  waves: [
    { index: 0, status: "completed", issues: [{ issueNumber: "101", status: "completed" }] },
    { index: 1, status: "running", issues: [{ issueNumber: "201", status: "running" }] },
  ],
  parked: [],
  ...(stopPending === undefined ? {} : { stopPending }),
});
const campaignControls = (html: string) => html.slice(html.indexOf('class="campaign-controls"'), html.indexOf('class="waves-grid"'));
test("renderStatusPage greys the Stop campaign control with its reason while no campaign holds the lease (#432)", () => {
  const html = campaignControls(renderStatusPage(stopCampaign(true), { prune: true, graft: true, leaseLive: false }));
  assert.match(
    html,
    /<div class="stop-control"><button type="button" class="stop-btn" data-stop-open disabled>Stop<\/button><span class="stop-reason">no campaign running<\/span><\/div>/,
  );
  assert.doesNotMatch(html, /data-stop-dialog/);
  // A campaign that died after a stop request is not still stopping.
  assert.doesNotMatch(html, /stop pending/i);
});
test("renderStatusPage enables the Stop control with a confirm dialog offering a graceful stop or stop now (#432)", () => {
  const html = campaignControls(renderStatusPage(stopCampaign(), { prune: true, graft: true, leaseLive: true }));
  assert.match(html, /<button type="button" class="stop-btn" data-stop-open>Stop<\/button>/);
  assert.match(html, /<dialog class="stop-dialog" data-stop-dialog>/);
  // The text names the campaign and the wave in flight, and what each stop does.
  const text = html.slice(html.indexOf('class="stop-dialog-text"'), html.indexOf("data-stop-form"));
  assert.match(text, /<strong>checkout revamp<\/strong>/);
  assert.match(text, /wave 2/);
  assert.match(text, /finish and merge/);
  assert.match(text, /mid-turn/);
  assert.match(text, /redrive/);
  assert.match(
    html,
    /<form method="post" action="\/stop" class="stop-dialog-actions" data-stop-form><input type="hidden" name="project" value="beta" \/>/,
  );
  assert.match(html, /<button type="button" class="stop-cancel" data-stop-cancel autofocus>Cancel<\/button>/);
  assert.match(html, /<button type="submit" class="stop-graceful" data-stop-graceful>Stop after this wave<\/button>/);
  assert.match(html, /<button type="submit" class="stop-now" name="now" value="1" data-stop-now>Stop now<\/button>/);
  assert.match(html, /<p class="stop-status" data-stop-status role="status" hidden><\/p><\/dialog>/);
  assert.doesNotMatch(html, /stop pending/i);
});
test("renderStatusPage shows a pending stop — the button reads Stop pending and the dialog offers only stop now (#432)", () => {
  const html = campaignControls(renderStatusPage(stopCampaign(true), { prune: true, graft: true, leaseLive: true }));
  assert.match(html, /<button type="button" class="stop-btn" data-stop-open>Stop pending<\/button>/);
  assert.match(html, /<span class="stop-pending">stop pending: finishing wave 2<\/span>/);
  assert.match(html, /data-stop-cancel autofocus>Cancel</);
  assert.match(html, /data-stop-now>Stop now</);
  assert.doesNotMatch(html, /Stop after this wave/);
});
test("the Stop control wears the plain accent and only stop now the risky-action coral (#432)", () => {
  const page = renderStatusPage(stopCampaign(), { prune: true, graft: true, leaseLive: true });
  assert.match(page, /\.stop-btn \{[^}]*background: var\(--color-primary\)/);
  assert.match(page, /\.stop-btn:disabled \{[^}]*border: 1px solid var\(--color-secondary\)/);
  assert.match(page, /\.stop-graceful \{[^}]*background: var\(--color-primary\)/);
  assert.match(page, /\.stop-now \{[^}]*background: var\(--color-red\)/);
});
test("the Stop dialog submits by fetch with an in-flight state, reporting a refusal inside the dialog (#432)", () => {
  // The page ships the shipped script and re-wires it on every live refresh, like redrive.
  const html = renderStatusPage(stopCampaign(), { prune: true, graft: true, leaseLive: true });
  assert.ok(html.includes(STOP_SCRIPT));
  assert.match(html, /wireStop\(\);/);
  const submit = STOP_SCRIPT.slice(STOP_SCRIPT.indexOf('form.addEventListener("submit"'));
  assert.match(submit, /event\.preventDefault\(\);/);
  // The pressed button rides the body, so Stop now carries `now=1` as the native POST would.
  assert.match(submit, /new FormData\(form, pressed\)/);
  assert.match(submit, /fetch\("\/stop"/);
  // Entering flight sets aria-busy, relabels the pressed button "stopping…" and disables both submits.
  assert.match(
    STOP_SCRIPT,
    /const enterFlight = \(pressed\) => \{[^}]*form\.setAttribute\("aria-busy", "true"\)[^}]*pressed\.textContent = "stopping…"[^}]*b\.disabled = true[^}]*\}/,
  );
  // A busy guard returns before a second fetch; the clear runs in a finally on every exit.
  assert.match(submit, /if \(busy\) return;[\s\S]*fetch\("\/stop"/);
  assert.match(submit, /\} finally \{[^}]*busy = false;[^}]*clearFlight\(pressed\);[^}]*\}/);
  assert.match(STOP_SCRIPT, /const clearFlight = \(pressed\) => \{[^}]*form\.removeAttribute\("aria-busy"\)[^}]*\}/);
  // A refusal (409) or a broken stop (502) shows the route's own words inside the dialog.
  assert.match(submit, /if \(!res\.ok\) \{[^}]*showErr\(\(await res\.text\(\)\)\.trim\(\)[^}]*return;[^}]*\}/);
  assert.match(STOP_SCRIPT, /dialog\.querySelector\("\[data-stop-status\]"\)/);
  // A followed 303 goes to the board, where the pending stop shows off the event log.
  assert.match(submit, /location\.assign\(res\.url\);/);
});
test("renderStatusPage puts a quiet graft input on the summary line, greyed at rest (#202, #168)", () => {
  const runningCampaign = {
    project: "beta",
    waves: [{ index: 0, status: "running" as const, issues: [{ issueNumber: "201", status: "running" as const }] }],
    parked: [],
  };
  // Mockup 1a: the graft affordance rides the campaign summary line (project · N issues ·
  // M waves), not a banner. A form POSTing to /graft carries the project and a quiet ids
  // input; the button is greyed/disabled at rest and only activates once ids are typed.
  const withGraft = renderStatusPage(runningCampaign, { prune: true, graft: true });
  // The input lives inside the summary line, not a standalone banner.
  assert.doesNotMatch(withGraft, /class="graft-banner"/);
  const summary = withGraft.slice(withGraft.indexOf('class="campaign-summary"'), withGraft.indexOf('class="waves-grid"'));
  assert.match(summary, /class="campaign-meta"/);
  assert.match(summary, /<form method="post" action="\/graft"[^>]*>/);
  assert.match(summary, /name="project" value="beta"/);
  assert.match(summary, /name="ids"[^>]*placeholder="graft issue ids"/);
  // The graft button is disabled at rest — it activates client-side once ids are entered.
  assert.match(summary, /class="graft-btn"[^>]*disabled/);

  // Without the graft page option, no graft control — the same gating prune rides.
  const withoutGraft = renderStatusPage(runningCampaign, { prune: true });
  assert.doesNotMatch(withoutGraft, /action="\/graft"/);
  assert.doesNotMatch(withoutGraft, /class="campaign-summary"/);
});
test("renderStatusPage offers no graft affordance — and no 'final wave' notice — on a settled campaign (#307)", () => {
  // Graft is offered only while the campaign is unsettled (design §11). A settled campaign
  // (every wave closed) has nothing live-or-resumable to layer into, so the affordance
  // renders nothing at all — no graft form, and none of the old "final wave" refusal notice
  // (#202's structural-disable message, superseded). The campaign meta still renders.
  const finished = {
    project: "beta",
    waves: [
      { index: 0, status: "completed" as const, issues: [{ issueNumber: "101", status: "completed" as const }] },
      { index: 1, status: "completed" as const, issues: [{ issueNumber: "201", status: "completed" as const }] },
    ],
    parked: [],
  };
  const html = renderStatusPage(finished, { prune: true, graft: true });
  const summary = html.slice(html.indexOf('class="campaign-summary"'), html.indexOf('class="waves-grid"'));
  // The meta still reads, but the graft input, the refusal, and the "final wave" words are gone.
  assert.match(summary, /class="campaign-meta"/);
  assert.doesNotMatch(html, /graft-refused/);
  assert.doesNotMatch(html, /class="graft-refusal"/);
  assert.doesNotMatch(html, /final wave/i);
  assert.doesNotMatch(html, /<form method="post" action="\/graft"/);
});
test("renderStatusPage marks a freshly-grafted wave with a static teal edge, not motion (#202, §5)", () => {
  const grafted = {
    project: "beta",
    waves: [
      { index: 0, status: "running" as const, issues: [{ issueNumber: "201", status: "running" as const }] },
      {
        index: 1,
        status: "unstarted" as const,
        issues: [{ issueNumber: "305", status: "unstarted" as const, membership: "grafted" as const }],
      },
    ],
    parked: [],
  };
  const html = renderStatusPage(grafted, { prune: true, graft: true });
  // A wave carrying a grafted issue (the membership axis) is marked, and takes the teal
  // product accent on its edge so the new card reads at a glance on the live refresh.
  assert.match(html, /class="wave unstarted has-grafted"/);
  assert.match(html, /\.wave\.has-grafted \{ border-top-color: var\(--color-primary\); \}/);
  // §5 reserves motion for the work/stream channels — the mockup's teal pulse is
  // translated to this static emphasis (CLAUDE.md rule 5). No new colour animation: the
  // only @keyframes on the page stays chip-pulse (the §5 invariant test #100 also pins).
  assert.deepEqual([...new Set([...html.matchAll(/@keyframes ([\w-]+)/g)].map((m) => m[1]))], ["chip-pulse"]);
});
test("renderStatusPage mutes the graft input's placeholder so it reads as an example, not a value (#236)", () => {
  const running = {
    project: "beta",
    waves: [{ index: 0, status: "running" as const, issues: [{ issueNumber: "201", status: "running" as const }] }],
    parked: [],
  };
  const html = renderStatusPage(running, { prune: true, graft: true });
  // The `graft issue ids` placeholder is a hint, not entered content — it renders muted
  // (the dim token) so it reads as an example rather than a typed value, while real typed
  // ids keep the full text colour on `.graft-ids` itself.
  assert.match(html, /\.graft-ids::placeholder \{ color: var\(--color-dim\); \}/);
  assert.match(html, /\.graft-ids \{[^}]*color: var\(--color-text\);/);
});
test("renderStatusPage ships the graft input's client wiring, re-run on live refresh (#202)", () => {
  const running = {
    project: "beta",
    waves: [{ index: 0, status: "running" as const, issues: [{ issueNumber: "201", status: "running" as const }] }],
    parked: [],
  };
  const html = renderStatusPage(running, { prune: true, graft: true });
  // The graft input is inside #live-region (swapped on every soft-refresh), so its wiring
  // is a function re-run from wireLiveRegion, not a one-shot bind.
  assert.match(html, /function wireGraft\(\)/);
  assert.match(html, /wireGraft\(\);/);
  // It POSTs directly on submit and surfaces a 422 whole-batch rejection inline in the
  // error box (keeping the typed ids), rather than navigating away.
  assert.match(html, /fetch\("\/graft"/);
  assert.match(html, /422/);
  assert.match(html, /data-graft-error/);
  // It validates against the retained dry-run closure endpoint on blur.
  assert.match(html, /\/graft\?preview/);
  // The carry-over reducer is single-sourced into the page via `.toString()` (#329) — the
  // shipped function is the same one the node test drives — and the soft-refresh hands its
  // decision to wireGraft. This asserts the wiring is present, not the rule (that is the
  // reducer's own node test, per ADR 0012); a rule-source-text match here would pass whether
  // or not the rule is correct.
  assert.match(html, /function graftCarry\(\s*captured\b/);
  assert.match(html, /pendingGraftCarry = graftCarry\(/);
  assert.match(html, /if \(pendingGraftCarry\)/);
});
test("renderStatusPage's graft control reads as in-flight during its POST — aria-busy + `grafting…`, distinct from at-rest disabled, cleared on every exit (#327)", () => {
  const running = {
    project: "beta",
    waves: [{ index: 0, status: "running" as const, issues: [{ issueNumber: "201", status: "running" as const }] }],
    parked: [],
  };
  const html = renderStatusPage(running, { prune: true, graft: true });

  // At rest the control is disabled with the resting label `graft`, and the form carries no
  // aria-busy — so the in-flight rendering asserted below is genuinely distinct from the
  // at-rest disabled state (which is identical to a graft that was never accepted).
  const summary = html.slice(html.indexOf('class="campaign-summary"'), html.indexOf('class="waves-grid"'));
  assert.match(summary, /<button type="submit" class="graft-btn" data-graft-submit disabled>graft<\/button>/);
  assert.doesNotMatch(summary, /aria-busy/);

  // On submit the control enters the in-flight state: aria-busy="true" on the form and the
  // button relabelled `grafting…` and held disabled — a signal that is not colour/text-only
  // and differs from the at-rest disabled rendering.
  assert.match(
    html,
    /const enterFlight = \(\) => \{[^}]*form\.setAttribute\("aria-busy", "true"\)[^}]*submit\.textContent = "grafting…"[^}]*submit\.disabled = true[^}]*\}/,
  );

  // Re-submitting while a graft is in flight is impossible — the busy guard returns before
  // any second /graft POST is shelled against the same ids.
  assert.match(html, /if \(busy \|\| !typed\(\)\) return;/);

  // Every exit path clears the in-flight state — the clear runs in a `finally`, so success,
  // 422 and thrown/network error all restore the `graft` label and drop aria-busy, then
  // sync() sets the disabled state from the ids. The finally also tolerates its own nodes
  // being detached by a mid-flight soft-refresh (setAttribute/textContent never throw there).
  assert.match(html, /const clearFlight = \(\) => \{[^}]*form\.removeAttribute\("aria-busy"\)[^}]*submit\.textContent = "graft"[^}]*\}/);
  assert.match(html, /\} finally \{[^}]*busy = false;[^}]*clearFlight\(\);[^}]*sync\(\);[^}]*\}/);
});
test("graft submit branches on res.ok, not one status — every non-422 failure keeps the ids and shows the route body; only success clears (#373)", () => {
  // The bug: the submit handler special-cased 422 and then fell through to the success
  // path, so 502/400/404 were all read as success — the typed ids were wiped and no error
  // shown. The fix branches on res.ok: a non-ok, non-422 response surfaces the route's own
  // body inline via showErr and returns without clearing the input.
  const submit = GRAFT_SCRIPT.slice(GRAFT_SCRIPT.indexOf('fetch("/graft"'));

  // The 422 per-id-verdict rendering is unchanged and still returns before the ok check.
  assert.match(submit, /if \(res\.status === 422\) \{[\s\S]*?data-graft-verdicts[\s\S]*?return;[\s\S]*?\}/);

  // A non-ok response that is not 422 is a failure, not a done graft: it shows the route's
  // own response body through showErr and returns — it does NOT reach the clear.
  assert.match(submit, /if \(!res\.ok\) \{[\s\S]*?showErr\(\(await res\.text\(\)\)[\s\S]*?return;[\s\S]*?\}/);

  // The clear-back-to-rest only runs past the !res.ok guard — i.e. only a genuine success
  // wipes the input.
  assert.match(submit, /if \(!res\.ok\) \{[\s\S]*?return;\s*\}\s*(?:\/\/[^\n]*\n\s*)*ids\.value = "";/);
});
test("graft submit on a 202 (child still running at the cap) clears the ids and shows a persistent 'lands later' note, not a failure (#367)", () => {
  // The route awaits the graft child but caps the wait; on the cap it 202s without killing
  // the child. The batch was NOT refused (a refusal exits with its closure), so the control
  // clears the ids — retaining them would invite a retry that races the first graft — and
  // settles into a persistent note in prune's idiom rather than an error.
  const submit = GRAFT_SCRIPT.slice(GRAFT_SCRIPT.indexOf('fetch("/graft"'));

  // A 202 is handled explicitly, before the generic ok/!ok branches (202 is ok, so without
  // this it would fall through to the silent success clear with no note).
  assert.match(submit, /if \(res\.status === 202\) \{[\s\S]*?ids\.value = "";[\s\S]*?return;[\s\S]*?\}/);
  // The note says the wave will appear when it lands…
  assert.match(submit, /if \(res\.status === 202\) \{[\s\S]*?wave will appear when it lands[\s\S]*?\}/);
  // …and it is a note, not the red error surface (it goes through showNote, not showErr).
  assert.match(submit, /if \(res\.status === 202\) \{(?:(?!showErr)[\s\S])*?showNote\([\s\S]*?\}/);
  // The 202 branch is intercepted before the generic ok success clear — 202 is itself ok, so
  // without an explicit branch it would fall through to the silent success clear with no note.
  assert.ok(submit.indexOf("res.status === 202") < submit.indexOf("if (!res.ok)"), "202 handled before the failure/success fallthrough");
});
test("graft blur preview discloses an unevaluable batch but does not gate it — button stays enabled, batch not marked invalid (#373)", () => {
  // The quieter half of the same hole: a non-ok preview returned silently, so a batch the
  // preview could not evaluate looked identical to one it approved. The fix shows the message
  // inline but leaves the button enabled and does not set invalid — an unevaluable preview
  // informs, it does not refuse.
  const blur = GRAFT_SCRIPT.slice(GRAFT_SCRIPT.indexOf('fetch("/graft?preview'));

  // The non-ok preview now surfaces its message inline instead of returning silently...
  assert.match(blur, /if \(!res\.ok\) \{[\s\S]*?showErr\([\s\S]*?return;[\s\S]*?\}/);
  // ...and the old silent `return` with no disclosure is gone.
  assert.doesNotMatch(blur, /if \(!res\.ok\) return;/);
  // It must not mark the batch invalid — greying would block a batch that may be valid. The
  // only `invalid = true` in the preview path stays behind the closure-rejection check.
  assert.match(blur, /if \(!res\.ok\) \{(?:(?!invalid = true)[\s\S])*?\}/);
});
test("renderStatusPage shows an informational merge-conflict affordance with no action of its own (#171)", () => {
  const held = renderStatusPage(
    {
      project: "beta",
      waves: [
        {
          index: 0,
          status: "running",
          issues: [
            { issueNumber: "611", status: "completed" },
            { issueNumber: "640", status: "parked", reason: "conflict" },
          ],
        },
      ],
      parked: [],
    },
    { prune: true },
  );
  // A merge-conflict-held issue (the conflict park reason) surfaces a "resolve the conflict,
  // then redrive" note...
  assert.match(held, /class="conflict-note"/);
  assert.match(held, /resolve the conflict/i);
  // ...but the note is informational only — it introduces no action form/route of its own.
  const note = held.slice(held.indexOf('class="conflict-note"'));
  const noteBlock = note.slice(0, note.indexOf("</section>"));
  assert.doesNotMatch(noteBlock, /<form/);
  // It points the operator at the campaign's Redrive control and the CLI — the redrive is a
  // whole-campaign move now, not a per-issue one (#325).
  assert.match(noteBlock, /Redrive control/);
  assert.match(noteBlock, /vetinari redrive/);

  // No conflict-held issue → no note.
  const clean = renderStatusPage(
    {
      project: "beta",
      waves: [{ index: 0, status: "running", issues: [{ issueNumber: "611", status: "completed" }] }],
      parked: [],
    },
    { prune: true },
  );
  assert.doesNotMatch(clean, /class="conflict-note"/);
});
test("wave labels read from tmp-log issue titles, resolved through buildStatusWithIssueNames", async () => {
  const dir = join(tmpdir(), `vetinari-status-wave-names-${Date.now()}`);
  seedState(dir, [
    // Wave 0 (many issues) closes; wave 1 (one issue) is now running.
    event("campaign-start", {
      ts: "2025-01-01T00:00:00.000Z",
      waves: [["101", "102", "103"], ["201"]],
      slots: 1,
    }),
    event("wave-start", {
      ts: "2025-01-01T00:01:00.000Z",
      index: 0,
      tasks: ["101", "102", "103"],
    }),
    event("wave-done", {
      ts: "2025-01-01T00:02:00.000Z",
      index: 0,
      merged: ["101", "102", "103"],
    }),
    event("wave-start", {
      ts: "2025-01-01T00:03:00.000Z",
      index: 1,
      tasks: ["201"],
    }),
    // The wave spawns its member: 201 goes running, so the wave folds to `running`
    // (the wave status is a pure fold of its issues now, ADR 0019).
    event("spawn", { ts: "2025-01-01T00:03:30.000Z", taskId: "201", running: 1, left: 0 }),
  ]);
  const titles: Record<string, string> = {
    "101": "config resolution",
    "102": "retry policy",
    "103": "log rotation",
    "201": "cache eviction",
  };

  const status = await buildStatusWithIssueNames({
    ...cfgFor(dir),
    // Unique project so the process-lifetime issue-name cache can't collide with
    // another test's "demo:101".
    project: "wave-names",
    fetchTask: async (id: string) => JSON.stringify({ title: titles[id] }),
  });
  const html = renderStatusPage(status);

  // Many-issue wave (closed): a compact "Wave N" toggle chip with its merged tally; the
  // lead title + "+N" now reads on the full card the chip reveals in the grid.
  assert.match(html, /<span class="check" aria-hidden="true">✓<\/span> Wave 1 <span class="completed-wave-tally">3\/3<\/span><\/button>/);
  assert.match(
    html,
    /<section class="wave completed" id="closed-wave-0" hidden><div class="wave-head"><h2 class="wave-label">Wave 1 — config resolution \+2<\/h2><div class="wave-meta"><span class="wave-tally">3\/3<\/span><span class="wave-status completed">completed<\/span>/,
  );
  // Single-issue wave (open): just that issue's title, in a wave card.
  assert.match(
    html,
    /<section class="wave running"><div class="wave-head"><h2 class="wave-label">Wave 2 — cache eviction<\/h2><div class="wave-meta"><span class="wave-tally">0\/1<\/span><span class="wave-status running">running<\/span>/,
  );
});
test("renderStatusPage names waves festively when the toggle is on (#193)", () => {
  const dir = join(tmpdir(), `vetinari-festive-render-${Date.now()}`);
  seedState(dir, [
    event("campaign-start", {
      ts: "2025-01-01T00:00:00.000Z",
      waves: [["101", "102"], ["201"]],
      titles: { "101": "config resolution", "102": "retry policy", "201": "cache eviction" },
      slots: 1,
    }),
    event("wave-start", { ts: "2025-01-01T00:01:00.000Z", index: 0, tasks: ["101", "102"] }),
    event("wave-done", { ts: "2025-01-01T00:02:00.000Z", index: 0, merged: ["101", "102"] }),
    event("wave-start", { ts: "2025-01-01T00:03:00.000Z", index: 1, tasks: ["201"] }),
  ]);
  const status = buildStatus(cfgFor(dir));

  // Off (default) — labels are exactly today's `Wave N …`, no festive name.
  const plain = renderStatusPage(status);
  assert.match(plain, /<h2 class="wave-label">Wave 2 — cache eviction<\/h2>/);
  assert.match(plain, /Wave 1 <span class="completed-wave-tally">/);
  assert.doesNotMatch(plain, /Susan Sto Helit/);

  // On — cards and the closed-wave chip carry `index · name`; the closed card drops the
  // lead-title collapse (its member rows carry the titles). The offset is no longer stored
  // on the log — it is derived from the `campaign-start` ts, so wave 0/1 draw
  // festiveWaveName(festiveOffsetFor("2025-01-01T00:00:00.000Z"), 0/1) = Susan Sto Helit / Ysabell.
  const festive = renderStatusPage(status, { festive: true });
  assert.match(festive, /<h2 class="wave-label">Wave 2 · Ysabell<\/h2>/);
  assert.match(festive, /<h2 class="wave-label">Wave 1 · Susan Sto Helit<\/h2>/);
  assert.match(festive, /✓<\/span> Wave 1 · Susan Sto Helit <span class="completed-wave-tally">/);
});
test("renderStatusPage renders a nameless Wave N when festive is on but the run reserved no offset (#193)", () => {
  // A run that reserved no festive offset (its status carries no `festiveOffset` — a run from
  // before the feature) still renders plain `Wave N` under the festive toggle: `festiveNameFor`
  // yields no name when `festiveOffset` is undefined, so the label stays nameless. Driven off a
  // status literal because a `campaign-start` now always derives its offset from the start ts —
  // the no-offset case only survives on a CampaignStatus with the field absent.
  const status: CampaignStatus = {
    project: "beta",
    waves: [{ index: 0, status: "running", issues: [{ issueNumber: "201", status: "running" }] }],
    parked: [],
  };
  const festive = renderStatusPage(status, { festive: true });
  assert.match(festive, /<h2 class="wave-label">Wave 1<\/h2>/);
});
test("wave labels and chip hovers render from the log's titles, with no fetchTask", () => {
  const dir = join(tmpdir(), `vetinari-render-log-titles-${Date.now()}`);
  seedState(dir, [
    // Wave 0 (many issues) closes; wave 1 (one issue) is now running.
    event("campaign-start", {
      ts: "2025-01-01T00:00:00.000Z",
      waves: [["101", "102", "103"], ["201"]],
      titles: {
        "101": "config resolution",
        "102": "retry policy",
        "103": "log rotation",
        "201": "cache eviction",
      },
      slots: 1,
    }),
    event("wave-start", {
      ts: "2025-01-01T00:01:00.000Z",
      index: 0,
      tasks: ["101", "102", "103"],
    }),
    event("wave-done", {
      ts: "2025-01-01T00:02:00.000Z",
      index: 0,
      merged: ["101", "102", "103"],
    }),
    event("wave-start", {
      ts: "2025-01-01T00:03:00.000Z",
      index: 1,
      tasks: ["201"],
    }),
    // The wave spawns its member: 201 goes running, so the wave folds to `running`
    // (the wave status is a pure fold of its issues now, ADR 0019).
    event("spawn", { ts: "2025-01-01T00:03:30.000Z", taskId: "201", running: 1, left: 0 }),
  ]);

  // buildStatus over cfgFor's id-echoing fetchTask: the only source of titles is
  // the log, exactly as the dumb-router dashboard reads them (ADR 0002).
  const html = renderStatusPage(buildStatus(cfgFor(dir)));

  // Many-issue wave (closed): a compact "Wave N" toggle chip with its merged tally; the
  // lead title + "+N" now reads on the full card the chip reveals in the grid.
  assert.match(html, /<span class="check" aria-hidden="true">✓<\/span> Wave 1 <span class="completed-wave-tally">3\/3<\/span><\/button>/);
  assert.match(
    html,
    /<section class="wave completed" id="closed-wave-0" hidden><div class="wave-head"><h2 class="wave-label">Wave 1 — config resolution \+2<\/h2><div class="wave-meta"><span class="wave-tally">3\/3<\/span><span class="wave-status completed">completed<\/span>/,
  );
  // Single-issue wave (open): just that issue's title, in a wave card.
  assert.match(
    html,
    /<section class="wave running"><div class="wave-head"><h2 class="wave-label">Wave 2 — cache eviction<\/h2><div class="wave-meta"><span class="wave-tally">0\/1<\/span><span class="wave-status running">running<\/span>/,
  );
  // Every chip carries its own title on hover, alongside its status detail — 201 took
  // an agent slot (the `spawn` seeds it running), so its hover is the title plus that detail.
  assert.match(html, /title="cache eviction&#10;Running in an agent slot \(1 active, 0 waiting\)"/);
  // A chip whose issue also has a status detail carries the title alongside it.
  assert.match(html, /title="config resolution&#10;Merged into base"/);
});
test("renderStatusPage shows a merged/total tally on an open wave card", () => {
  const html = renderStatusPage({
    project: "beta",
    waves: [
      {
        index: 0,
        status: "running",
        issues: [
          { issueNumber: "201", status: "completed" },
          { issueNumber: "202", status: "running" },
        ],
      },
      {
        index: 1,
        status: "unstarted",
        issues: [
          { issueNumber: "301", status: "unstarted" },
          { issueNumber: "302", status: "unstarted" },
        ],
      },
    ],
    parked: [],
  });

  // Each open wave card's head carries its merged/total — one of two done in the
  // running wave, none in the unstarted one — ahead of its state pill in the meta group.
  assert.match(html, /<span class="wave-tally">1\/2<\/span><span class="wave-status running">running<\/span>/);
  assert.match(html, /<span class="wave-tally">0\/2<\/span><span class="wave-status unstarted">unstarted<\/span>/);
});
test("renderStatusPage renders one stable wave-head row: label · merged/total · state · pruned, with the pill outside the label", () => {
  const html = renderStatusPage({
    project: "beta",
    waves: [
      {
        index: 1,
        status: "running",
        issues: [
          {
            issueNumber: "201",
            status: "completed",
            name: "Guest checkout entry point",
          },
          { issueNumber: "202", status: "running" },
          { issueNumber: "203", status: "unstarted", membership: "pruned" },
        ],
      },
    ],
    parked: [],
  });

  // The head is one row: the label in its own element (so a long label can't shove the
  // state pill onto its own line, the Wave 2 vs Wave 3 misalignment), then a meta group
  // ordering merged/total · state pill · pruned tally — the pruned count folded into the
  // row, not floating in the corner.
  assert.match(
    html,
    /<div class="wave-head"><h2 class="wave-label">Wave 2 — Guest checkout entry point \+2<\/h2><div class="wave-meta"><span class="wave-tally">1\/3<\/span><span class="wave-status running">running<\/span><span class="wave-pruned">1 pruned<\/span><\/div><\/div>/,
  );
  // The state pill is no longer nested inside the <h2> label.
  assert.doesNotMatch(html, /<span class="wave-status running">running<\/span><\/h2>/);
});
test("renderStatusPage renders one interactive member row per issue, merging the old chip + title blocks", () => {
  const html = renderStatusPage(
    {
      project: "beta",
      waves: [
        {
          index: 0,
          status: "running",
          issues: [
            {
              issueNumber: "201",
              status: "running",
              name: "wire up the parser",
            },
            { issueNumber: "202", status: "unstarted" },
          ],
        },
      ],
      parked: [],
    },
    { prune: true },
  );

  // One member list, one interactive row per issue: status dot + #NNN + resolved
  // title + status word — no separate chip row and no separate title list.
  assert.match(
    html,
    /<ul class="wave-members"><li><button type="button" class="wave-member running"[^>]*><span class="dot running"><\/span>#201 <span class="wave-member-title">wire up the parser<\/span><small>running<\/small><\/button><\/li>/,
  );
  // An unresolved title falls back to just #NNN (no title span).
  assert.match(
    html,
    /<li><button type="button" class="wave-member unstarted"[^>]*><span class="dot unstarted"><\/span>#202 <small>unstarted<\/small><\/button><\/li>/,
  );
  // The row carries its issue+project so a tap opens the detail sheet, and is flagged
  // prunable when prunable (202 is an unstarted future-wave remainder).
  assert.match(html, /class="wave-member unstarted" title="[^"]*" data-issue="202" data-project="beta" data-prunable="1"/);
  // The old dual blocks are retired — no chip row (`.chips`/`.chip`) and no title list.
  assert.doesNotMatch(html, /class="chips"/);
  assert.doesNotMatch(html, /class="wave-issues"/);
  assert.doesNotMatch(html, /class="chip /);
});
test("renderStatusPage colours a pruned chip and pulses a running one", () => {
  const html = renderStatusPage({
    project: "beta",
    waves: [
      {
        index: 0,
        status: "running",
        issues: [
          { issueNumber: "201", status: "running", name: "live one" },
          { issueNumber: "202", status: "unstarted", membership: "pruned", name: "pruned one" },
        ],
      },
    ],
    parked: [],
  });

  // A pruned member row composes the two axes (ADR 0019): its lifecycle dot/word read
  // `unstarted`, and a `pruned` membership badge rides alongside; the `.wave-member.pruned`
  // class (the membership) reads struck-through…
  assert.match(
    html,
    /<button type="button" class="wave-member unstarted pruned"[^>]*><span class="dot unstarted"><\/span>#202 <span class="wave-member-title">pruned one<\/span><span class="member-badge pruned">pruned<\/span><small>unstarted<\/small><\/button>/,
  );
  assert.match(html, /\.wave-member\.pruned \{ color: var\(--color-text-light-2\); text-decoration: line-through; \}/);
  // …and the wave it left gains a pruned tally in its header, so the prune reads
  // at a glance without counting struck-through chips (one of two issues pruned).
  assert.match(html, /<span class="wave-pruned">1 pruned<\/span>/);
  // …in a distinct pruned colour defined in the stylesheet (ADR 0007's sixth state),
  // scoped to .dot so it tints only the dot, never the whole struck-through chip (#81). The
  // pruned dot's colour is stateColor("pruned") (asserted by value there), carried in the shared
  // dot rules the page splices in.
  assert.match(html, /--color-pruned:/);
  assert.ok(html.includes(STATE_DOT_CSS));
  // A running chip pulses — a keyframed animation on its dot, reduced-motion aware.
  assert.match(html, /@keyframes chip-pulse/);
  assert.match(html, /\.dot\.running \{ animation: chip-pulse/);
  assert.match(html, /prefers-reduced-motion/);
});
test("renderStatusPage shows a running member's phase in place of the word, controlling the pulse (#359)", () => {
  const html = renderStatusPage({
    project: "beta",
    waves: [
      {
        index: 0,
        status: "running",
        issues: [
          // An agent mid-gate: its phase names the running command and the dot keeps pulsing.
          { issueNumber: "201", status: "running", name: "mid gate", phase: { label: "testing · go-unit", steady: false } },
          // A green waiting to merge: nothing executes, so the dot goes steady (`idle`) and the
          // phase replaces the word — never "running".
          { issueNumber: "202", status: "running", name: "green one", phase: { label: "waiting to merge", steady: true } },
        ],
      },
    ],
    parked: [],
  });

  // The phase replaces the status word on the row (never "running · testing"); the row's own
  // lifecycle class stays `running` (it colours the left edge, unchanged).
  assert.match(
    html,
    /<button type="button" class="wave-member running"[^>]*><span class="dot running"><\/span>#201 <span class="wave-member-title">mid gate<\/span><small>testing · go-unit<\/small><\/button>/,
  );
  // The steady phase drops the pulse via the existing `.dot.running.idle` rule — no new colour,
  // just the `idle` class — and still shows the phase word, not "running".
  assert.match(
    html,
    /<button type="button" class="wave-member running"[^>]*><span class="dot running idle"><\/span>#202 <span class="wave-member-title">green one<\/span><small>waiting to merge<\/small><\/button>/,
  );
  assert.doesNotMatch(html, /<small>running<\/small>/);
});
// A wave of 301 (parked on a question, then answered — its record still on disk) beside 302, running.
const seedAnsweredPark = (dir: string) => {
  seedState(dir, [
    event("campaign-start", { ts: "2026-09-02T04:00:00.000Z", waves: [["301", "302"]], slots: 2 }),
    event("wave-start", { ts: "2026-09-02T04:01:00.000Z", index: 0, tasks: ["301", "302"] }),
    event("spawn", { ts: "2026-09-02T04:02:00.000Z", taskId: "301", running: 1, left: 1 }),
    event("spawn", { ts: "2026-09-02T04:02:01.000Z", taskId: "302", running: 2, left: 0 }),
    event("parked", { ts: "2026-09-02T04:10:00.000Z", taskId: "301", reason: "question", detail: "Which?" }),
    event("answered", { ts: "2026-09-02T04:20:00.000Z", taskId: "301", source: "cli" }),
  ]);
  writeFileSync(
    join(dir, "parked", "301.json"),
    JSON.stringify({
      taskId: "301",
      parkedAt: "2026-09-02T04:10:00.000Z",
      reason: "question",
      branch: "agent/301",
      question: "Which?",
      answer: "Redis",
      answeredAt: "2026-09-02T04:20:00.000Z",
    }),
  );
};

test("an answered park under a live campaign renders as a steady `answered` row with no parked card", () => {
  const dir = join(tmpdir(), `vetinari-render-answered-live-${Date.now()}`);
  seedAnsweredPark(dir);
  const html = renderStatusPage(buildStatus(cfgFor(dir), { liveness: "live" }), { leaseLive: true });
  assert.match(
    html,
    /<button type="button" class="wave-member running"[^>]*><span class="dot running idle"><\/span>#301 [^]*?<small>answered<\/small><\/button>/,
  );
  assert.match(html, /<section class="wave running">/);
  assert.doesNotMatch(html, /class="parked-card"/);
});

test("an answered park with no live campaign stays a parked card awaiting re-admit, with Redrive offered", () => {
  const dir = join(tmpdir(), `vetinari-render-answered-idle-${Date.now()}`);
  seedAnsweredPark(dir);
  const html = renderStatusPage(buildStatus(cfgFor(dir), { liveness: "dead" }), { prune: true, graft: true, leaseLive: false });
  assert.match(html, /<button type="button" class="wave-member parked"[^>]*>[^]*?#301 /);
  assert.match(html, /<div class="parked-card-meta">answered — awaiting re-admit · question<\/div>/);
  assert.match(html, /<button type="button" class="redrive-btn" data-redrive-open>Redrive<\/button>/);
});

test("renderStatusPage renders a grafted member row's status dot alongside its grafted badge (#307)", () => {
  // A grafted issue composes the two axes (ADR 0019): its lifecycle dot reads its own
  // status (here running), and the `grafted` membership badge rides alongside — the dot is
  // never suppressed by the membership, so a grafted row still reads its run-state at a glance.
  const html = renderStatusPage(
    {
      project: "beta",
      waves: [
        {
          index: 0,
          status: "running",
          issues: [{ issueNumber: "305", status: "running", membership: "grafted", name: "grafted one" }],
        },
      ],
      parked: [],
    },
    { prune: true, graft: true },
  );
  assert.match(
    html,
    /<button type="button" class="wave-member running grafted"[^>]*><span class="dot running"><\/span>#305 <span class="wave-member-title">grafted one<\/span><span class="member-badge grafted">grafted<\/span><small>running<\/small><\/button>/,
  );
});
test("renderStatusPage's prune panel discloses kept-banked work and carries a standalone explainer", () => {
  const html = renderStatusPage(
    {
      project: "beta",
      waves: [
        {
          index: 0,
          status: "unstarted",
          issues: [{ issueNumber: "401", status: "unstarted" }],
        },
      ],
      parked: [],
    },
    { prune: true },
  );
  // The confirmation is built from the structured closure the endpoint returns:
  // it names the dropped dependents and, separately, states the banked (merged or
  // mergeable) work that is kept — so a confirm never implies banked work leaves.
  assert.match(html, /also drops/);
  assert.match(html, /Keeps banked \(merged or mergeable\)/);
  // A live in-flight wave's kept members are named apart, as still running — never banked (#651).
  assert.match(html, /keptInFlight/);
  assert.match(html, /Still running in the current wave/);
  // A standalone Prune (no Redrive beside it) carries a plain-words explainer of
  // what a prune does, keyed to show only when the issue is prunable and unparked.
  assert.match(html, /id="prune-explainer"/);
  assert.match(html, /everything blocked by it/);
});
test("renderStatusPage renders the repo dropdown (with a no-JS select fallback) and the selected project's body", () => {
  const html = renderStatusPage(
    {
      project: "beta",
      waves: [
        {
          index: 0,
          status: "running",
          issues: [{ issueNumber: "201", status: "running" }],
        },
      ],
      parked: [
        {
          issueNumber: "201",
          reason: "question",
          parkedAt: "now",
          branch: "agent/201",
          description: "Need a choice.",
          options: [],
        },
      ],
    },
    { projects: ["alpha", "beta", "gamma"], selected: "beta" },
  );

  // The primary control is the repo dropdown trigger stating the current scope.
  assert.match(html, /<button type="button" class="repo-trigger"[^>]*aria-haspopup="listbox"/);
  assert.match(html, /<span class="repo-label">beta<\/span>/);
  // The native <select> lives on inside <noscript> as the no-JS switch (posts back to GET /).
  assert.match(html, /<noscript><form[^>]*method="get"[^>]*action="\/"[^>]*class="project-picker">/);
  // No inline handler: the CSP admits none, and inside <noscript> one could never run (#600).
  assert.match(html, /<select name="project">/);
  assert.match(html, /<option value="">All repos<\/option>/);
  assert.match(html, /<option value="beta" selected>beta<\/option>/);
  assert.match(html, /<option value="gamma">gamma<\/option>/);
  // The selected project's own body still renders exactly as the single-project view.
  assert.match(
    html,
    /<section class="wave running"><div class="wave-head"><h2 class="wave-label">Wave 1<\/h2><div class="wave-meta"><span class="wave-tally">0\/1<\/span><span class="wave-status running">running<\/span>/,
  );
  // The parked card carries the project so the sheet routes its reply/prune to it.
  assert.match(html, /<a class="parked-card"[^>]*data-project="beta"/);
});
test("renderStatusPage's repo dropdown states the current scope as the heading trigger, not a native select", () => {
  const html = renderStatusPage(
    {
      project: "acme/tidepool",
      waves: [
        {
          index: 0,
          status: "running",
          issues: [{ issueNumber: "201", status: "running" }],
        },
      ],
      parked: [],
    },
    {
      projects: [
        { project: "jjforge/tidepool", runState: "parked" },
        { project: "acme/tidepool", runState: "running" },
      ],
      selected: "acme/tidepool",
    },
  );

  // The trigger is the page heading and the switcher in one control: a button, not a
  // native <select>, carrying the full owner/name scope as its label plus a chevron.
  assert.match(html, /<div class="repo-dropdown" data-repo-dropdown>/);
  assert.match(
    html,
    /<button type="button" class="repo-trigger" id="repo-trigger" aria-haspopup="listbox" aria-expanded="false" aria-controls="repo-menu">/,
  );
  assert.match(html, /<span class="repo-label">acme\/tidepool<\/span>/);
  assert.match(html, /<span class="repo-chevron" aria-hidden="true">▾<\/span>/);
  // The full owner/name is the label — never abbreviated to just the repo name.
  assert.doesNotMatch(html, /<span class="repo-label">tidepool<\/span>/);
});
test("the repo dropdown shows owner/name from repo while data-project stays the bare project key", () => {
  const html = renderStatusPage(
    {
      project: "vetinari",
      waves: [{ index: 0, status: "running", issues: [] }],
      parked: [],
    },
    {
      projects: [
        {
          project: "vetinari",
          runState: "running",
          repo: "jjforge/vetinari",
        },
        { project: "acme-checkout", runState: "idle" },
      ],
      selected: "vetinari",
    },
  );

  // The trigger heading reads the selected repo's owner/name, not its bare key.
  assert.match(html, /<span class="repo-label">jjforge\/vetinari<\/span>/);
  // Its row shows owner/name too, but routing stays keyed on the bare project key.
  assert.match(
    html,
    /<li class="repo-option selected"[^>]*data-project="vetinari"[^>]*><span class="repo-dot running"[^>]*><\/span><span class="repo-optlabel">jjforge\/vetinari<\/span>/,
  );
  // A project with no remote falls back to its bare key for the label.
  assert.match(
    html,
    /data-project="acme-checkout"[^>]*><span class="repo-dot idle"[^>]*><\/span><span class="repo-optlabel">acme-checkout<\/span>/,
  );
});
test("the repo dropdown menu rows carry a run-state dot, the owner/name label, and a note", () => {
  const html = renderStatusPage(
    {
      project: "acme/tidepool",
      waves: [{ index: 0, status: "running", issues: [] }],
      parked: [],
    },
    {
      projects: [
        { project: "jjforge/tidepool", runState: "parked" },
        { project: "acme/tidepool", runState: "running" },
      ],
      selected: "acme/tidepool",
    },
  );

  // The menu is a listbox; each repo is an option with a dot in its run-state colour,
  // the full owner/name label, and its run state as the note.
  assert.match(html, /<ul class="repo-menu" id="repo-menu" role="listbox" aria-label="Switch repo" tabindex="-1" hidden>/);
  assert.match(
    html,
    /<li class="repo-option" role="option" aria-selected="false" data-project="jjforge\/tidepool" tabindex="-1"><span class="repo-dot parked" aria-hidden="true"><\/span><span class="repo-optlabel">jjforge\/tidepool<\/span><span class="repo-note">parked<\/span><\/li>/,
  );
  // The current scope's row is filled (aria-selected + a .selected class), no checkmark.
  // The current scope's row is the fill (a .selected class + aria-selected), with no
  // checkmark glyph inside the row — the fill alone marks it.
  assert.match(
    html,
    /<li class="repo-option selected" role="option" aria-selected="true" data-project="acme\/tidepool" tabindex="-1"><span class="repo-dot running"[^>]*><\/span><span class="repo-optlabel">acme\/tidepool<\/span><span class="repo-note">running<\/span><\/li>/,
  );
});
test("switching scope resets the view: it navigates (fresh sheet) and closed-wave state is per-repo", () => {
  const html = renderStatusPage(
    {
      project: "beta",
      waves: [
        {
          index: 0,
          status: "completed",
          issues: [{ issueNumber: "201", status: "completed" }],
        },
      ],
      parked: [],
    },
    {
      projects: [
        { project: "alpha", runState: "idle" },
        { project: "beta", runState: "running" },
      ],
      selected: "beta",
    },
  );
  // A scope switch is a navigation, so the target page loads fresh — the issue sheet
  // starts hidden and nothing is pre-opened.
  assert.match(REPO_DROPDOWN_SCRIPT, /location\.href = project \? "\/\?project=" \+ encodeURIComponent\(project\) : "\/";/);
  assert.match(html, /<div id="issue-detail" class="issue-detail"[^>]*hidden>/);
  // Expanded closed-waves are persisted per-repo, so a different scope reads its own
  // (collapsed) set — wave labels aren't unique across repos, so this can't expand the wrong wave.
  assert.match(html, /wireWaveToggles\(".completed-wave-bar", ".completed-wave-chip", "vetinari:closed-waves:"\)/);
  assert.match(html, /const storeKey = storePrefix \+ waveBar\.dataset\.project;/);
});
test("renderStatusPage renders archived runs as a collapsible list of wave cards, with no mode control or raw pane (#222)", () => {
  // Pin the timezone so the local-rendered when-clock is deterministic here (the
  // dedicated #102 test covers the divergent-tz case); UTC keeps `22:22:36`.
  withEnv({ TZ: "UTC" }, () => {
    const html = renderStatusPage(
      {
        project: "beta",
        waves: [
          {
            index: 0,
            status: "running",
            issues: [{ issueNumber: "201", status: "unstarted" }],
          },
        ],
        parked: [],
      },
      {
        selected: "beta",
        archivedRuns: [
          {
            run: "2026-02-01T22-22-36-267Z",
            name: "comms + dashboard",
            startedAt: "2026-02-01T22:22:36.267Z",
            state: "complete",
            issues: 3,
            status: archStatus("101"),
          },
          {
            run: "2026-01-01T00-00-00-000Z",
            startedAt: "2026-01-01T00:00:00.000Z",
            state: "stalled",
            issues: 1,
            status: archStatus("111"),
          },
        ],
      },
    );

    // The shared log-view chrome header (#256) — the .tail-head control bar the
    // live-tail/feed/host-log carry, an "Archived runs" static title and a filter
    // input — replaces the bespoke <h2>Archived runs</h2>.
    assert.doesNotMatch(html, /<h2>Archived runs<\/h2>/);
    assert.match(
      html,
      /<section class="archived-runs"><div class="tail-head"><span class="tail-title tail-title-static">Archived runs<\/span><span class="tail-gap"><\/span><span class="tail-controls"><input type="text" class="tail-filter" placeholder="filter runs…" aria-label="Filter archived runs" data-archive-filter \/><\/span><\/div>/,
    );
    assert.match(html, /<ul class="archive-list" data-project="beta">/);
    // No download/pause .lv-ico buttons on this static, non-downloadable surface (#256).
    const section = html.slice(
      html.indexOf('<section class="archived-runs">'),
      html.indexOf("</section>", html.indexOf('<section class="archived-runs">')),
    );
    assert.doesNotMatch(section, /lv-ico/);
    // A collapsed row renders through the shared `.lv-row` control (not bespoke
    // `.archive-*` chrome): the when-time in the dim `.lv-t` tier, a mapped `.lv-dot`
    // (complete → merged/green), the run name as the brightest `.lv-lead`, and the
    // disposition `state · N issues` as the dim `.lv-verb`.
    assert.match(html, /<li data-run="2026-02-01T22-22-36-267Z">/);
    assert.match(
      html,
      /<button type="button" class="lv-row" aria-expanded="false" aria-controls="archive-body-2026-02-01T22-22-36-267Z"><span class="lv-t">Feb 1, 2026 · 22:22:36<\/span><span class="lv-dot merged"><\/span><span class="lv-msg"><span class="lv-lead">comms \+ dashboard<\/span><span class="lv-verb">complete · 3 issues<\/span><\/span><\/button>/,
    );
    // An unnamed run falls back to its token as the label; issue count pluralizes;
    // stalled maps to the parked (amber) dot (ADR 0019).
    assert.match(
      html,
      /<span class="lv-dot parked"><\/span><span class="lv-msg"><span class="lv-lead">2026-01-01T00-00-00-000Z<\/span><span class="lv-verb">stalled · 1 issue<\/span><\/span>/,
    );
    // The bespoke `.archive-*` chrome is gone.
    assert.doesNotMatch(html, /archive-name|archive-when|archive-state|archive-dot|archive-toggle|archive-chevron/);
    // No mode control at all — an archived run is a single expandable line (#222).
    assert.doesNotMatch(html, /class="archive-modes"/);
    assert.doesNotMatch(html, /class="archive-mode/);
    assert.doesNotMatch(html, /data-mode=/);
    // …and no run-level raw/log pane — the expanded body is the wave-card grid only.
    assert.doesNotMatch(html, /archive-raw/);
    assert.doesNotMatch(html, /data-pane=/);
    // The expanded body reuses the live wave renderer directly — the run's own chip renders.
    assert.match(html, /<div class="archive-body" id="archive-body-2026-02-01T22-22-36-267Z" hidden>[\s\S]*#101 <small>/);
    // Bodies start collapsed (hidden) and rows render newest-first (order preserved).
    assert.match(html, /<div class="archive-body" id="archive-body-2026-02-01T22-22-36-267Z" hidden>/);
    assert.ok(html.indexOf("2026-02-01T22-22-36-267Z") < html.indexOf("2026-01-01T00-00-00-000Z"), "newest-first");
    // A short list has no show-older control.
    assert.doesNotMatch(html, /<button[^>]*class="archive-show-older"/);
  });
});
test("renderStatusPage renders an archived run's when-time in the operator's LOCAL timezone, no UTC suffix (#102)", () => {
  // The gateway runs in the operator's timezone, so the displayed clock localizes.
  // PST is UTC−8 in February: `2026-02-01T22:22:36.267Z` reads `14:22:36` local,
  // and the hardcoded " UTC" suffix is gone (raw-log content, not this chrome, keeps UTC).
  withEnv({ TZ: "America/Los_Angeles" }, () => {
    const html = renderStatusPage(
      { project: "beta", waves: [], parked: [] },
      {
        selected: "beta",
        archivedRuns: [
          {
            run: "2026-02-01T22-22-36-267Z",
            name: "comms + dashboard",
            startedAt: "2026-02-01T22:22:36.267Z",
            state: "complete",
            issues: 1,
            status: archStatus("101"),
          },
        ],
      },
    );
    assert.match(html, /<span class="lv-t">Feb 1, 2026 · 14:22:36<\/span>/);
    assert.doesNotMatch(html, /lv-t">[^<]*UTC/);
  });
});
test("renderStatusPage shows a stalled run as stalled and still expands it to its partial waves", () => {
  const html = renderStatusPage(
    { project: "beta", waves: [], parked: [] },
    {
      selected: "beta",
      // A run cut short: wave 1 merged, wave 2 was in flight when it stopped.
      archivedRun: "2026-05-01T00-00-00-000Z",
      archivedRuns: [
        {
          run: "2026-05-01T00-00-00-000Z",
          startedAt: "2026-05-01T00:00:00.000Z",
          state: "stalled",
          issues: 2,
          status: {
            project: "beta",
            waves: [
              {
                index: 0,
                status: "completed",
                issues: [{ issueNumber: "101", status: "completed" }],
              },
              {
                // The FSM folds a stalled run's in-flight issue to `parked{stalled}` —
                // an archived run never reads as live (#152, ADR 0019).
                index: 1,
                status: "parked",
                issues: [{ issueNumber: "201", status: "parked", reason: "stalled" }],
              },
            ],
            parked: [],
          },
        },
      ],
    },
  );

  // The row reads stalled — the parked (amber) dot and the `.lv-verb` disposition…
  assert.match(
    html,
    /<span class="lv-dot parked"><\/span><span class="lv-msg"><span class="lv-lead">2026-05-01T00-00-00-000Z<\/span><span class="lv-verb">stalled · 2 issues<\/span><\/span>/,
  );
  // …and, opened, its body still shows the partial waves it did run — the in-flight
  // wave/issue folded to the terminal `parked{stalled}`, never `running`.
  // (The live campaign has no waves, so these chips are the archived run's own.)
  assert.match(html, /#101 <small>completed<\/small>/);
  assert.match(html, /#201 <small>parked<\/small>/);
  assert.doesNotMatch(html, /<small>running<\/small>/);
});
test("renderStatusPage opens the archived row named by archivedRun, showing its wave cards (#222)", () => {
  const html = renderStatusPage(
    { project: "beta", waves: [], parked: [] },
    {
      selected: "beta",
      archivedRun: "2026-02-01T00-00-00-000Z",
      archivedRuns: [
        {
          run: "2026-02-01T00-00-00-000Z",
          startedAt: "2026-02-01T00:00:00.000Z",
          state: "complete",
          issues: 1,
          status: archStatus("101"),
        },
      ],
    },
  );

  // The named row opens: its `.lv-row` toggle expanded, its body shown.
  assert.match(html, /<li class="open" data-run="2026-02-01T00-00-00-000Z">/);
  assert.match(html, /<button type="button" class="lv-row" aria-expanded="true" aria-controls="archive-body-2026-02-01T00-00-00-000Z"/);
  // The body shows and holds the wave-card grid directly — no mode toggle, no raw pane.
  assert.match(html, /<div class="archive-body" id="archive-body-2026-02-01T00-00-00-000Z">[\s\S]*#101 <small>/);
  assert.doesNotMatch(html, /archive-mode/);
  assert.doesNotMatch(html, /archive-raw/);
  assert.doesNotMatch(html, /data-pane=/);
});
test("renderStatusPage carries no raw-specific archive CSS on phone-width (#222)", () => {
  const html = renderStatusPage(
    { project: "beta", waves: [], parked: [] },
    {
      selected: "beta",
      archivedRun: "2026-02-01T00-00-00-000Z",
      archivedRuns: [
        {
          run: "2026-02-01T00-00-00-000Z",
          startedAt: "2026-02-01T00:00:00.000Z",
          state: "complete",
          issues: 1,
          status: archStatus("101"),
        },
      ],
    },
  );

  // The raw-log pane and mode toggle are gone, so their ≤640px overrides are gone
  // with them — no leftover .archive-raw / .archive-modes / .archive-pane rules.
  assert.doesNotMatch(html, /\.archive-raw/);
  assert.doesNotMatch(html, /\.archive-modes/);
  assert.doesNotMatch(html, /\.archive-pane/);
  assert.doesNotMatch(html, /\.archive-mode/);
});
test("renderStatusPage ships the archived-list client wiring: expand/collapse (one open at a time) and the filter, and nothing raw/log (#222, #256)", () => {
  const html = renderStatusPage(
    { project: "beta", waves: [], parked: [] },
    {
      selected: "beta",
      archivedRuns: [
        {
          run: "2026-02-01T00-00-00-000Z",
          startedAt: "2026-02-01T00:00:00.000Z",
          state: "complete",
          issues: 1,
          status: archStatus("101"),
        },
      ],
    },
  );
  // The page embeds the archived-list script…
  assert.ok(html.includes(ARCHIVE_LIST_SCRIPT), "page includes ARCHIVE_LIST_SCRIPT");
  // …a row's shared `.lv-row` head toggles its body open/closed…
  assert.match(ARCHIVE_LIST_SCRIPT, /row\.querySelector\("\.lv-row"\)/);
  assert.doesNotMatch(ARCHIVE_LIST_SCRIPT, /\.archive-toggle/);
  // …one row open at a time (opening closes the others)…
  assert.match(
    ARCHIVE_LIST_SCRIPT,
    /for \(const other of archiveRows\) if \(other !== row && other\.classList\.contains\("open"\)\) closeRow\(other\);/,
  );
  // …the URL reducer is shipped to the browser (#333) so open/close mirror the run into the
  // URL through the node-tested archiveRunHref…
  assert.match(ARCHIVE_LIST_SCRIPT, /function archiveRunHref/);
  // …closing a row clears run= (syncUrl(null)), so a reload renders the list collapsed…
  assert.match(ARCHIVE_LIST_SCRIPT, /closeRow = \(row\) => \{[\s\S]*syncUrl\(null\);/);
  // …and opening records the newly-opened run *after* closing the others, so opening B while A
  // is open leaves the URL naming only B — the ordering invariant closeRow-then-syncUrl relies on.
  assert.match(ARCHIVE_LIST_SCRIPT, /openRow = \(row\) => \{[\s\S]*closeRow\(other\);[\s\S]*syncUrl\(row\.dataset\.run\);/);
  // …and typing in the shared filter hides the non-matching li[data-run] rows over
  // their visible summary text (archiveRowMatches — the feed/host-log filter contract).
  assert.match(ARCHIVE_LIST_SCRIPT, /function archiveRowMatches/);
  assert.match(
    ARCHIVE_LIST_SCRIPT,
    /filterEl\.addEventListener\("input", \(\) => \{[\s\S]*row\.hidden = !archiveRowMatches\(row\.querySelector\("\.lv-row"\)\.textContent, filterEl\.value\);/,
  );
  // The dropped show-older cap leaves no show-older wiring behind.
  assert.doesNotMatch(ARCHIVE_LIST_SCRIPT, /showOlder|archive-show-older|archive-older-row/);
  // The raw/log surface is gone: no mode switch, no /archive/log fetch, no line-number
  // deep-links, no filter, no Download JSON, no cap machinery.
  assert.doesNotMatch(ARCHIVE_LIST_SCRIPT, /\/archive\/log/);
  assert.doesNotMatch(ARCHIVE_LIST_SCRIPT, /archive-raw/);
  assert.doesNotMatch(ARCHIVE_LIST_SCRIPT, /highlightJsonLine/);
  assert.doesNotMatch(ARCHIVE_LIST_SCRIPT, /cappedRawRows/);
  assert.doesNotMatch(ARCHIVE_LIST_SCRIPT, /humanizedRow/);
  assert.doesNotMatch(ARCHIVE_LIST_SCRIPT, /rawMode|MODE_KEY|localStorage/);
  assert.doesNotMatch(ARCHIVE_LIST_SCRIPT, /data-archive-raw-save|Download JSON/);
  assert.doesNotMatch(ARCHIVE_LIST_SCRIPT, /#L|mode=raw/);
});
test("renderStatusPage makes archived campaign chips open the issue sheet against the archived run, read-only", () => {
  const html = renderStatusPage(
    { project: "beta", waves: [], parked: [] },
    {
      selected: "beta",
      archivedRuns: [
        {
          run: "2026-02-01T00-00-00-000Z",
          startedAt: "2026-02-01T00:00:00.000Z",
          state: "complete",
          issues: 1,
          status: {
            project: "beta",
            waves: [
              {
                index: 0,
                status: "completed",
                issues: [{ issueNumber: "101", status: "completed" }],
              },
            ],
            parked: [],
          },
        },
      ],
    },
  );
  // The chip carries its issue, project and the run token, so the shared sheet reads
  // the archived run's own log (its turn log lives there, not in the live log).
  assert.match(html, /data-issue="101" data-project="beta" data-run="2026-02-01T00-00-00-000Z"/);
  // Read-only: an archived chip is never prunable (a finished run has nothing to prune).
  assert.doesNotMatch(html, /data-issue="101"[^>]*data-prunable/);
  // The shared sheet forwards a run token to /api/issue so it can read the archive.
  assert.match(ISSUE_DETAIL_SHEET_SCRIPT, /run \? "&run=" \+ encodeURIComponent\(run\) : ""/);
});
test("renderStatusPage renders every archived run in the scrollable pane, no show-older cap (#256)", () => {
  const runs = Array.from({ length: 22 }, (_, i) => {
    const day = String(22 - i).padStart(2, "0");
    return {
      run: `2026-01-${day}T00-00-00-000Z`,
      startedAt: `2026-01-${day}T00:00:00.000Z`,
      state: "complete" as const,
      issues: 1,
      status: archStatus(String(100 + i)),
    };
  });
  const html = renderStatusPage({ project: "beta", waves: [], parked: [] }, { selected: "beta", archivedRuns: runs });

  // Every row renders — a list longer than the old cap is not truncated…
  assert.equal([...html.matchAll(/<li(?: class="open")? data-run=/g)].length, 22);
  // …none render hidden (the cap is gone; the pane scrolls instead)…
  assert.doesNotMatch(html, /<li data-run="[^"]*" hidden>/);
  // …and there is no show-older control or its row.
  assert.doesNotMatch(html, /archive-show-older/);
  assert.doesNotMatch(html, /archive-older-row/);
});
test("renderStatusPage omits the campaign name from the meta line for an unnamed run", () => {
  const html = renderStatusPage({
    project: "beta",
    waves: [{ index: 0, status: "running", issues: [] }],
    parked: [],
  });
  assert.doesNotMatch(html, /class="run-name"/);
  assert.doesNotMatch(html, /class="campaign-name"/);
  // The counts still render — an unnamed campaign is still a campaign.
  assert.match(html, /<p class="campaign-meta">0 issues · 1 wave<\/p>/);
});
test("renderStatusPage renders no archived-runs section when a project has none", () => {
  const html = renderStatusPage({ project: "demo", waves: [], parked: [] }, { selected: "demo" });
  assert.doesNotMatch(html, /class="archived-runs"/);
  assert.doesNotMatch(html, /class="archived-run"/);
});
test("renderStatusPage omits the project dropdown when no project list is given", () => {
  const html = renderStatusPage({ project: "demo", waves: [], parked: [] });

  assert.doesNotMatch(html, /class="repo-dropdown"/);
  assert.doesNotMatch(html, /class="project-picker"/);
  assert.doesNotMatch(html, /<select name="project"/);
  // A single-project view with no repo list falls back to a plain <h1> heading.
  assert.match(html, /<h1>demo<\/h1>/);
});
test("renderStatusPage uses the jjforge dark palette", () => {
  const html = renderStatusPage({ project: "demo", waves: [], parked: [] });

  assert.match(html, /--color-body: #090c10/);
  assert.match(html, /--color-primary: #3fb9b0/);
  assert.match(html, /--color-box-header: #10151b/);
  assert.match(html, /--color-text: #e6edf3/);
  assert.match(html, /background: var\(--color-body\)/);
  assert.doesNotMatch(html, /radial-gradient/);
});
test("renderStatusPage does not render the color legend under the heading", () => {
  const html = renderStatusPage({ project: "demo", waves: [], parked: [] });

  assert.doesNotMatch(html, /Green completed · Yellow parked · Red failure/);
});
test("renderStatusPage makes issue chips tap-friendly for touch devices", () => {
  const html = renderStatusPage({
    project: "demo",
    waves: [
      {
        index: 0,
        status: "running",
        issues: [
          {
            issueNumber: "101",
            status: "running",
            name: "Add login flow",
            detail: "Agent turn 2 finished; waiting for verification/redrive",
          },
        ],
      },
    ],
    parked: [],
  });

  // The chip keeps its hover title and now carries the ids the sheet fetches with.
  assert.match(html, /title="Add login flow&#10;Agent turn 2 finished; waiting for verification\/redrive"/);
  assert.match(html, /class="wave-member [a-z]+"[^>]*data-issue="101"[^>]*data-project="demo"/);
  assert.match(html, /id="issue-detail"/);
  assert.match(html, /el\.addEventListener\("click"/);
});
test("renderStatusPage opens the issue-detail sheet from a chip, fetching /api/issue", () => {
  const html = renderStatusPage({
    project: "demo",
    waves: [
      {
        index: 0,
        status: "running",
        issues: [{ issueNumber: "101", status: "running", name: "Add login flow" }],
      },
    ],
    parked: [],
  });

  // A dismissible sheet, hidden until an issue is opened.
  assert.match(html, /<div id="issue-detail" class="issue-detail"[^>]*hidden>/);
  assert.match(html, /id="issue-detail-close"/);
  // A sticky header (number, status, title, repo · campaign), meta tiles, and the turn log.
  assert.match(html, /class="issue-detail-header"/);
  assert.match(html, /\.issue-detail-header \{[^}]*position: sticky;/);
  assert.match(html, /class="issue-detail-title"/);
  assert.match(html, /class="issue-detail-context"/);
  assert.match(html, /id="issue-detail-turns"/);
  assert.match(html, /id="issue-detail-turnlog"/);
  // Chips open the sheet, which fetches the reconstructed detail.
  assert.match(html, /openIssue\(/);
  assert.match(html, /fetch\("\/api\/issue\?project="/);
  // Dismissible, and reveal keys off a `show` class over the hidden default.
  assert.match(html, /\.issue-detail\.show \{ display: flex; \}/);
  assert.match(html, /getElementById\("issue-detail-close"\)\.addEventListener\("click"/);
});
test("renderStatusPage gives the sheet a WORKTREE tile and turns-with-duration meta (#90)", () => {
  const html = renderStatusPage({ project: "demo", waves: [], parked: [] });

  // A third meta tile carrying the agent's real worktree path — hidden until a
  // fetched detail carries one, so a run without a preserved worktree shows nothing.
  assert.match(html, /<div class="meta-tile[^"]*" id="issue-detail-worktree-tile" hidden>/);
  assert.match(html, /<span class="meta-label">Worktree<\/span>/);
  assert.match(html, /id="issue-detail-worktree"/);
  // A meta-tile is a flex box, so its display would defeat the UA [hidden] rule;
  // restore the collapse so the worktree tile can hide when the path is absent.
  assert.match(html, /\.meta-tile\[hidden\][^{]*\{ display: none;? \}/);
  // The script reveals the tile only when the detail carries a worktree path…
  assert.match(html, /d\.worktree/);
  // …and presents turns with their working duration (N turns · Mm), not a bare count.
  assert.match(html, /" turn" \+ \(.*\? "" : "s"\) \+ " · "/);
});
test("renderStatusPage renders the turn log newest-first with each turn number in its status colour", () => {
  const html = renderStatusPage({ project: "demo", waves: [], parked: [] });

  // Each turn's number carries the issue's status class, so it reads in the status colour.
  assert.match(html, /"turn-num " \+ .*\bstatus\b/);
  // The turn log region is an ordered list the script fills from the fetched turnLog.
  assert.match(html, /id="issue-detail-turnlog"/);
  assert.match(html, /turnLog/);
  // The status dot palette is shared, so a turn number reuses the same status colours. Each
  // state's colour is `stateColor` (asserted by value there); one structural check confirms the
  // page splices those turn-num rules in, proven once rather than re-pinned per state.
  const turnNumCss = ["completed", "parked", "failed", "running", "unstarted"]
    .map((s) => `.turn-num.${s} { color: ${stateColor(s)}; }`)
    .join(" ");
  assert.ok(html.includes(turnNumCss), "the page splices the stateColor-derived turn-num rules");
});
test("renderStatusPage makes the issue-detail sheet a full-width bottom sheet on mobile", () => {
  const html = renderStatusPage({ project: "demo", waves: [], parked: [] });

  // Desktop: a centred sheet. Mobile: pinned full-width to the bottom.
  assert.match(html, /@media \(max-width: [^)]+\) \{[^}]*\.issue-detail-sheet \{[^}]*width: 100%;/);
  assert.match(html, /\.issue-detail-sheet/);
});
test("renderStatusPage hosts the prune affordance and inline confirm in the tap-detail panel", () => {
  const html = renderStatusPage(
    {
      project: "demo",
      waves: [
        {
          index: 0,
          status: "unstarted",
          issues: [{ issueNumber: "301", status: "unstarted" }],
        },
      ],
      parked: [],
    },
    { prune: true },
  );

  // The panel — not the chip — carries a Prune button (in the one shared move-button style)
  // and a hidden inline confirm.
  assert.match(html, /<button type="button" id="prune-start" class="sheet-btn prune-start">Prune<\/button>/);
  assert.match(html, /<form method="post" action="\/prune" id="prune-confirm"[^>]*hidden>/);
  assert.match(html, /<span class="prune-confirm-text"><\/span>/);
  // The confirm POSTs the existing /prune with confirm=1, carrying taskId+project.
  assert.match(html, /id="prune-confirm"[\s\S]*?name="taskId"[\s\S]*?name="project"[\s\S]*?name="confirm" value="1"/);
  assert.match(html, /<button type="submit" class="prune-confirm-btn">Confirm<\/button>/);
  assert.match(html, /<button type="button" id="prune-cancel" class="prune-cancel">Cancel<\/button>/);
  // The script keys off the prune data: it fetches the JSON preview, discloses the
  // removed list, POSTs the confirm, then shows a transient "pruning…".
  assert.match(html, /\/prune\?preview/);
  assert.match(html, /prune-confirm-text/);
  assert.match(html, /data-prunable/);
  assert.match(html, /method: "POST"/);
  assert.match(html, /pruning/);
});
test("prune's preview leg reads as in-flight while `prune --dry-run` shells — aria-busy + `previewing…`, guarded, cleared in a finally (#365)", () => {
  const preview = ISSUE_DETAIL_SHEET_SCRIPT.slice(
    ISSUE_DETAIL_SHEET_SCRIPT.indexOf('const prunePanel = document.getElementById("prune-panel")'),
  );

  // Entering flight marks the Prune button busy (a non-visual signal), relabels it and holds it disabled.
  assert.match(
    preview,
    /const enterPreviewFlight = \(\) => \{[^}]*pruneStart\.setAttribute\("aria-busy", "true"\)[^}]*pruneStart\.textContent = "previewing…"[^}]*pruneStart\.disabled = true[^}]*\}/,
  );
  // A repeat click while the preview is in flight returns before a second fetch.
  assert.match(
    preview,
    /pruneStart\.addEventListener\("click", async \(\) => \{\s*if \(previewBusy\) return;\s*previewBusy = true;\s*enterPreviewFlight\(\);[\s\S]*?fetch\("\/prune\?preview/,
  );
  // The clear runs in a finally, so a failed or thrown preview never leaves the button stuck.
  assert.match(
    preview,
    /const clearPreviewFlight = \(\) => \{[^}]*pruneStart\.removeAttribute\("aria-busy"\)[^}]*pruneStart\.textContent = "Prune"[^}]*pruneStart\.disabled = false[^}]*\}/,
  );
  assert.match(preview, /fetch\("\/prune\?preview[\s\S]*?\} finally \{[^}]*previewBusy = false;[^}]*clearPreviewFlight\(\);[^}]*\}/);
  // A failed preview shows the route's own text in place of the closure.
  assert.match(
    preview,
    /fetch\("\/prune\?preview[\s\S]*?if \(!res\.ok\) \{[\s\S]*?pruneConfirmText\.textContent = \(await res\.text\(\)\)\.trim\(\)/,
  );
});
test("prune's confirm leg reads as in-flight while the awaited prune runs — aria-busy + `pruning…`, guarded, cleared in a finally (#365)", () => {
  const confirm = ISSUE_DETAIL_SHEET_SCRIPT.slice(
    ISSUE_DETAIL_SHEET_SCRIPT.indexOf('const prunePanel = document.getElementById("prune-panel")'),
  );

  // Entering flight marks the confirm form busy and relabels its button pruning…, held disabled.
  assert.match(
    confirm,
    /const enterConfirmFlight = \(\) => \{[^}]*pruneConfirm\.setAttribute\("aria-busy", "true"\)[^}]*pruneConfirmBtn\.textContent = "pruning…"[^}]*pruneConfirmBtn\.disabled = true[^}]*\}/,
  );
  // A second submit while the prune is in flight returns before a second POST.
  assert.match(
    confirm,
    /pruneConfirm\.addEventListener\("submit", async \(event\) => \{\s*event\.preventDefault\(\);\s*if \(confirmBusy \|\| !pruneTaskId\.value\) return;\s*confirmBusy = true;\s*enterConfirmFlight\(\);[\s\S]*?fetch\("\/prune", \{/,
  );
  // The clear runs in a finally, on every exit path.
  assert.match(
    confirm,
    /const clearConfirmFlight = \(\) => \{[^}]*pruneConfirm\.removeAttribute\("aria-busy"\)[^}]*pruneConfirmBtn\.textContent = "Confirm"[^}]*pruneConfirmBtn\.disabled = false[^}]*\}/,
  );
  assert.match(confirm, /fetch\("\/prune", \{[\s\S]*?\} finally \{[^}]*confirmBusy = false;[^}]*clearConfirmFlight\(\);[^}]*\}/);
});
test("prune's confirm branches on res.ok — a failed prune shows the route's text and never claims it will drop from the plan; a 202 is a persistent note (#365)", () => {
  const submit = ISSUE_DETAIL_SHEET_SCRIPT.slice(ISSUE_DETAIL_SHEET_SCRIPT.indexOf('fetch("/prune", {'));

  // A 202 (still running at the cap) is ok, so it is intercepted first and shows the route's
  // own text as the note, keeping the panel (which holds the note) visible.
  assert.match(
    submit,
    /if \(res\.status === 202\) \{(?:(?!prunePanel\.hidden = true)[\s\S])*?pruneNote\.textContent = \(await res\.text\(\)\)\.trim\(\);[\s\S]*?return;[\s\S]*?\}/,
  );
  assert.ok(submit.indexOf("res.status === 202") < submit.indexOf("if (!res.ok)"), "202 handled before the failure/success fallthrough");
  // A non-ok response shows the route's own text and returns before the success note.
  assert.match(submit, /if \(!res\.ok\) \{[\s\S]*?\(await res\.text\(\)\)\.trim\(\)[\s\S]*?return;\s*\}/);
  assert.ok(
    submit.indexOf("if (!res.ok)") < submit.indexOf("will drop from the plan on the next refresh"),
    "failure returns before the success note",
  );
});
test("prune's confirm success keeps the panel (which holds the note) shown, puts away the confirm and Prune, then updates the foot (#448)", () => {
  // The bug: the success branch hid #prune-panel and then wrote the note into #prune-note,
  // a child of that panel, so the acknowledgement was never seen.
  const submit = ISSUE_DETAIL_SHEET_SCRIPT.slice(ISSUE_DETAIL_SHEET_SCRIPT.indexOf('fetch("/prune", {'));
  const success = submit.slice(submit.indexOf("if (!res.ok)"), submit.indexOf("} catch {"));
  const afterFailure = success.slice(success.indexOf("return;"));

  // The success branch never hides the panel, before or after the note.
  assert.doesNotMatch(afterFailure, /prunePanel\.hidden = true/);
  // It writes the note, puts away the confirm and the Prune button so no second prune starts…
  assert.match(
    afterFailure,
    /pruneNote\.textContent = "pruning… #" \+ pruneTaskId\.value \+ " will drop from the plan on the next refresh";/,
  );
  assert.match(afterFailure, /pruneConfirm\.hidden = true;/);
  assert.match(afterFailure, /pruneStart\.hidden = true;/);
  // …and only then updates the foot, so it reflects what is on screen.
  const foot = afterFailure.indexOf("updateFoot();");
  assert.ok(foot > afterFailure.indexOf("pruneConfirm.hidden = true;"), "updateFoot after the confirm is hidden");
  assert.ok(foot > afterFailure.indexOf("pruneStart.hidden = true;"), "updateFoot after Prune is hidden");
});
test("opening an issue clears the prune note, prunable or not, so no earlier issue's note carries over (#448)", () => {
  const open = ISSUE_DETAIL_SHEET_SCRIPT.slice(ISSUE_DETAIL_SHEET_SCRIPT.indexOf("onOpenIssue = (prunable, project, issue) => {"));
  const body = open.slice(0, open.indexOf("\n    };"));
  // The clear sits outside the prunable branch, so a non-prunable open clears it too.
  const outsideBranch = body.slice(0, body.indexOf("if (prunable)")) + body.slice(body.lastIndexOf("}"));
  assert.match(outsideBranch, /pruneNote\.textContent = "";/);
});
test("renderStatusPage hosts a parked reply block with a Reply submit and no sheet Redrive form (#307, #325)", () => {
  const html = renderStatusPage({ project: "demo", waves: [], parked: [] });

  // The sheet carries a reply block, hidden until the opened issue is parked.
  assert.match(html, /<div id="issue-detail-reply" class="issue-detail-reply" hidden>/);
  assert.match(html, /id="reply-question"/);
  assert.match(html, /id="reply-options"/);
  // A free-text reply field posts through the existing /answer path, carrying taskId+project.
  assert.match(html, /<form method="post" action="\/answer" id="reply-form">/);
  assert.match(html, /id="reply-form"[\s\S]*?name="taskId"[\s\S]*?name="project"[\s\S]*?<textarea name="text"/);
  // Reply submits that form; it is associated by `form=` so it can sit outside the form, beside Prune.
  assert.match(html, /<button type="submit" form="reply-form" id="reply-send" class="sheet-btn" hidden>Reply<\/button>/);
  // The sheet has no Redrive form of its own — redrive is a whole-campaign control on the page (#325).
  assert.doesNotMatch(html, /id="redrive-form"/);
});
test("renderStatusPage caps the reply textarea so it stays within the sheet/card (#73)", () => {
  const html = renderStatusPage({ project: "demo", waves: [], parked: [] });
  // A width:100% textarea with padding still spilled past the right edge of the sheet
  // and the parked card; max-width:100% caps it against its padded content box so it
  // never overflows and introduces no horizontal scroll on the sheet.
  assert.match(html, /\btextarea \{[^}]*max-width: 100%/);
});
test("renderStatusPage places Reply and Prune in one sheet-actions row, sized for touch (#307, #325)", () => {
  const html = renderStatusPage({ project: "demo", waves: [], parked: [] }, { prune: true });

  // The issue-level move controls live in the same actions row so they are reachable together;
  // Redrive is no longer among them — it is a campaign control on the page (#325).
  assert.match(
    html,
    /<div class="sheet-actions"><button type="submit" form="reply-form" id="reply-send"[^>]*>Reply<\/button><div id="prune-panel"/,
  );
  assert.doesNotMatch(html, /id="redrive-form"/);
  // A 44px tap target for the shared move button on a phone.
  assert.match(html, /\.sheet-btn \{[^}]*min-height: 44px;/);
  // The actions row is a flex box, so it needs [hidden] restored explicitly or an
  // empty foot (no reply, no prune) would always show its border and padding.
  assert.match(html, /\.sheet-actions\[hidden\][^{]*\{ display: none; \}/);
  // The prune panel is likewise a flex box whose display would defeat the UA
  // [hidden] rule; restore its collapse rule so a non-prunable issue can hide it (#72).
  assert.match(html, /\.prune-panel\[hidden\][^{]*\{ display: none;? \}/);
  // …and the confirm form inside it: its own `display: flex` would defeat the UA
  // [hidden] rule too, so Confirm/Cancel showed by default beside Prune. Restore the
  // collapse so they reveal only in the prune step and the default action row is Prune alone (#90).
  assert.match(html, /\.prune-confirm\[hidden\][^{]*\{ display: none;? \}/);
});
test("renderStatusPage wires the parked reply block: shown when parked, options fill the field", () => {
  const html = renderStatusPage({ project: "demo", waves: [], parked: [] });

  // The reply block reveals only for a parked issue, carrying its ids for /answer.
  assert.match(html, /d\.status === "parked"/);
  assert.match(html, /d\.parked/);
  // Options render as buttons that fill the reply field without submitting it.
  assert.match(html, /"reply-option"/);
  assert.match(html, /replyText\.value = /);
});
test("renderStatusPage gives the parked block a directive heading and labels the turn log (#92)", () => {
  const html = renderStatusPage({ project: "demo", waves: [], parked: [] });

  // The parked block leads with a directive heading, not a flat "Reply & redrive".
  assert.match(html, /class="reply-heading" id="reply-heading">PARKED — NEEDS YOUR ANSWER</);
  assert.doesNotMatch(html, /Reply &amp; redrive/);
  // The turn log is its own labeled section ("Agent turns"), distinct from the meta tiles.
  assert.match(html, /class="turn-log-heading">Agent turns</);
});
test("renderStatusPage shows the duration once and pluralizes the turn count (#92)", () => {
  const html = renderStatusPage({ project: "demo", waves: [], parked: [] });

  // TURNS now carries the working duration (N turns · Mm), so the separate ELAPSED
  // tile is redundant and gone — no tile, no script ref, no formatter output for it.
  assert.doesNotMatch(html, /id="issue-detail-elapsed"/);
  assert.doesNotMatch(html, /<span class="meta-label">Elapsed<\/span>/);
  assert.doesNotMatch(html, /detailElapsed/);
  // The count pluralizes: "1 turn", "N turns" — never the "1 turns" the POC flags.
  assert.match(html, /" turn" \+ \(.*=== 1 \? "" : "s"\)/);
  assert.match(html, /" · "/);
});
test("renderStatusPage renders reply options as full-width lettered rows (#92)", () => {
  const html = renderStatusPage({ project: "demo", waves: [], parked: [] });

  // The options stack one per line as full-width rows, not inline wrapping pills.
  assert.match(html, /\.reply-options \{[^}]*flex-direction: column;/);
  // Each row is a flex row: a fixed letter margin on the left, the label filling the rest.
  assert.match(html, /\.reply-option \{[^}]*display: flex;/);
  assert.match(html, /\.reply-option-letter \{/);
  // An "A:"/"B)"-style marker in the option is pulled into the letter margin; an
  // option with no marker falls back to a positional A/B/C letter from the index.
  assert.match(html, /option\.match\(\/\^\(\[A-Za-z\]\)\[\.\):\]/);
  assert.match(html, /String\.fromCharCode\(65 \+ /);
  assert.match(html, /"reply-option-letter"/);
  assert.match(html, /"reply-option-label"/);
  // Clicking a row still fills the reply field with the full original option text.
  assert.match(html, /replyText\.value = option/);
});
test("renderStatusPage falls back to a no-JS prune form per prunable issue", () => {
  const html = renderStatusPage(
    {
      project: "demo",
      waves: [
        {
          index: 0,
          status: "running",
          issues: [{ issueNumber: "201", status: "running" }],
        },
        {
          index: 1,
          status: "unstarted",
          issues: [
            { issueNumber: "301", status: "unstarted" },
            { issueNumber: "302", status: "parked" },
          ],
        },
      ],
      parked: [],
    },
    { prune: true },
  );

  // Progressive enhancement: a plain server-side form per prunable issue, inside
  // <noscript>, still reaches POST /prune → the preview page → confirm with no JS.
  assert.match(
    html,
    /<noscript>[\s\S]*<form method="post" action="\/prune"[\s\S]*?name="taskId" value="301"[\s\S]*?name="project" value="demo"[\s\S]*<\/noscript>/,
  );
  assert.match(html, /<noscript>[\s\S]*name="taskId" value="302"[\s\S]*<\/noscript>/);
  // Never a fallback form for a running (in-flight) issue.
  assert.doesNotMatch(html, /name="taskId" value="201"/);
});
test("renderStatusPage omits the prune panel and no-JS fallback unless prune is opted in", () => {
  const html = renderStatusPage({
    project: "demo",
    waves: [
      {
        index: 0,
        status: "unstarted",
        issues: [{ issueNumber: "301", status: "unstarted" }],
      },
    ],
    parked: [],
  });

  assert.doesNotMatch(html, /id="prune-start"/);
  assert.doesNotMatch(html, /<noscript>/);
});
test("renderStatusPage leads with parked issues above the waves when any are parked", () => {
  const html = renderStatusPage({
    project: "demo",
    waves: [
      {
        index: 0,
        status: "running",
        issues: [{ issueNumber: "101", status: "running" }],
      },
    ],
    parked: [
      {
        issueNumber: "102",
        reason: "question",
        parkedAt: "now",
        branch: "agent/102",
        description: "Need a choice.",
        options: [],
      },
    ],
  });

  assert.match(html, /<section class="parked-issues"><h2>Parked · <span class="parked-count">1<\/span><\/h2>/);
  // Parked section comes before the wave grid.
  assert.ok(html.indexOf('class="parked-issues"') < html.indexOf('class="waves-grid"'), "parked should render above the waves");
  // The parked-dot color rule must stay background-only; the section styling must not
  // bleed onto <span class="dot parked"> and inflate the chip height.
  assert.match(html, /\.parked \{ background: var\(--color-yellow\); \}/);
  assert.doesNotMatch(html, /\.parked \{[^}]*margin/);
});
test("renderStatusPage opens the issue-detail sheet from a parked row too", () => {
  const html = renderStatusPage({
    project: "demo",
    waves: [],
    parked: [
      {
        issueNumber: "102",
        reason: "question",
        parkedAt: "now",
        branch: "agent/102",
        description: "Need a choice.",
        options: [],
      },
    ],
  });

  // The whole parked card is a clickable question card carrying the ids the sheet
  // fetches with; its href is the no-JS fallback, and the same wiring opens the sheet
  // from a member row or a parked card (the anchor's default click is prevented).
  assert.match(
    html,
    /<a class="parked-card" href="\/\?project=demo" data-issue="102" data-project="demo"><div class="parked-card-title"><span class="parked-issue">#102<\/span> Need a choice\.<\/div>/,
  );
  assert.match(html, /querySelectorAll\("\.wave-member\[data-issue\], \.parked-card\[data-issue\], \.hold-issue\[data-issue\]"\)/);
  assert.match(html, /event\.preventDefault\(\); openIssue\(/);
});
test("renderStatusPage omits the parked section entirely when nothing is parked", () => {
  const html = renderStatusPage({
    project: "demo",
    waves: [{ index: 0, status: "running", issues: [] }],
    parked: [],
  });

  assert.doesNotMatch(html, /Parked issues/);
  assert.doesNotMatch(html, /Nothing parked/);
  assert.doesNotMatch(html, /class="parked-issues"/);
});
test("renderStatusPage orders the top of the page: Parked → campaign-meta → waves (#81)", () => {
  const html = renderStatusPage({
    project: "demo",
    name: "gateway work",
    waves: [
      {
        index: 0,
        status: "running",
        issues: [{ issueNumber: "101", status: "running" }],
      },
    ],
    parked: [
      {
        issueNumber: "102",
        reason: "question",
        parkedAt: "now",
        branch: "agent/102",
        description: "Need a choice.",
        options: [],
      },
    ],
  });

  // Top→bottom order per the design (#81): the Parked section leads, then the
  // campaign-meta line, then the waves — the meta line no longer sits above Parked.
  assert.ok(
    html.indexOf('class="parked-issues"') < html.indexOf('class="campaign-meta"'),
    "Parked should render above the campaign-meta line",
  );
  assert.ok(html.indexOf('class="campaign-meta"') < html.indexOf('class="waves-grid"'), "campaign-meta should render above the waves");
});
test("a parked card spells its reason with reasonWord, so red-base reads as two words (#317)", () => {
  // The parked card's meta prints the park reason the same way every other surface does —
  // through the one `reasonWord` mapping — so `red-base` reads `red base`, never the raw enum.
  const html = renderStatusPage({
    project: "demo",
    waves: [],
    parked: [
      {
        issueNumber: "102",
        reason: "red-base",
        parkedAt: "now",
        branch: "agent/102",
        description: "Held on a red base.",
        options: [],
      },
    ],
  });
  assert.match(html, /<div class="parked-card-meta">waiting <span class="parked-waited"[^>]*>…<\/span> · red base<\/div>/);
  assert.doesNotMatch(html, /· red-base<\/div>/);
});
test("renderStatusPage collapses closed waves into expandable completed wave chips", () => {
  const html = renderStatusPage({
    project: "demo",
    waves: [
      {
        index: 0,
        status: "completed",
        closed: true,
        issues: [{ issueNumber: "101", status: "completed" }],
      },
      {
        index: 1,
        status: "running",
        issues: [{ issueNumber: "201", status: "running" }],
      },
    ],
    parked: [],
  });

  assert.match(html, /<div class="completed-waves"><div class="completed-wave-bar" data-project="demo">/);
  assert.doesNotMatch(html, /Completed:/);
  // The chip is a toggle button, not a native <details>/<summary>.
  assert.match(
    html,
    /<button type="button" class="completed-wave-chip" aria-expanded="false" aria-controls="closed-wave-0" data-wave="0"><span class="check" aria-hidden="true">✓<\/span> Wave 1 <span class="completed-wave-tally">1\/1<\/span><\/button>/,
  );
  assert.match(html, /\.completed-wave-chip \.check \{ color: var\(--color-green\);/);
  // The closed-wave toggle bar must not stretch: the first wrapped line was rendering
  // taller in Safari.
  assert.match(html, /\.completed-wave-bar \{ display: flex; flex-wrap: wrap; align-items: flex-start; align-content: flex-start;/);
  // The open wave still renders its own card in the grid.
  assert.match(
    html,
    /<section class="wave running"><div class="wave-head"><h2 class="wave-label">Wave 2<\/h2><div class="wave-meta"><span class="wave-tally">0\/1<\/span><span class="wave-status running">running<\/span><\/div><\/div>/,
  );
});
// The collapse-into-a-chip affordance keys on the wave having actually *closed* (its gates
// ran and `wave-done` logged), never on the `completed` status word — a wave whose last
// member merged reads `completed` while its wave-level gates still run, and must stay an
// expanded card until `wave-done` (#362). These four drive it end-to-end off the event log.
test("renderStatusPage keeps a wave whose last member merged but has no wave-done expanded, not a chip (#362)", () => {
  const dir = join(tmpdir(), `vetinari-merged-no-wavedone-${Date.now()}`);
  seedState(dir, [
    event("campaign-start", { ts: "2026-09-02T04:00:00.000Z", waves: [["854"]], slots: 1 }),
    event("wave-start", { ts: "2026-09-02T04:10:00.000Z", index: 0, tasks: ["854"] }),
    event("spawn", { ts: "2026-09-02T04:11:00.000Z", taskId: "854", running: 1, left: 0 }),
    event("green", { ts: "2026-09-02T04:15:00.000Z", taskId: "854", branch: "agent/854", commits: ["abc"] }),
    // Every member merged, so the fold reads `completed` — but the merged-base gate, the
    // integration step and the changelog collect have not run and no `wave-done` has landed.
    event("merged", { ts: "2026-09-02T04:16:55.000Z", taskId: "854" }),
  ]);
  const html = renderStatusPage(buildStatus(cfgFor(dir)));

  // No closed-wave bar and no chip — the wave has not closed.
  assert.doesNotMatch(html, /<div class="completed-wave-bar"/);
  assert.doesNotMatch(html, /class="completed-wave-chip"/);
  // It renders as a full, expanded card in the grid (no `hidden`, no `closed-wave-0` id),
  // and its status word and tally are exactly the `completed` fold (criterion 5).
  assert.match(
    html,
    /<section class="wave completed"><div class="wave-head"><h2 class="wave-label">Wave 1<\/h2><div class="wave-meta"><span class="wave-tally">1\/1<\/span><span class="wave-status completed">completed<\/span>/,
  );
  assert.doesNotMatch(html, /id="closed-wave-0"/);
});
test("renderStatusPage collapses that same wave to its chip once wave-done lands (#362)", () => {
  const dir = join(tmpdir(), `vetinari-merged-wavedone-${Date.now()}`);
  seedState(dir, [
    event("campaign-start", { ts: "2026-09-02T04:00:00.000Z", waves: [["854"]], slots: 1 }),
    event("wave-start", { ts: "2026-09-02T04:10:00.000Z", index: 0, tasks: ["854"] }),
    event("spawn", { ts: "2026-09-02T04:11:00.000Z", taskId: "854", running: 1, left: 0 }),
    event("green", { ts: "2026-09-02T04:15:00.000Z", taskId: "854", branch: "agent/854", commits: ["abc"] }),
    event("merged", { ts: "2026-09-02T04:16:55.000Z", taskId: "854" }),
    // The wave's gates ran and it actually closed.
    event("wave-done", { ts: "2026-09-02T04:20:03.000Z", index: 0, merged: ["854"] }),
  ]);
  const html = renderStatusPage(buildStatus(cfgFor(dir)));

  // Now it collapses: a chip in the closed-wave bar, and its card is the hidden `closed-wave-0`.
  assert.match(html, /<div class="completed-wave-bar" data-project="demo">/);
  assert.match(html, /class="completed-wave-chip"[^>]*aria-controls="closed-wave-0"/);
  assert.match(html, /<section class="wave completed" id="closed-wave-0" hidden>/);
});
test("renderStatusPage never collapses a wave holding a conflict-parked member, even after a wave-done (#362)", () => {
  const dir = join(tmpdir(), `vetinari-conflict-nocollapse-${Date.now()}`);
  seedState(dir, [
    event("campaign-start", { ts: "2026-09-02T04:00:00.000Z", waves: [["101", "102"]], slots: 2 }),
    event("wave-start", { ts: "2026-09-02T04:10:00.000Z", index: 0, tasks: ["101", "102"] }),
    event("spawn", { ts: "2026-09-02T04:11:00.000Z", taskId: "101", running: 2, left: 0 }),
    event("spawn", { ts: "2026-09-02T04:11:01.000Z", taskId: "102", running: 2, left: 0 }),
    event("green", { ts: "2026-09-02T04:15:00.000Z", taskId: "101", branch: "agent/101", commits: ["a"] }),
    event("green", { ts: "2026-09-02T04:15:30.000Z", taskId: "102", branch: "agent/102", commits: ["b"] }),
    event("merged", { ts: "2026-09-02T04:16:00.000Z", taskId: "101" }),
    // 102's green hit a merge conflict at integration — a conflict-park holds the wave.
    event("parked", { ts: "2026-09-02T04:16:30.000Z", taskId: "102", reason: "conflict" }),
    // A wave-done naming only the merged member must NOT close a wave still holding a quarantine.
    event("wave-done", { ts: "2026-09-02T04:20:00.000Z", index: 0, merged: ["101"] }),
  ]);
  const html = renderStatusPage(buildStatus(cfgFor(dir)));

  // The quarantine keeps the wave out of `closedWaves`, so it never collapses.
  assert.doesNotMatch(html, /<div class="completed-wave-bar"/);
  assert.doesNotMatch(html, /class="completed-wave-chip"/);
  assert.doesNotMatch(html, /id="closed-wave-0"/);
});
test("renderStatusPage keeps a red-base-parked wave expanded — members completed, no wave-done (#362)", () => {
  const dir = join(tmpdir(), `vetinari-redbase-nocollapse-${Date.now()}`);
  seedState(dir, [
    event("campaign-start", { ts: "2026-09-02T04:00:00.000Z", waves: [["854"]], slots: 1 }),
    event("wave-start", { ts: "2026-09-02T04:10:00.000Z", index: 0, tasks: ["854"] }),
    event("spawn", { ts: "2026-09-02T04:11:00.000Z", taskId: "854", running: 1, left: 0 }),
    event("green", { ts: "2026-09-02T04:15:00.000Z", taskId: "854", branch: "agent/854", commits: ["abc"] }),
    event("merged", { ts: "2026-09-02T04:16:55.000Z", taskId: "854" }),
    // The merged-base gate went red: the wave parks `red-base`, its member stays `completed`,
    // and no `wave-done` closes it — so the card must stay expanded (criterion 4).
    event("campaign-parked", { ts: "2026-09-02T04:19:49.000Z", index: 0, reason: "red-base" }),
  ]);
  const status = buildStatus(cfgFor(dir));
  // The member kept its own `completed` lifecycle; only the wave carries the red-base hold.
  assert.equal(status.waves[0].status, "parked");
  assert.equal(status.waves[0].issues[0].status, "completed");
  const html = renderStatusPage(status);
  assert.doesNotMatch(html, /<div class="completed-wave-bar"/);
  assert.doesNotMatch(html, /class="completed-wave-chip"/);
  assert.doesNotMatch(html, /id="closed-wave-0"/);
});
test("renderStatusPage labels a single-issue wave with that issue's resolved title, keeping the index", () => {
  const html = renderStatusPage({
    project: "demo",
    waves: [
      {
        index: 1,
        status: "running",
        issues: [{ issueNumber: "201", status: "running", name: "config resolution" }],
      },
    ],
    parked: [],
  });

  assert.match(
    html,
    /<section class="wave running"><div class="wave-head"><h2 class="wave-label">Wave 2 — config resolution<\/h2><div class="wave-meta"><span class="wave-tally">0\/1<\/span><span class="wave-status running">running<\/span>/,
  );
});
test("renderStatusPage labels a multi-issue wave with its lead issue's title + the extra count", () => {
  const html = renderStatusPage({
    project: "demo",
    waves: [
      {
        index: 1,
        status: "running",
        issues: [
          { issueNumber: "201", status: "running", name: "config resolution" },
          { issueNumber: "202", status: "unstarted", name: "retry policy" },
          { issueNumber: "203", status: "unstarted", name: "log rotation" },
          { issueNumber: "204", status: "unstarted", name: "cache eviction" },
        ],
      },
    ],
    parked: [],
  });

  // Lead title names the wave; the rest collapse to a "+N" (all four still carry
  // their own titles on their chips).
  assert.match(
    html,
    /<h2 class="wave-label">Wave 2 — config resolution \+3<\/h2><div class="wave-meta"><span class="wave-tally">0\/4<\/span><span class="wave-status running">running<\/span>/,
  );
});
test("renderStatusPage keeps a closed wave's chip compact and puts the issue titles on its card", () => {
  const html = renderStatusPage({
    project: "demo",
    waves: [
      {
        index: 0,
        status: "completed",
        closed: true,
        issues: [
          {
            issueNumber: "101",
            status: "completed",
            name: "config resolution",
          },
          { issueNumber: "102", status: "completed", name: "retry policy" },
        ],
      },
      {
        index: 1,
        status: "running",
        issues: [{ issueNumber: "201", status: "running" }],
      },
    ],
    parked: [],
  });

  // The compact chip carries only "Wave N" + the merged tally — no lead title.
  assert.match(
    html,
    /<button type="button" class="completed-wave-chip" aria-expanded="false" aria-controls="closed-wave-0" data-wave="0"><span class="check" aria-hidden="true">✓<\/span> Wave 1 <span class="completed-wave-tally">2\/2<\/span><\/button>/,
  );
  // The lead title + "+N" reads on the full card the chip reveals in the grid.
  assert.match(
    html,
    /<section class="wave completed" id="closed-wave-0" hidden><div class="wave-head"><h2 class="wave-label">Wave 1 — config resolution \+1<\/h2><div class="wave-meta"><span class="wave-tally">2\/2<\/span><span class="wave-status completed">completed<\/span>/,
  );
});
test("renderStatusPage escapes a wave name derived from an issue title", () => {
  const html = renderStatusPage({
    project: "demo",
    waves: [
      {
        index: 0,
        status: "running",
        issues: [
          {
            issueNumber: "101",
            status: "running",
            name: "fix <script> & things",
          },
        ],
      },
    ],
    parked: [],
  });

  assert.match(html, /<h2 class="wave-label">Wave 1 — fix &lt;script&gt; &amp; things<\/h2>/);
});
test("renderStatusPage keeps the bare wave index when no issue title is resolved yet", () => {
  const html = renderStatusPage({
    project: "demo",
    waves: [
      {
        index: 0,
        status: "running",
        issues: [{ issueNumber: "101", status: "running" }],
      },
    ],
    parked: [],
  });

  assert.match(
    html,
    /<h2 class="wave-label">Wave 1<\/h2><div class="wave-meta"><span class="wave-tally">0\/1<\/span><span class="wave-status running">running<\/span>/,
  );
});
test("renderStatusPage renders a campaign meta line of name · issues · waves, omitted with no campaign (#79)", () => {
  const html = renderStatusPage({
    project: "demo",
    name: "gateway work",
    waves: [
      {
        index: 0,
        status: "completed",
        closed: true,
        issues: [{ issueNumber: "101", status: "completed" }],
      },
      {
        index: 1,
        status: "running",
        issues: [
          { issueNumber: "201", status: "running" },
          { issueNumber: "202", status: "unstarted" },
        ],
      },
    ],
    parked: [],
  });
  // Three issues across two waves, under the named campaign.
  assert.match(html, /<p class="campaign-meta"><span class="campaign-name">gateway work<\/span> · 3 issues · 2 waves<\/p>/);

  // With no campaign at all (no waves), the meta line is omitted entirely.
  const empty = renderStatusPage({ project: "demo", waves: [], parked: [] });
  assert.doesNotMatch(empty, /class="campaign-meta"/);
});
test("renderStatusPage lays open waves out in a grid, accenting the running wave (#79)", () => {
  const html = renderStatusPage({
    project: "demo",
    waves: [
      {
        index: 0,
        status: "running",
        issues: [{ issueNumber: "201", status: "running" }],
      },
      {
        index: 1,
        status: "unstarted",
        issues: [{ issueNumber: "301", status: "unstarted" }],
      },
    ],
    parked: [],
  });
  // Open wave cards sit in a responsive grid.
  assert.match(html, /<div class="waves-grid"><section class="wave running">/);
  assert.match(html, /\.waves-grid \{ display: grid; grid-template-columns: repeat\(auto-fill, minmax\(20rem, 1fr\)\);/);
  // A running wave carries the status-coloured (blue) top accent; an unstarted one the dim default (§3).
  assert.match(html, /\.wave \{[^}]*border-top: 3px solid var\(--color-dim\);/);
  assert.match(html, /\.wave\.running \{ border-top-color: var\(--color-blue\); \}/);
  assert.match(html, /<section class="wave unstarted">/);
});
test("renderStatusPage's parked card carries no inline reply form — the reply is in the sheet (#79)", () => {
  const html = renderStatusPage({
    project: "demo",
    waves: [],
    parked: [
      {
        issueNumber: "102",
        reason: "question",
        parkedAt: "2025-06-15T09:00:00.000Z",
        branch: "agent/102",
        description: "Need a choice.",
        options: ["A", "B"],
      },
    ],
  });
  // The card is a single clickable anchor with a meta line — no <form>, no <textarea>,
  // no per-issue "Send response" button. The only /answer form on the page is the sheet's.
  const card = html.slice(html.indexOf('class="parked-card"'), html.indexOf("</a>", html.indexOf('class="parked-card"')));
  assert.doesNotMatch(card, /<form|<textarea|Send response/);
  assert.match(html, /waiting <span class="parked-waited" data-parked-at="2025-06-15T09:00:00.000Z">…<\/span> · question/);
  // Exactly one /answer form remains — the sheet's reply-form.
  assert.equal(html.match(/action="\/answer"/g)?.length, 1);
});
test("renderStatusPage marks an answered parked card as awaiting re-admit, not waiting (#497)", () => {
  const html = renderStatusPage({
    project: "demo",
    waves: [],
    parked: [
      {
        issueNumber: "102",
        reason: "question",
        parkedAt: "2025-06-15T09:00:00.000Z",
        answeredAt: "2025-06-15T09:30:00.000Z",
        branch: "agent/102",
        description: "Need a choice.",
        options: [],
      },
    ],
  });
  assert.match(html, /<div class="parked-card-meta">answered — awaiting re-admit · question<\/div>/);
  assert.doesNotMatch(html, /waiting <span class="parked-waited"/);
});
test("renderStatusPage renders the landing live-bar top-right, not the old refresh widget (#79)", () => {
  const html = renderStatusPage({
    project: "demo",
    waves: [{ index: 0, status: "completed", issues: [] }],
    parked: [],
  });

  // The live-bar replaces the fixed-interval Refresh widget: a dot-only live indicator and
  // an "last activity Ns ago" readout — the same shared control the landing renders (#81). The
  // indicator shows no visible "Live" text (its state is an accessible label). The
  // page-level pause is gone (#210), so the bar carries no pause button; the settings gear
  // now rides the end of the bar after the readout (#215), so the readout no longer closes it.
  assert.match(
    html,
    /<div class="live-bar"[^>]*><span class="live-indicator" data-live-state="live" aria-label="Live"><\/span><span class="updated" data-updated>[^<]*<\/span>/,
  );
  assert.doesNotMatch(html, /id="pause"/);
  // The old interval widget is gone entirely.
  assert.doesNotMatch(html, /id="refresh-seconds"/);
  assert.doesNotMatch(html, /id="refresh-enabled"/);
  assert.doesNotMatch(html, /class="refresh"/);
  assert.doesNotMatch(html, /sandcastle-status-refresh/);
  // The h1 drops the " status" wording; with no dropdown it is just the project name.
  assert.match(html, /<div class="page-top"><h1>demo<\/h1><div class="live-bar"/);
  assert.match(html, /\.page-top \{ display: flex;/);
});
test("renderStatusPage updates live off /api/events, soft-refreshing on a ping unless composing (#79, #131)", () => {
  const html = renderStatusPage({ project: "demo", waves: [], parked: [] });

  // One SSE stream drives updates as events land.
  assert.match(html, /new EventSource\("\/api\/events"\)/);
  // Soft-refresh, not a full reload (#131): a live tick re-fetches this page and swaps only
  // the #live-region, so the issue sheet, its open compose, and scroll survive — worst over
  // the tailnet, where a full reload blanked the page. The one deliberate reload on the page
  // is the settings gear's festive toggle (#193, #215 — server-rendered labels re-render only
  // on a reload); the live-event soft-refresh path itself never reloads.
  const softRefreshFn = html.match(/const softRefresh = async \(\) => \{[\s\S]*?\n {2}\};/);
  assert.ok(softRefreshFn, "the soft-refresh function is present");
  assert.doesNotMatch(softRefreshFn[0], /location\.reload\(\)/);
  assert.match(html, /id="live-region"/);
  assert.match(html, /fetch\(location\.href/);
  assert.match(html, /DOMParser/);
  assert.match(html, /getElementById\("live-region"\)/);
  assert.match(html, /softRefresh\(\)/);
  // The page-level pause is gone (#210): no pause button, no paused/buffered state — a live
  // event always soft-refreshes.
  assert.doesNotMatch(html, /pauseBtn/);
  assert.doesNotMatch(html, /let paused/);
  // The "last activity Ns ago" readout is `freezeIntent`'s `updatedText` (dashboard-visual-state.ts,
  // asserted directly there), single-sourced into this page and written onto the readout.
  assert.match(html, /function freezeIntent/);
  assert.match(html, /updatedEl\.textContent = freezeIntent\(\{ lastUpdate, now: Date\.now\(\) \}\)\.updatedText/);
});
test("renderStatusPage marks prunable chips with prune data and never puts a prune control on a chip", () => {
  const html = renderStatusPage(
    {
      project: "demo",
      waves: [
        {
          index: 0,
          status: "completed",
          issues: [{ issueNumber: "101", status: "completed" }],
        },
        {
          index: 1,
          status: "running",
          issues: [{ issueNumber: "201", status: "running" }],
        },
        {
          index: 2,
          status: "unstarted",
          issues: [
            { issueNumber: "301", status: "unstarted" },
            { issueNumber: "302", status: "parked" },
          ],
        },
      ],
      parked: [],
    },
    { prune: true },
  );

  // Each member row carries its issue and project; only a still-prunable one is flagged
  // prunable, so the tap-detail panel knows whether to offer a Prune button.
  assert.match(html, /class="wave-member [a-z]+"[^>]*data-issue="301"[^>]*data-project="demo"[^>]*data-prunable="1"/);
  assert.match(html, /class="wave-member [a-z]+"[^>]*data-issue="302"[^>]*data-project="demo"[^>]*data-prunable="1"/);
  // The completed (banked) and current-wave-in-flight (running) rows are not prunable.
  assert.doesNotMatch(html, /data-issue="101"[^>]*data-prunable/);
  assert.doesNotMatch(html, /data-issue="201"[^>]*data-prunable/);
  // Prune moved off the rows entirely: no inline ✂️ and no per-row prune form.
  assert.doesNotMatch(html, /✂️/);
  assert.doesNotMatch(html, /class="prune-form"/);
  assert.doesNotMatch(html, /class="chip-group"/);
  assert.doesNotMatch(html, /class="prune-btn"/);
});
test("renderStatusPage omits the prune control unless the page opts into it", () => {
  // The control is opt-in: both the standalone and the aggregated server pass
  // `prune: true`, but a bare render (e.g. the empty-registry page) shows none.
  const html = renderStatusPage({
    project: "demo",
    waves: [
      {
        index: 0,
        status: "unstarted",
        issues: [{ issueNumber: "301", status: "unstarted" }],
      },
    ],
    parked: [],
  });

  assert.doesNotMatch(html, /action="\/prune"/);
});
test("renderStatusPage renders closed waves as a compact toggle row of chip buttons", () => {
  const html = renderStatusPage({
    project: "beta",
    waves: [
      {
        index: 0,
        status: "completed",
        closed: true,
        issues: [
          { issueNumber: "101", status: "completed" },
          { issueNumber: "102", status: "completed" },
        ],
      },
      {
        index: 1,
        status: "running",
        issues: [{ issueNumber: "201", status: "running" }],
      },
    ],
    parked: [],
  });

  // The closed wave is a toggle button (no native <details>/<summary>), carrying the
  // compact "Wave N" label + its merged/total tally + a chevron affordance, wired to
  // its card via aria-controls and defaulting to collapsed (aria-expanded="false").
  assert.doesNotMatch(html, /<details class="completed-wave"/);
  assert.doesNotMatch(html, /<summary/);
  assert.match(
    html,
    /<button type="button" class="completed-wave-chip" aria-expanded="false" aria-controls="closed-wave-0" data-wave="0"><span class="check" aria-hidden="true">✓<\/span> Wave 1 <span class="completed-wave-tally">2\/2<\/span><\/button>/,
  );
});
test("renderStatusPage renders each expanded closed wave's full card in the grid before the open waves", () => {
  const html = renderStatusPage({
    project: "beta",
    waves: [
      {
        index: 0,
        status: "completed",
        closed: true,
        issues: [{ issueNumber: "101", status: "completed", name: "cart persists" }],
      },
      {
        index: 1,
        status: "running",
        issues: [{ issueNumber: "201", status: "running" }],
      },
    ],
    parked: [],
  });

  // The closed wave gets the SAME wave-card treatment as an open wave — a CLOSED pill,
  // its merged/total, and the merged member list — living in the waves-grid under a
  // stable id, hidden until its chip toggles it open.
  assert.match(
    html,
    /<section class="wave completed" id="closed-wave-0" hidden><div class="wave-head"><h2 class="wave-label">Wave 1 — cart persists<\/h2><div class="wave-meta"><span class="wave-tally">1\/1<\/span><span class="wave-status completed">completed<\/span><\/div><\/div>/,
  );
  // The closed card renders inside the same grid, positioned before the open running wave.
  const grid = html.match(
    /<div class="waves-grid">([\s\S]*?)<\/div>\s*(?:<section class="archived|<div id="issue-detail"|<noscript|<script)/,
  );
  assert.ok(grid, "expected a waves-grid");
  assert.ok(grid[1].indexOf('id="closed-wave-0"') < grid[1].indexOf("Wave 2"), "closed card should precede the open wave");
});
test("renderStatusPage gives the closed-wave chip a chevron and a green accent when expanded", () => {
  const html = renderStatusPage({
    project: "beta",
    waves: [
      {
        index: 0,
        status: "completed",
        closed: true,
        issues: [{ issueNumber: "101", status: "completed" }],
      },
    ],
    parked: [],
  });

  // The chevron is CSS keyed off aria-expanded (collapsed › → expanded ⌄), and an
  // expanded chip takes a green accent border.
  assert.match(html, /\.completed-wave-chip::after \{[^}]*content: "›"/);
  assert.match(html, /\.completed-wave-chip\[aria-expanded="true"\]::after \{[^}]*content: "⌄"/);
  assert.match(html, /\.completed-wave-chip\[aria-expanded="true"\] \{[^}]*border-color: var\(--color-green\)/);
});
test("renderStatusPage persists the expanded closed-wave set across a live reload", () => {
  const html = renderStatusPage({
    project: "beta",
    waves: [
      {
        index: 0,
        status: "completed",
        closed: true,
        issues: [{ issueNumber: "101", status: "completed" }],
      },
    ],
    parked: [],
  });

  // The toggle row carries its project so the client can key the persisted open-set
  // per repo, and the script reads/writes it through storage so a /api/events reload
  // does not silently collapse everything the user opened.
  assert.match(html, /<div class="completed-wave-bar" data-project="beta">/);
  assert.match(html, /sessionStorage/);
  assert.match(html, /completed-wave-chip/);
});
test("renderStatusPage degrades the closed-wave toggle without JS", () => {
  const html = renderStatusPage({
    project: "beta",
    waves: [
      {
        index: 0,
        status: "completed",
        closed: true,
        issues: [{ issueNumber: "101", status: "completed" }],
      },
    ],
    parked: [],
  });

  // Without JS the cards can never be toggled open, so a <noscript> reveals every
  // closed card in the grid and hides the inert toggle bar — the content stays reachable.
  assert.match(html, /<noscript><style>[^<]*\.completed-wave-bar \{ display: none;[^<]*\.wave\.completed\[hidden\] \{ display: block;/);
});
test("renderStatusPage renders an archived run's closed waves as full cards, not colliding toggle ids", () => {
  const html = renderStatusPage(
    {
      project: "beta",
      waves: [
        {
          index: 0,
          status: "completed",
          closed: true,
          issues: [{ issueNumber: "201", status: "completed" }],
        },
      ],
      parked: [],
    },
    {
      selected: "beta",
      archivedRuns: [
        {
          run: "2026-02-01T00-00-00-000Z",
          startedAt: "2026-02-01T00:00:00.000Z",
          state: "complete",
          issues: 1,
          // A finished run — every wave is closed.
          status: {
            project: "beta",
            waves: [
              {
                index: 0,
                status: "completed",
                issues: [{ issueNumber: "101", status: "completed", name: "old work" }],
              },
            ],
            parked: [],
          },
        },
      ],
    },
  );

  // The live run's closed wave still uses the toggle (chip + hidden card, id closed-wave-0).
  assert.match(html, /aria-controls="closed-wave-0"/);
  // The archived row's campaign pane renders its closed wave as a full, always-expanded
  // card — no second toggle bar and no duplicated id="closed-wave-0" that would hijack
  // the live card.
  const bodyStart = html.indexOf('class="archive-body"');
  const body = html.slice(bodyStart, html.indexOf("</li>", bodyStart));
  assert.doesNotMatch(body, /completed-wave-bar/);
  assert.doesNotMatch(body, /id="closed-wave-0"/);
  assert.match(
    body,
    /<section class="wave completed"><div class="wave-head"><h2 class="wave-label">Wave 1 — old work<\/h2><div class="wave-meta"><span class="wave-tally">1\/1<\/span><span class="wave-status completed">completed<\/span>/,
  );
  // Exactly one element carries the toggle id across the whole page (no duplicate ids).
  assert.equal(html.split('id="closed-wave-0"').length - 1, 1);
});

// --- Slow gates (#445): a project-page section, shown only when a gate is flagged ----------------

test("the project page shows a Slow gates section naming each flag's facts when a gate is flagged (#445)", () => {
  const page = renderStatusPage(archStatus("1"), {
    slowGates: {
      history: [{ cmd: "make test", earlierMedian: 60, earlierRuns: 40, currentMedian: 228, currentRuns: 3 }],
      budget: [{ cmd: "go test <pkg>", budgetSeconds: 300, over: 2, runs: 5 }],
    },
  });
  const section = page.slice(
    page.indexOf('<section class="slow-gates">'),
    page.indexOf("</section>", page.indexOf('<section class="slow-gates">')),
  );
  assert.match(section, /<h2>Slow gates<\/h2>/);
  assert.match(section, /<code>make test<\/code> — median 228s over 3 runs this campaign, up from 60s over 40 earlier runs/);
  assert.match(section, /<code>go test &lt;pkg&gt;<\/code> — 2 of 5 runs this campaign went over its 300s budget/);
  // Rendered at page load outside the live region (after the live tail), so an SSE flush never redraws it away.
  assert.ok(page.indexOf('<section class="slow-gates">') > page.indexOf('<section class="live-tail"'));
});

test("the project page shows no Slow gates section when no gate is flagged (#445)", () => {
  assert.doesNotMatch(renderStatusPage(archStatus("1")), /<section class="slow-gates">/);
  assert.doesNotMatch(renderStatusPage(archStatus("1"), { slowGates: { history: [], budget: [] } }), /<section class="slow-gates">/);
});

// A *pruned wave* — every member pruned — stays on the page for its ✂️ chips (ADR 0007) but is
// out of the plan: no control, count or fold reads it, and it renders greyed, last and collapsed.
const prunedWave = (index: number, issueNumber: string) => ({
  index,
  status: "unstarted" as const,
  closed: false,
  pruned: true,
  issues: [{ issueNumber, status: "unstarted" as const, membership: "pruned" as const }],
});
test("renderStatusPage's meta line counts only the surviving waves of a finished campaign a prune emptied wave 0 of", () => {
  const dir = join(tmpdir(), `vetinari-pruned-wave-meta-${Date.now()}`);
  seedState(dir, [
    event("campaign-start", { ts: "2026-09-03T04:00:00.000Z", waves: [["1"], ["2"]], slots: 1 }),
    event("prune", { ts: "2026-09-03T04:01:00.000Z", target: "1", removed: ["1"], dropped: [] }),
    event("wave-start", { ts: "2026-09-03T04:02:00.000Z", index: 0, tasks: ["2"] }),
    event("green", { ts: "2026-09-03T04:03:00.000Z", taskId: "2", branch: "agent/2", commits: [] }),
    event("merged", { ts: "2026-09-03T04:04:00.000Z", taskId: "2" }),
    event("wave-done", { ts: "2026-09-03T04:05:00.000Z", index: 0, merged: ["2"] }),
  ]);
  const html = renderStatusPage(buildStatus(cfgFor(dir)), { prune: true, graft: true, leaseLive: false });
  // N leaves the pruned issue out, as the landing card does.
  assert.match(html, /<p class="campaign-meta">1 issue · 1 wave<\/p>/);
  // The page's own Redrive gate folds the same live waves, so it reads the campaign settled.
  assert.match(html, /class="redrive-reason">the campaign is settled — nothing to redrive</);
  assert.doesNotMatch(html, /class="graft-inline"/);
});
test("renderStatusPage's meta line leaves a pruned chip in a live wave out of the issue count", () => {
  const html = renderStatusPage({
    project: "beta",
    waves: [
      {
        index: 0,
        status: "running",
        issues: [
          { issueNumber: "101", status: "running" },
          { issueNumber: "102", status: "unstarted", membership: "pruned" },
          { issueNumber: "103", status: "unstarted", membership: "grafted" },
        ],
      },
    ],
    parked: [],
  });
  assert.match(html, /<p class="campaign-meta">2 issues · 1 wave<\/p>/);
});
test("the Stop control names the running wave, not a pruned wave ahead of it", () => {
  const html = campaignControls(
    renderStatusPage(
      {
        project: "beta",
        waves: [prunedWave(0, "101"), { index: 1, status: "running", issues: [{ issueNumber: "201", status: "running" }] }],
        parked: [],
      },
      { prune: true, graft: true, leaseLive: true },
    ),
  );
  const text = html.slice(html.indexOf('class="stop-dialog-text"'), html.indexOf("data-stop-form"));
  assert.match(text, /with wave 2 in flight/);
  assert.doesNotMatch(text, /wave 1\b/);
});
test("the Redrive control re-enters the parked wave, not a pruned wave ahead of it", () => {
  const html = renderStatusPage(
    {
      project: "beta",
      waves: [
        prunedWave(0, "101"),
        { index: 1, status: "parked", reason: "red-base", issues: [{ issueNumber: "201", status: "completed" }] },
      ],
      parked: [],
    },
    { prune: true, graft: true, leaseLive: false, baseBranch: "main" },
  );
  assert.match(html, /re-enters wave 2 — #201 — on <code>main<\/code>/);
});
// A pruned wave 0 ahead of a running wave 1 — the live page's render of the pruned wave.
const prunedAheadOfRunning = (): CampaignStatus => ({
  project: "demo",
  waves: [prunedWave(0, "101"), { index: 1, status: "running", issues: [{ issueNumber: "201", status: "running" }] }],
  parked: [],
});
test("renderStatusPage stacks a pruned wave after the open waves as a collapsed chip in its own group, its card hidden", () => {
  const html = renderStatusPage(prunedAheadOfRunning());
  const running = html.indexOf('<section class="wave running">');
  const chip = html.indexOf('class="pruned-wave-chip"');
  assert.ok(running >= 0 && chip > running, "the running wave's card comes first, the pruned wave's chip after it");
  assert.match(
    html,
    /<div class="pruned-waves"><div class="pruned-wave-bar" data-project="demo"><button type="button" class="pruned-wave-chip" aria-expanded="false" aria-controls="pruned-wave-0" data-wave="0"><span class="scissors" aria-hidden="true">✂️<\/span> Wave 1<\/button><\/div><\/div>/,
  );
  // Collapsed by default: the card is rendered hidden, for the chip to toggle open.
  assert.match(html, /<section class="wave pruned" id="pruned-wave-0" hidden>/);
  // Not in the merged row above the grid — that row means "merged".
  assert.doesNotMatch(html, /class="completed-wave-bar"/);
});
test("a pruned wave's chip and card read greyed and neutral — no merged chip class, no ✓, no completed section, a `pruned` pill", () => {
  const html = renderStatusPage(prunedAheadOfRunning());
  const chip = html.slice(
    html.indexOf('<div class="pruned-wave-bar"'),
    html.indexOf("</div></div>", html.indexOf('<div class="pruned-wave-bar"')),
  );
  assert.doesNotMatch(chip, /completed-wave-chip/);
  assert.doesNotMatch(chip, /class="check"|✓/);
  const card = html.slice(
    html.indexOf('<section class="wave pruned"'),
    html.indexOf("</section>", html.indexOf('<section class="wave pruned"')),
  );
  assert.doesNotMatch(card, /class="wave[^"]*completed/);
  assert.match(card, /<span class="wave-status pruned">pruned<\/span>/);
  assert.doesNotMatch(card, /class="wave-status unstarted"/);
  // The muted, neutral style: the chip, the card's edge and its pill all read the dim neutral.
  assert.match(html, /\.wave\.pruned \{[^}]*border-top-color: var\(--color-dim\)/);
  assert.match(html, /\.wave-status\.pruned \{[^}]*color: var\(--color-dim\)/);
  assert.match(html, /\.pruned-wave-chip \{[^}]*color: var\(--color-text-light-2\)/);
  assert.match(html, /\.wave\.pruned\[hidden\] \{ display: none; \}/);
});
test("renderStatusPage wires the pruned-wave chips to toggle their cards, persisting the open set across a live reload", () => {
  const html = renderStatusPage(prunedAheadOfRunning());
  assert.match(html, /wireWaveToggles\("\.completed-wave-bar", "\.completed-wave-chip", "vetinari:closed-waves:"\)/);
  assert.match(html, /wireWaveToggles\("\.pruned-wave-bar", "\.pruned-wave-chip", "vetinari:pruned-waves:"\)/);
  assert.match(html, /sessionStorage\.setItem\(storeKey/);
});
test("renderStatusPage's no-JS fallback reveals a pruned wave's card and hides its chip group", () => {
  const html = renderStatusPage(prunedAheadOfRunning());
  assert.match(
    html,
    /<noscript><style>[^<]*\.pruned-wave-bar \{ display: none; \}[^<]*\.wave\.pruned\[hidden\] \{ display: block; \}[^<]*<\/style><\/noscript>/,
  );
});
test("a wave with one member pruned and one surviving stays in place, expanded, both rows rendered", () => {
  const html = renderStatusPage({
    project: "demo",
    waves: [
      {
        index: 0,
        status: "running",
        issues: [
          { issueNumber: "101", status: "unstarted", membership: "pruned" },
          { issueNumber: "102", status: "running" },
        ],
      },
      { index: 1, status: "unstarted", issues: [{ issueNumber: "201", status: "unstarted" }] },
    ],
    parked: [],
  });
  assert.doesNotMatch(html, /class="pruned-wave-chip"/);
  assert.ok(html.indexOf('<section class="wave running">') < html.indexOf('<section class="wave unstarted">'));
  assert.match(html, /class="wave-member unstarted pruned"[^>]*>[^]*?#101/);
  assert.match(html, /class="wave-member running"[^>]*>[^]*?#102/);
});
test("an archived run renders a pruned wave last and greyed, expanded", () => {
  const html = renderStatusPage(
    { project: "beta", waves: [], parked: [] },
    {
      archivedRuns: [
        {
          run: "2026-09-03T04-00-00-000Z",
          state: "complete",
          issues: 1,
          status: {
            project: "beta",
            waves: [
              prunedWave(0, "101"),
              { index: 1, status: "completed", closed: true, issues: [{ issueNumber: "201", status: "completed" }] },
            ],
            parked: [],
          },
        },
      ],
    },
  );
  const body = html.slice(html.indexOf('class="archive-body"'));
  const completed = body.indexOf('<section class="wave completed">');
  const pruned = body.indexOf('<section class="wave pruned">');
  assert.ok(completed >= 0 && pruned > completed, "the pruned wave renders after the surviving one, as an expanded card");
  assert.doesNotMatch(body, /class="pruned-wave-chip"/);
});

/** A campaign whose first, two-member wave closed with every phase boundary logged (#619) — 754 the
 * slower member (5m agent, 1m branch gates), its base gate 30s after the last green and 9s long,
 * the wave-done 5s later — and whose second wave is still in flight. */
const timedCampaignLog = [
  event("campaign-start", { ts: "2026-10-30T00:00:00.000Z", waves: [["753", "754"], ["755"]], slots: 2 }),
  event("wave-start", { ts: "2026-10-30T00:00:00.000Z", index: 0, tasks: ["753", "754"] }),
  event("spawn", { ts: "2026-10-30T00:01:00.000Z", taskId: "753" }),
  event("spawn", { ts: "2026-10-30T00:01:00.000Z", taskId: "754" }),
  event("green", { ts: "2026-10-30T00:04:00.000Z", taskId: "753", branch: "agent/753", commits: [] }),
  event("gate-result", { ts: "2026-10-30T00:06:59.000Z", taskId: "754", cmd: "npm test", exitCode: 0, seconds: 60, outFile: "o" }),
  event("green", { ts: "2026-10-30T00:07:00.000Z", taskId: "754", branch: "agent/754", commits: [] }),
  event("merged", { ts: "2026-10-30T00:07:10.000Z", taskId: "753" }),
  event("merged", { ts: "2026-10-30T00:07:20.000Z", taskId: "754" }),
  event("gate-result", { ts: "2026-10-30T00:07:29.000Z", cmd: "npm test", exitCode: 0, seconds: 9, outFile: "o" }),
  event("base-gate", { ts: "2026-10-30T00:07:30.000Z", index: 0, green: true }),
  event("wave-done", { ts: "2026-10-30T00:07:35.000Z", index: 0, merged: ["753", "754"] }),
  event("wave-start", { ts: "2026-10-30T00:08:00.000Z", index: 1, tasks: ["755"] }),
  event("spawn", { ts: "2026-10-30T00:08:01.000Z", taskId: "755" }),
];

/** The `<section class="wave …">` card holding the given member's chip. */
const waveCardHolding = (html: string, issueNumber: string): string => {
  const at = html.indexOf(`data-issue="${issueNumber}"`);
  const start = html.lastIndexOf('<section class="wave ', at);
  return html.slice(start, html.indexOf("</section>", at) + "</section>".length);
};

test("a closed wave's card shows its time split in the terminal's wording; an in-flight wave's shows none (#619)", () => {
  const dir = join(tmpdir(), `vetinari-render-time-split-${Date.now()}`);
  seedState(dir, timedCampaignLog);
  const html = renderStatusPage(buildStatus(cfgFor(dir)));
  assert.match(
    waveCardHolding(html, "753"),
    /<p class="wave-time-split">7m35s — agent 5m0s · branch gates 1m0s · integration \+ base gate 30s · post-merge 5s<\/p><\/section>$/,
  );
  assert.doesNotMatch(waveCardHolding(html, "755"), /wave-time-split/);
});

test("a closed wave's phase the log cannot split renders as a `—` carrying why; the total's separator `—` stays plain (#619)", () => {
  // No base gate logged — the wave merged nothing new — so integration and post-merge are unknown.
  const dir = join(tmpdir(), `vetinari-render-time-split-unknown-${Date.now()}`);
  seedState(
    dir,
    timedCampaignLog.filter((e) => e.event !== "base-gate"),
  );
  const unknown = '<span title="not derivable from the log: redriven wave, re-admitted member, or nothing new merged">—</span>';
  assert.match(
    waveCardHolding(renderStatusPage(buildStatus(cfgFor(dir))), "753"),
    new RegExp(
      `<p class="wave-time-split">7m35s — agent 5m0s · branch gates 1m0s · integration \\+ base gate ${unknown} · post-merge ${unknown}</p>`,
    ),
  );
});

test("the campaign-meta line ends with the campaign's base-gate total, and is unchanged with no base gate yet (#619)", () => {
  const dir = join(tmpdir(), `vetinari-render-base-gates-${Date.now()}`);
  seedState(dir, [
    ...timedCampaignLog,
    event("merged", { ts: "2026-10-30T00:10:00.000Z", taskId: "755" }),
    event("gate-result", { ts: "2026-10-30T00:12:00.000Z", cmd: "npm test", exitCode: 0, seconds: 111, outFile: "o" }),
    event("base-gate", { ts: "2026-10-30T00:12:01.000Z", index: 1, green: true }),
    event("wave-done", { ts: "2026-10-30T00:12:02.000Z", index: 1, merged: ["755"] }),
  ]);
  assert.match(renderStatusPage(buildStatus(cfgFor(dir))), /<p class="campaign-meta">3 issues · 2 waves · base gates: 2 runs, 2m0s<\/p>/);

  seedState(dir, timedCampaignLog.slice(0, 9));
  assert.match(renderStatusPage(buildStatus(cfgFor(dir))), /<p class="campaign-meta">3 issues · 2 waves<\/p>/);
});

test("an archived run's row ends with its base-gate total and its expanded waves show their time splits, from the archived log (#619)", () => {
  const dir = join(tmpdir(), `vetinari-render-archived-time-split-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  const archiveFile = join(dir, "orchestrator-2026-10-30T00-00-00-000Z.jsonl");
  writeJsonl(archiveFile, timedCampaignLog.slice(0, 12));
  const html = renderStatusPage(
    { project: "beta", waves: [], parked: [] },
    {
      selected: "beta",
      archivedRuns: [
        {
          run: "2026-10-30T00-00-00-000Z",
          startedAt: "2026-10-30T00:00:00.000Z",
          state: "stalled",
          issues: 3,
          status: buildStatus(archiveStatusConfig("beta", archiveFile), { archived: true }),
        },
      ],
    },
  );
  assert.match(html, /<span class="lv-verb">stalled · 3 issues · base gates: 1 run, 9s<\/span>/);
  assert.match(
    waveCardHolding(html, "753"),
    /<p class="wave-time-split">7m35s — agent 5m0s · branch gates 1m0s · integration \+ base gate 30s · post-merge 5s<\/p>/,
  );
});

// The stopped line (#710): the first element inside #live-region, read from `campaignHold`.
const stoppedLine = (html: string) => /<div id="live-region">(<div class="campaign-hold[^]*?<\/div>)/.exec(html)?.[1];

const seedRedBaseStop = (dir: string) =>
  seedState(dir, [
    event("campaign-start", { ts: "2026-11-02T08:00:00.000Z", waves: [["801"], ["802"]], slots: 1 }),
    event("wave-start", { ts: "2026-11-02T08:01:00.000Z", index: 0, tasks: ["801"] }),
    event("spawn", { ts: "2026-11-02T08:02:00.000Z", taskId: "801", running: 1, left: 0 }),
    event("green", { ts: "2026-11-02T08:03:00.000Z", taskId: "801", branch: "agent/801", commits: ["a1"] }),
    event("merged", { ts: "2026-11-02T08:04:00.000Z", taskId: "801" }),
    event("wave-done", { ts: "2026-11-02T08:05:00.000Z", index: 0 }),
    event("wave-start", { ts: "2026-11-02T08:06:00.000Z", index: 1, tasks: ["802"] }),
    event("spawn", { ts: "2026-11-02T08:07:00.000Z", taskId: "802", running: 1, left: 0 }),
    event("green", { ts: "2026-11-02T08:08:00.000Z", taskId: "802", branch: "agent/802", commits: ["b1"] }),
    event("merged", { ts: "2026-11-02T08:09:00.000Z", taskId: "802" }),
    event("campaign-parked", {
      ts: "2026-11-02T08:10:00.000Z",
      index: 1,
      reason: "red-base",
      detail: "gate npm test failed\nnot ok 3 - parses config\nnot ok 7 - renders page",
    }),
  ]);

test("the project page says a red-base campaign stopped, at which wave, why, the move, and the gate detail (#710)", () => {
  const dir = join(tmpdir(), `vetinari-hold-redbase-${Date.now()}`);
  seedRedBaseStop(dir);
  const line = stoppedLine(renderStatusPage(buildStatus(cfgFor(dir), { liveness: "dead" })));
  assert.ok(line, "the stopped line is the first element inside #live-region");
  assert.match(line, /red-base/);
  assert.match(line, /wave 2\b/);
  assert.match(line, /Fix forward on the base, then vetinari redrive\./);
  assert.doesNotMatch(line, /`/);
  assert.match(
    line,
    /<details[^>]*><summary>gate npm test failed<\/summary>[^]*not ok 3 - parses config\nnot ok 7 - renders page[^]*<\/details>/,
  );
});

test("a stopped campaign with a one-line stop detail shows it with nothing to expand (#710)", () => {
  const dir = join(tmpdir(), `vetinari-hold-stopped-${Date.now()}`);
  seedState(dir, [
    event("campaign-start", { ts: "2026-11-02T08:00:00.000Z", waves: [["811"], ["812"]], slots: 1 }),
    event("wave-start", { ts: "2026-11-02T08:01:00.000Z", index: 0, tasks: ["811"] }),
    event("spawn", { ts: "2026-11-02T08:02:00.000Z", taskId: "811", running: 1, left: 0 }),
    event("green", { ts: "2026-11-02T08:03:00.000Z", taskId: "811", branch: "agent/811", commits: ["a1"] }),
    event("merged", { ts: "2026-11-02T08:04:00.000Z", taskId: "811" }),
    event("wave-done", { ts: "2026-11-02T08:05:00.000Z", index: 0 }),
    event("campaign-parked", { ts: "2026-11-02T08:06:00.000Z", index: 1, reason: "stopped", detail: "stopped by vetinari stop" }),
  ]);
  const line = stoppedLine(renderStatusPage(buildStatus(cfgFor(dir), { liveness: "dead" })));
  assert.ok(line, "the stopped line renders");
  assert.match(line, /stopped at wave 2\b/);
  assert.match(line, /vetinari redrive to resume it\./);
  assert.match(line, /stopped by vetinari stop/);
  assert.doesNotMatch(line, /<details/);
});

test("a failed merge campaign names each failed issue, its cause, its error line and its move (#710)", () => {
  const dir = join(tmpdir(), `vetinari-hold-failed-${Date.now()}`);
  seedState(dir, [
    event("campaign-start", { ts: "2026-11-02T08:00:00.000Z", waves: [["821"]], slots: 1 }),
    event("wave-start", { ts: "2026-11-02T08:01:00.000Z", index: 0, tasks: ["821"] }),
    event("spawn", { ts: "2026-11-02T08:02:00.000Z", taskId: "821", running: 1, left: 0 }),
    event("green", { ts: "2026-11-02T08:03:00.000Z", taskId: "821", branch: "agent/821", commits: ["a1"] }),
    event("failed", { ts: "2026-11-02T08:04:00.000Z", taskId: "821", detail: "Updating 1a2b..3c4d\nerror: Your local changes…" }),
    event("campaign-failed", { ts: "2026-11-02T08:05:00.000Z", index: 0, detail: "821 failed" }),
  ]);
  const line = stoppedLine(renderStatusPage(buildStatus(cfgFor(dir), { liveness: "dead" })));
  assert.ok(line, "the stopped line renders");
  assert.match(line, /failed at wave 1\b/);
  assert.match(line, /<a class="hold-issue" href="\/\?project=demo" data-issue="821" data-project="demo">#821<\/a>/);
  assert.match(line, /\(merge\)/);
  assert.match(
    line,
    /<details[^>]*><summary>error: Your local changes…<\/summary>[^]*Updating 1a2b\.\.3c4d\nerror: Your local changes…[^]*<\/details>/,
  );
  assert.doesNotMatch(line, /#821 failed/);
  assert.match(line, /Fix the checkout, then vetinari redrive\./);
});

test("a conflict stop links each holding issue to its sheet, wired like a parked card (#710)", () => {
  const dir = join(tmpdir(), `vetinari-hold-conflict-${Date.now()}`);
  seedState(dir, [
    event("campaign-start", { ts: "2026-11-02T08:00:00.000Z", waves: [["831", "832"]], slots: 2 }),
    event("wave-start", { ts: "2026-11-02T08:01:00.000Z", index: 0, tasks: ["831", "832"] }),
    event("spawn", { ts: "2026-11-02T08:02:00.000Z", taskId: "831", running: 1, left: 1 }),
    event("spawn", { ts: "2026-11-02T08:02:01.000Z", taskId: "832", running: 2, left: 0 }),
    event("green", { ts: "2026-11-02T08:03:00.000Z", taskId: "831", branch: "agent/831", commits: ["a1"] }),
    event("green", { ts: "2026-11-02T08:03:01.000Z", taskId: "832", branch: "agent/832", commits: ["b1"] }),
    event("parked", { ts: "2026-11-02T08:04:00.000Z", taskId: "831", reason: "conflict", detail: "CONFLICT (content): a.ts" }),
    event("parked", { ts: "2026-11-02T08:04:01.000Z", taskId: "832", reason: "conflict", detail: "CONFLICT (content): b.ts" }),
    event("campaign-parked", { ts: "2026-11-02T08:05:00.000Z", index: 0, reason: "conflict" }),
  ]);
  const html = renderStatusPage(buildStatus(cfgFor(dir), { liveness: "dead" }));
  const line = stoppedLine(html);
  assert.ok(line, "the stopped line renders");
  assert.match(line, /conflict at wave 1\b/);
  for (const id of ["831", "832"])
    assert.match(line, new RegExp(`<a class="hold-issue" href="/\\?project=demo" data-issue="${id}" data-project="demo">#${id}</a>`));
  assert.match(html, /querySelectorAll\("\.wave-member\[data-issue\], \.parked-card\[data-issue\], \.hold-issue\[data-issue\]"\)/);
});

test("the stopped line numbers the held wave over every display wave, a pruned one included (#710)", () => {
  // `[[A], [B], [C]]`: the prune of A empties display wave 1, so the loop-facing waves are
  // `[[B], [C]]` and the park's `index: 1` is C — display wave 3.
  const dir = join(tmpdir(), `vetinari-hold-wavenum-${Date.now()}`);
  seedState(dir, [
    event("campaign-start", { ts: "2026-11-02T08:00:00.000Z", waves: [["841"], ["842"], ["843"]], slots: 1 }),
    event("prune", { ts: "2026-11-02T08:00:30.000Z", target: "841", removed: ["841"], dropped: [] }),
    event("wave-start", { ts: "2026-11-02T08:01:00.000Z", index: 0, tasks: ["842"] }),
    event("spawn", { ts: "2026-11-02T08:02:00.000Z", taskId: "842", running: 1, left: 0 }),
    event("green", { ts: "2026-11-02T08:03:00.000Z", taskId: "842", branch: "agent/842", commits: ["a1"] }),
    event("merged", { ts: "2026-11-02T08:04:00.000Z", taskId: "842" }),
    event("wave-done", { ts: "2026-11-02T08:05:00.000Z", index: 0 }),
    event("campaign-parked", { ts: "2026-11-02T08:06:00.000Z", index: 1, reason: "stopped" }),
  ]);
  const line = stoppedLine(renderStatusPage(buildStatus(cfgFor(dir), { liveness: "dead" })));
  assert.ok(line, "the stopped line renders");
  assert.match(line, /stopped at wave 3\b/);
});

test("a live lease shows no stopped line; an absent one shows it (#710)", () => {
  const dir = join(tmpdir(), `vetinari-hold-lease-${Date.now()}`);
  seedRedBaseStop(dir);
  assert.equal(stoppedLine(renderStatusPage(buildStatus(cfgFor(dir), { liveness: "dead" }), { leaseLive: true })), undefined);
  assert.doesNotMatch(renderStatusPage(buildStatus(cfgFor(dir), { liveness: "dead" }), { leaseLive: true }), /class="campaign-hold/);
  assert.ok(stoppedLine(renderStatusPage(buildStatus(cfgFor(dir), { liveness: "dead" }), {})));
});
