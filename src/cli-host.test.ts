// Tests for the host-command handlers (src/cli-host.ts): `dispatchHost` runs each host
// command through injected `HostDeps`, so these run with fakes and no process.
import test from "node:test";
import assert from "node:assert/strict";
import { dispatchHost, isHostCommand, type HostCommand, type HostDeps } from "./cli-host.ts";
import { parseArgs } from "./cli-dispatch.ts";
import { renderUsage } from "./help.ts";
import type { OrchestratorEvent } from "./event-log.ts";
import { Refusal } from "./refusal.ts";

type Collected = ReturnType<HostDeps["applyCollect"]>;

function makeHostDeps(overrides: Partial<HostDeps> = {}) {
  const logged: string[] = [];
  const errored: string[] = [];
  const exitCodes: number[] = [];
  const collectCalls: Parameters<HostDeps["applyCollect"]>[0][] = [];
  const deps: HostDeps = {
    log: (m) => logged.push(m),
    error: (m) => errored.push(m),
    setExitCode: (c) => exitCodes.push(c),
    cwd: () => "/repo",
    now: () => new Date("2026-11-02T12:00:00Z"),
    gatewayConfigDir: "/gateway",
    applyCollect: (opts) => {
      collectCalls.push(opts);
      return { collected: [], nearMisses: [] };
    },
    removePointer: () => false,
    readHostLog: () => [],
    readHostLogLines: () => [],
    watchHostLog: () => Promise.resolve(),
    ...overrides,
  };
  return { deps, logged, errored, exitCodes, collectCalls };
}

const collectWith = (result: Collected) => {
  const h = makeHostDeps();
  h.deps.applyCollect = (opts) => {
    h.collectCalls.push(opts);
    return result;
  };
  return h;
};

const collect = (title?: string): HostCommand => ({ kind: "changelog", collect: true, title });

test("changelog collect folds cwd's fragments under today's date and the default title, and names what it collected", async () => {
  const { deps, logged, errored, exitCodes, collectCalls } = collectWith({ collected: ["696.md", "699.md"], nearMisses: [] });
  await dispatchHost(collect(), deps);
  assert.deepEqual(collectCalls, [
    {
      fragmentsDir: "/repo/changelog.d",
      changelogPath: "/repo/CHANGELOG.md",
      today: "November 2, 2026",
      title: "Collected changes",
    },
  ]);
  assert.deepEqual(logged, ["collected 2 fragment(s) into CHANGELOG.md: 696.md, 699.md"]);
  assert.deepEqual(errored, []);
  assert.deepEqual(exitCodes, []);
});

test("changelog collect passes --title through, and a trailing --title falls back to the default", async () => {
  const titled = collectWith({ collected: [], nearMisses: [] });
  await dispatchHost(collect("Wave 3"), titled.deps);
  assert.equal(titled.collectCalls[0].title, "Wave 3");
  const trailing = collectWith({ collected: [], nearMisses: [] });
  await dispatchHost(collect(""), trailing.deps);
  assert.equal(trailing.collectCalls[0].title, "Collected changes");
});

test("changelog collect with no fragments says there is nothing to collect", async () => {
  const { deps, logged, exitCodes } = collectWith({ collected: [], nearMisses: [] });
  await dispatchHost(collect(), deps);
  assert.deepEqual(logged, ["nothing to collect — changelog.d/ has no fragments."]);
  assert.deepEqual(exitCodes, []);
});

test("changelog collect with no CHANGELOG.md leaves the fragments in place and says so", async () => {
  const { deps, logged, exitCodes } = collectWith({ collected: [], skipped: "no-changelog", nearMisses: [] });
  await dispatchHost(collect(), deps);
  assert.deepEqual(logged, ["no CHANGELOG.md here — leaving changelog.d/ fragments in place."]);
  assert.deepEqual(exitCodes, []);
});

test("changelog collect names a near-miss fragment it left in place, after the outcome line", async () => {
  const { deps, logged, exitCodes } = collectWith({
    collected: ["696.md"],
    nearMisses: [{ name: "notes.md", reason: "bullets but no section: header" }],
  });
  await dispatchHost(collect(), deps);
  assert.deepEqual(logged, [
    "collected 1 fragment(s) into CHANGELOG.md: 696.md",
    "changelog.d: left in place, not folded — notes.md (bullets but no section: header)",
  ]);
  assert.deepEqual(exitCodes, []);
});

test("changelog without `collect` names the subcommand on stderr and exits 4, collecting nothing", async () => {
  const { deps, logged, errored, exitCodes, collectCalls } = makeHostDeps();
  await dispatchHost({ kind: "changelog", collect: false, title: undefined }, deps);
  assert.deepEqual(errored, ['changelog needs a subcommand: `vetinari changelog collect [--title "…"]`']);
  assert.deepEqual(logged, []);
  assert.deepEqual(exitCodes, [4]);
  assert.deepEqual(collectCalls, []);
});

test("registry remove deletes the named pointer from the gateway config dir and says the dashboard will stop listing it", async () => {
  const removed: [string, string][] = [];
  const { deps, logged, exitCodes } = makeHostDeps({
    removePointer: (dir, name) => {
      removed.push([dir, name]);
      return true;
    },
  });
  await dispatchHost({ kind: "registry", remove: true, name: "vetinari" }, deps);
  assert.deepEqual(removed, [["/gateway", "vetinari"]]);
  assert.deepEqual(logged, ['removed registry pointer for "vetinari" — the dashboard will stop listing it.']);
  assert.deepEqual(exitCodes, []);
});

test("registry remove of an unknown name says there is nothing to remove", async () => {
  const { deps, logged, exitCodes } = makeHostDeps({ removePointer: () => false });
  await dispatchHost({ kind: "registry", remove: true, name: "ghost" }, deps);
  assert.deepEqual(logged, ['no registry pointer named "ghost" — nothing to remove.']);
  assert.deepEqual(exitCodes, []);
});

test("registry without `remove <name>` names the subcommand on stderr and exits 4, removing nothing", async () => {
  for (const cmd of [
    { kind: "registry", remove: true, name: undefined },
    { kind: "registry", remove: false, name: "vetinari" },
  ] as const) {
    let removals = 0;
    const { deps, logged, errored, exitCodes } = makeHostDeps({
      removePointer: () => {
        removals++;
        return true;
      },
    });
    await dispatchHost(cmd, deps);
    assert.deepEqual(errored, ["registry needs a subcommand: `vetinari registry remove <name>`"]);
    assert.deepEqual(logged, []);
    assert.deepEqual(exitCodes, [4]);
    assert.equal(removals, 0);
  }
});

const hostLog = (opts: { limit?: string; follow?: boolean; json?: boolean } = {}): HostCommand => ({
  kind: "host",
  log: true,
  limit: opts.limit,
  follow: opts.follow ?? false,
  json: opts.json ?? false,
});

const START = { ts: "2026-11-02T10:00:00.000Z", event: "gateway-start", port: 8765 };
const STOP = { ts: "2026-11-02T11:00:00.000Z", event: "gateway-stop" };
const line = (row: object) => JSON.stringify(row);

test("host log prints the last 50 host events newest-first, one human line each", async () => {
  const limits: (number | undefined)[] = [];
  const { deps, logged, exitCodes } = makeHostDeps({
    readHostLog: (limit) => {
      limits.push(limit);
      return [STOP, START] as unknown as OrchestratorEvent[];
    },
  });
  await dispatchHost(hostLog(), deps);
  assert.deepEqual(limits, [50]);
  assert.deepEqual(logged, ["2026-11-02T11:00:00.000Z gateway-stop", '2026-11-02T10:00:00.000Z gateway-start {"port":8765}']);
  assert.deepEqual(exitCodes, []);
});

test("host log -n reads that many events", async () => {
  const limits: (number | undefined)[] = [];
  const { deps, exitCodes } = makeHostDeps({
    readHostLog: (limit) => {
      limits.push(limit);
      return [START] as unknown as OrchestratorEvent[];
    },
  });
  await dispatchHost(hostLog({ limit: "5" }), deps);
  assert.deepEqual(limits, [5]);
  assert.deepEqual(exitCodes, []);
});

test("host log on a missing or empty host log says there is none yet", async () => {
  const { deps, logged, exitCodes } = makeHostDeps({ readHostLog: () => [] });
  await dispatchHost(hostLog(), deps);
  assert.deepEqual(logged, ["no host log yet"]);
  assert.deepEqual(exitCodes, []);
});

test("host log --json passes the raw lines through untouched, in on-disk order", async () => {
  const limits: (number | undefined)[] = [];
  const raw = [line(START), "not json", line(STOP)];
  const { deps, logged, exitCodes } = makeHostDeps({
    readHostLogLines: (limit) => {
      limits.push(limit);
      return raw;
    },
  });
  await dispatchHost(hostLog({ json: true }), deps);
  assert.deepEqual(limits, [50]);
  assert.deepEqual(logged, raw);
  assert.deepEqual(exitCodes, []);
});

test("host log -n with a count that is not a non-negative integer rejects with the Refusal", async () => {
  for (const limit of ["x", "-1", "1.5", ""]) {
    const { deps, logged } = makeHostDeps();
    await assert.rejects(dispatchHost(hostLog({ limit }), deps), (err: unknown) => {
      assert.ok(err instanceof Refusal);
      assert.equal(err.message, "host log -n needs a non-negative integer count");
      return true;
    });
    assert.deepEqual(logged, []);
  }
});

test("host log --tail prints the recent window oldest-first, then each line appended while it watches", async () => {
  let onDisk = [line(START), "not json", line(STOP)];
  const { deps, logged, exitCodes } = makeHostDeps({
    readHostLogLines: () => onDisk,
    watchHostLog: (onChange) => {
      assert.deepEqual(logged, ["2026-11-02T11:00:00.000Z gateway-stop"], "the backlog prints before the watch arms");
      onDisk = [...onDisk, line({ ts: "2026-11-02T12:00:00.000Z", event: "registry-enrol", project: "vetinari" })];
      onChange();
      onChange(); // a change event with nothing new appended prints nothing
      return Promise.resolve();
    },
  });
  await dispatchHost(hostLog({ follow: true, limit: "1" }), deps);
  assert.deepEqual(logged, ["2026-11-02T11:00:00.000Z gateway-stop", '2026-11-02T12:00:00.000Z registry-enrol {"project":"vetinari"}']);
  assert.deepEqual(exitCodes, []);
});

test("host log --tail rebaselines on a shorter (rotated) host log rather than re-printing it", async () => {
  let onDisk = [line(START), line(STOP)];
  const { deps, logged } = makeHostDeps({
    readHostLogLines: () => onDisk,
    watchHostLog: (onChange) => {
      onDisk = [line(STOP)];
      onChange(); // rotated: one line, fewer than seen — rebaseline, and it is new
      return Promise.resolve();
    },
  });
  await dispatchHost(hostLog({ follow: true }), deps);
  assert.deepEqual(logged, [
    '2026-11-02T10:00:00.000Z gateway-start {"port":8765}',
    "2026-11-02T11:00:00.000Z gateway-stop",
    "2026-11-02T11:00:00.000Z gateway-stop",
  ]);
});

test("host without `log` names the subcommand on stderr and exits 4, reading nothing", async () => {
  let reads = 0;
  const { deps, logged, errored, exitCodes } = makeHostDeps({
    readHostLog: () => {
      reads++;
      return [];
    },
  });
  await dispatchHost({ kind: "host", log: false, limit: undefined, follow: false, json: false }, deps);
  assert.deepEqual(errored, ["host needs a subcommand: `vetinari host log [-n <count>] [--tail] [--json]`"]);
  assert.deepEqual(logged, []);
  assert.deepEqual(exitCodes, [4]);
  assert.equal(reads, 0);
});

test("help prints the usage on stdout and sets no exit code (help is not a refusal)", async () => {
  const { deps, logged, errored, exitCodes } = makeHostDeps();
  await dispatchHost({ kind: "help" }, deps);
  assert.deepEqual(logged, [renderUsage()]);
  assert.deepEqual(errored, []);
  assert.deepEqual(exitCodes, [], "help sets no exit code (defaults to 0)");
});

test("a bare `vetinari` (no mode) prints the usage on stderr and exits 4", async () => {
  const { deps, logged, errored, exitCodes } = makeHostDeps();
  await dispatchHost({ kind: "usage", missing: true }, deps);
  assert.deepEqual(errored, [renderUsage()]);
  assert.deepEqual(logged, []);
  assert.deepEqual(exitCodes, [4]);
});

test("help, a missing mode and the moved host commands run before the config load; an unknown mode does not", () => {
  for (const argv of [["--help"], ["-h"], ["help"], [], ["changelog", "collect"], ["registry", "remove", "x"], ["host", "log"]]) {
    assert.equal(isHostCommand(parseArgs(argv)), true, argv.join(" "));
  }
  // An unknown mode keeps today's path: the config load, then `dispatch`'s usage refusal.
  for (const argv of [["wat"], ["build"], ["campaign", "1"]]) {
    assert.equal(isHostCommand(parseArgs(argv)), false, argv.join(" "));
  }
});
