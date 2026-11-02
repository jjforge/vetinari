import test from "node:test";
import assert from "node:assert/strict";
import { createCampaignStop } from "./campaign-stop.ts";
import { memoryLogger } from "./log.ts";
import { makeReporter } from "./report.ts";

/** A stop wired to fakes: a memory log, a captured reporter, a recorded `signalRuns`, and a wave index
 * the test advances. */
const harness = () => {
  const log = memoryLogger();
  const lines: string[] = [];
  const signalled: NodeJS.Signals[] = [];
  let index = 0;
  const stop = createCampaignStop({
    index: () => index,
    log,
    reporter: makeReporter({ json: false, out: (l) => lines.push(l) }),
    signalRuns: (signal) => signalled.push(signal),
  });
  return { stop, log, lines, signalled, setIndex: (i: number) => (index = i) };
};

test("SIGTERM outside a drain is a graceful stop: requested, not stopping now, nothing signalled", () => {
  const h = harness();
  h.stop.request("SIGTERM");
  assert.equal(h.stop.stopRequested(), true);
  assert.equal(h.stop.stoppingNow(), false);
  assert.equal(h.stop.stopSignal(), "SIGTERM");
  assert.deepEqual(h.signalled, []);
  assert.deepEqual(h.lines, ["stopping after wave 1 — `vetinari stop --now` to stop immediately"]);
});

test("no request yet: neither stop requested nor stopping now, and no signal", () => {
  const h = harness();
  assert.equal(h.stop.stopRequested(), false);
  assert.equal(h.stop.stoppingNow(), false);
  assert.equal(h.stop.stopSignal(), undefined);
});

for (const signal of ["SIGTERM", "SIGHUP"] as const) {
  test(`${signal} during a drain stops now and signals the runs once`, async () => {
    const h = harness();
    await h.stop.drain(async () => {
      h.stop.request(signal);
      h.stop.request(signal);
      h.stop.request("SIGINT");
    });
    assert.equal(h.stop.stopRequested(), true);
    assert.equal(h.stop.stoppingNow(), true);
    assert.equal(h.stop.stopSignal(), signal);
    assert.deepEqual(h.signalled, ["SIGTERM"]);
  });
}

test("a first SIGINT during a drain is graceful; a second one stops now", async () => {
  const h = harness();
  await h.stop.drain(async () => {
    h.stop.request("SIGINT");
    assert.equal(h.stop.stoppingNow(), false);
    assert.deepEqual(h.signalled, []);
    h.stop.request("SIGINT");
  });
  assert.equal(h.stop.stoppingNow(), true);
  assert.deepEqual(h.signalled, ["SIGTERM"]);
});

test("graceful outside a drain, then SIGINT during a drain, stops now", async () => {
  const h = harness();
  h.stop.request("SIGINT");
  assert.equal(h.stop.stopRequested(), true);
  assert.equal(h.stop.stoppingNow(), false);
  await h.stop.drain(async () => h.stop.request("SIGINT"));
  assert.equal(h.stop.stoppingNow(), true);
  assert.equal(h.stop.stopSignal(), "SIGINT");
  assert.deepEqual(h.signalled, ["SIGTERM"]);
});

test("a later request outside a drain is ignored: the stop stays graceful with its first signal", () => {
  const h = harness();
  h.stop.request("SIGINT");
  h.stop.request("SIGTERM");
  assert.equal(h.stop.stoppingNow(), false);
  assert.equal(h.stop.stopSignal(), "SIGINT");
  assert.deepEqual(h.signalled, []);
});

test("a throw inside a drain still ends it: a later SIGTERM is graceful and signals nothing", async () => {
  const h = harness();
  await assert.rejects(
    h.stop.drain(async () => {
      throw new Error("boom");
    }),
    /boom/,
  );
  h.stop.request("SIGTERM");
  assert.equal(h.stop.stoppingNow(), false);
  assert.deepEqual(h.signalled, []);
});

test("drain returns what its body resolves to", async () => {
  const h = harness();
  assert.deepEqual(await h.stop.drain(async () => ({ "101": "green" })), { "101": "green" });
});

test("the first request logs stop-requested once, with the wave index current when it arrives", async () => {
  const h = harness();
  h.setIndex(2);
  await h.stop.drain(async () => {
    h.stop.request("SIGINT");
    h.setIndex(3);
    h.stop.request("SIGINT");
  });
  const requested = h.log.events.filter((e) => e.event === "stop-requested");
  assert.equal(requested.length, 1);
  assert.equal((requested[0] as { index?: number }).index, 2);
  assert.deepEqual(h.lines, [
    "stopping after wave 3 — `vetinari stop --now` to stop immediately",
    "stopping now — signalling the runs in wave 4; their work is kept",
  ]);
});
