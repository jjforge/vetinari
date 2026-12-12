// Tests for the host-command handlers (src/cli-host.ts): `dispatchHost` runs each host
// command through injected `HostDeps`, so these run with fakes and no process.
import test from "node:test";
import assert from "node:assert/strict";
import { dispatchHost, isHostCommand, type HostCommand, type HostDeps } from "./cli-host.ts";
import { parseArgs } from "./cli-dispatch.ts";
import { renderUsage } from "./help.ts";
import type { OrchestratorEvent } from "./event-log.ts";
import { Refusal } from "./refusal.ts";
import { computeTidy, type TidySnapshot, type TidyTarget } from "./merge.ts";
import type { ResolvedConfig } from "./config.ts";
import type { Settings } from "./statusline-install.ts";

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
    listProjects: () => [],
    computeRegistryDedup: () => [],
    resolveConfigPath: () => undefined,
    loadConfig: () => Promise.reject(new Error("no config in this fake")),
    scanTidy: () => ({ branches: [], fragments: [], parked: [], conflictParked: [], campaignParked: [] }),
    computeTidy,
    applyTidy: () => [],
    env: {},
    platform: "linux",
    gateway: () => Promise.reject(new Error("no gateway daemon in this fake")),
    runGatewayService: () => Promise.reject(new Error("no systemctl in this fake")),
    defaultGatewayServiceIO: () => ({}) as ReturnType<HostDeps["defaultGatewayServiceIO"]>,
    hostServiceManager: (platform) =>
      ({ tool: platform === "darwin" ? "launchctl" : "systemctl" }) as ReturnType<HostDeps["hostServiceManager"]>,
    launchAgentPath: () => "/agents/vetinari-gateway.plist",
    resolvedGatewayLaunchAgent: () => "<plist>fake</plist>",
    systemdUnitPath: () => "/units/vetinari-gateway.service",
    resolvedGatewayUnit: () => "[Unit]\nDescription=fake",
    writeGatewayUnit: () => assert.fail("no unit write in this fake"),
    serveAllStatus: () => Promise.reject(new Error("no status server in this fake")),
    listDockerBridgeSubnets: () => Promise.resolve([]),
    waitForever: () => Promise.resolve(),
    scanLayout: () => ({}),
    applyLayoutMigration: () => assert.fail("no layout migration in this fake"),
    homedir: () => "/home/fake",
    resolvedWrapper: () => "#!/bin/sh\nfake",
    readExistingWrapper: () => undefined,
    applyPathInstall: () => assert.fail("no PATH install in this fake"),
    isTTY: false,
    ask: () => Promise.reject(new Error("no terminal in this fake")),
    scanInit: () => assert.fail("no init scan in this fake"),
    applyInit: () => assert.fail("no init apply in this fake"),
    repoForProject: () => undefined,
    offerGithubLabels: () => Promise.resolve(),
    gh: () => Promise.reject(new Error("no gh in this fake")),
    runTgConnect: () => Promise.reject(new Error("no bot connection in this fake")),
    tgSend: () => Promise.reject(new Error("no Telegram in this fake")),
    runStatusLine: () => Promise.reject(new Error("no status line render in this fake")),
    readSettings: () => assert.fail("no settings read in this fake"),
    writeSettings: () => assert.fail("no settings write in this fake"),
    readInheritedStatusLine: () => undefined,
    localStatusLineShadows: () => false,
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

test("host log --tail -n 0 prints no backlog, then each line appended while it watches", async () => {
  let onDisk = [line(START), line(STOP)];
  const { deps, logged, exitCodes } = makeHostDeps({
    readHostLogLines: () => onDisk,
    watchHostLog: (onChange) => {
      assert.deepEqual(logged, [], "a zero window prints no backlog");
      onDisk = [...onDisk, line({ ts: "2026-11-02T12:00:00.000Z", event: "registry-enrol", project: "vetinari" })];
      onChange();
      return Promise.resolve();
    },
  });
  await dispatchHost(hostLog({ follow: true, limit: "0" }), deps);
  assert.deepEqual(logged, ['2026-11-02T12:00:00.000Z registry-enrol {"project":"vetinari"}']);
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
  for (const argv of [
    ["--help"],
    ["-h"],
    ["help"],
    [],
    ["changelog", "collect"],
    ["registry", "remove", "x"],
    ["host", "log"],
    ["tidy", "--all"],
    ["gateway"],
    ["gateway", "install"],
    ["gateway", "status"],
    ["status"],
    ["init"],
    ["migrate", "--dry-run"],
    ["install", "--dir"],
    ["statusline"],
    ["statusline", "install"],
    ["statusline", "uninstall", "--dry-run"],
  ]) {
    assert.equal(isHostCommand(parseArgs(argv)), true, argv.join(" "));
  }
  // An unknown mode keeps today's path: the config load, then `dispatch`'s usage refusal.
  for (const argv of [["wat"], ["build"], ["campaign", "1"]]) {
    assert.equal(isHostCommand(parseArgs(argv)), false, argv.join(" "));
  }
});

// tidy: a project whose config lives at `<root>/vetinari.config.ts`, named for its root's
// last segment, with a relative stateDir/parkedDir/logFile the target resolves under it.
const tidyConfigAt = (root: string) => ({ path: `${root}/vetinari.config.ts` });
const tidyConfig = (path: string) =>
  ({
    project: path.split("/").at(-2),
    baseBranch: "main",
    branchPrefix: "agent/",
    parkedDir: ".vetinari.local/parked",
    stateDir: ".vetinari.local",
    logFile: ".vetinari.local/events.jsonl",
  }) as ResolvedConfig;
// One merged branch (agent/7) carrying its fragment: fold #7 and delete agent/7.
const mergedSevenSnapshot: TidySnapshot = {
  branches: [{ id: "7", reachable: true }],
  fragments: ["7"],
  parked: [],
  conflictParked: [],
  campaignParked: [],
};
const mergedSevenReport = "tidy repo:\n  fold changelog fragments: #7\n  delete merged branches (+ prune worktrees): agent/7";
const DRY_RUN_NOTE = "\n(dry run — nothing changed; pass --apply to act)";

test("tidy on the current project prints its plan and the dry-run note, scanning cwd's paths and applying nothing", async () => {
  const scanned: TidyTarget[] = [];
  const applied: TidyTarget[] = [];
  const { deps, logged, errored, exitCodes } = makeHostDeps({
    resolveConfigPath: (dir) => (dir === "/repo" ? tidyConfigAt(dir) : undefined),
    loadConfig: (path) => Promise.resolve(tidyConfig(path!)),
    scanTidy: (t) => (scanned.push(t), mergedSevenSnapshot),
    applyTidy: (t) => (applied.push(t), []),
  });
  await dispatchHost({ kind: "tidy", apply: false, all: false }, deps);
  assert.deepEqual(scanned, [
    {
      project: "repo",
      root: "/repo",
      baseBranch: "main",
      branchPrefix: "agent/",
      parkedDir: "/repo/.vetinari.local/parked",
      stateDir: "/repo/.vetinari.local",
      logFile: "/repo/.vetinari.local/events.jsonl",
      fragmentsDir: "/repo/changelog.d",
      changelogPath: "/repo/CHANGELOG.md",
    },
  ]);
  assert.deepEqual(applied, []);
  assert.deepEqual(logged, [mergedSevenReport, DRY_RUN_NOTE]);
  assert.deepEqual(errored, []);
  assert.deepEqual(exitCodes, []);
});

test("tidy --apply applies a non-empty plan, says to review the fold, names a near-miss, and drops the dry-run note", async () => {
  const applied: { target: TidyTarget; fold: string[] }[] = [];
  const { deps, logged, errored, exitCodes } = makeHostDeps({
    resolveConfigPath: (dir) => tidyConfigAt(dir),
    loadConfig: (path) => Promise.resolve(tidyConfig(path!)),
    scanTidy: () => mergedSevenSnapshot,
    applyTidy: (target, plan) => (applied.push({ target, fold: plan.fold }), [{ name: "8.md", reason: "bullets but no section: header" }]),
  });
  await dispatchHost({ kind: "tidy", apply: true, all: false }, deps);
  assert.deepEqual(
    applied.map((a) => [a.target.root, a.fold]),
    [["/repo", ["7"]]],
  );
  assert.deepEqual(logged, [
    mergedSevenReport,
    "  → applied — review the CHANGELOG.md fold and commit it.",
    "  changelog.d: left in place, not folded — 8.md (bullets but no section: header)",
  ]);
  assert.deepEqual(errored, []);
  assert.deepEqual(exitCodes, []);
});

test("tidy --apply on a project with nothing to reconcile applies nothing", async () => {
  let applies = 0;
  const { deps, logged, exitCodes } = makeHostDeps({
    resolveConfigPath: (dir) => tidyConfigAt(dir),
    loadConfig: (path) => Promise.resolve(tidyConfig(path!)),
    applyTidy: () => (applies++, []),
  });
  await dispatchHost({ kind: "tidy", apply: true, all: false }, deps);
  assert.equal(applies, 0);
  assert.deepEqual(logged, ["tidy repo: nothing to reconcile"]);
  assert.deepEqual(exitCodes, []);
});

test("tidy outside a vetinari project rejects with the Refusal pointing at `tidy --all`", async () => {
  const { deps, logged } = makeHostDeps();
  await assert.rejects(
    dispatchHost({ kind: "tidy", apply: false, all: false }, deps),
    (e: unknown) =>
      e instanceof Refusal &&
      e.message === "tidy needs a vetinari project — run it from a project root, or use `tidy --all` to sweep every registered project.",
  );
  assert.deepEqual(logged, []);
});

const tidyPointer = (project: string, projectRoot: string) => ({ project, projectRoot, baseLocation: `${projectRoot}/.vetinari.local` });

test("tidy --all tidies every registered project under its own root, warning on stderr and skipping one with no config", async () => {
  const listedFrom: string[] = [];
  const scanned: string[] = [];
  const { deps, logged, errored, exitCodes } = makeHostDeps({
    listProjects: (dir) => (listedFrom.push(dir), [tidyPointer("alpha", "/src/alpha"), tidyPointer("ghost", "/src/ghost")]),
    resolveConfigPath: (dir) => (dir === "/src/alpha" ? tidyConfigAt(dir) : undefined),
    loadConfig: (path) => Promise.resolve(tidyConfig(path!)),
    scanTidy: (t) => (scanned.push(t.parkedDir), mergedSevenSnapshot),
  });
  await dispatchHost({ kind: "tidy", apply: false, all: true }, deps);
  assert.deepEqual(listedFrom, ["/gateway"]);
  assert.deepEqual(scanned, ["/src/alpha/.vetinari.local/parked"]);
  assert.deepEqual(errored, ["tidy --all: skipping ghost — no vetinari config under /src/ghost"]);
  assert.deepEqual(logged, [mergedSevenReport.replace("tidy repo:", "tidy alpha:"), DRY_RUN_NOTE]);
  assert.deepEqual(exitCodes, []);
});

test("tidy --all reports a registry dedup, removes the duplicate pointer only under --apply, and skips tidying it", async () => {
  const pointers = [tidyPointer("canon", "/src/repo"), tidyPointer("dupe", "/src/repo")];
  const drop = { drop: "dupe", kept: "canon", projectRoot: "/src/repo" };
  const dedupReport = "tidy registry:\n  registry: drop duplicate pointer 'dupe' — projectRoot /src/repo also held by 'canon'";
  const run = async (apply: boolean) => {
    const removed: [string, string][] = [];
    const loaded: string[] = [];
    const h = makeHostDeps({
      listProjects: () => pointers,
      computeRegistryDedup: (ps) => (ps === pointers ? [drop] : []),
      removePointer: (dir, name) => (removed.push([dir, name]), true),
      resolveConfigPath: (dir) => tidyConfigAt(dir),
      loadConfig: (path) => (loaded.push(path!), Promise.resolve(tidyConfig(path!))),
    });
    await dispatchHost({ kind: "tidy", apply, all: true }, h.deps);
    return { ...h, removed, loaded };
  };

  const dry = await run(false);
  assert.deepEqual(dry.removed, []);
  assert.deepEqual(dry.loaded, ["/src/repo/vetinari.config.ts"], "only the kept pointer is tidied");
  assert.deepEqual(dry.logged, [dedupReport, "tidy repo: nothing to reconcile", DRY_RUN_NOTE]);
  assert.deepEqual(dry.exitCodes, []);

  const applied = await run(true);
  assert.deepEqual(applied.removed, [["/gateway", "dupe"]]);
  assert.deepEqual(applied.logged, [dedupReport, "tidy repo: nothing to reconcile"]);
  assert.deepEqual(applied.exitCodes, []);
});

test("tidy --all with no registered projects says there is nothing to reconcile and exits clean", async () => {
  const { deps, logged, errored, exitCodes } = makeHostDeps();
  await dispatchHost({ kind: "tidy", apply: false, all: true }, deps);
  assert.deepEqual(logged, ["tidy --all: no registered projects to reconcile."]);
  assert.deepEqual(errored, []);
  assert.deepEqual(exitCodes, []);
});

// gateway: the systemd unit install, the service verbs and the foreground daemon.
const gatewayCmd = (...args: string[]) => parseArgs(["gateway", ...args]) as HostCommand;
const UNIT_HEADER = "vetinari gateway install → /units/vetinari-gateway.service\n\n[Unit]\nDescription=fake";

test("gateway install --dry-run prints the resolved unit and its path, writing nothing", async () => {
  const { deps, logged, errored, exitCodes } = makeHostDeps();
  await dispatchHost(gatewayCmd("install", "--dry-run"), deps);
  assert.deepEqual(logged, [UNIT_HEADER, "(dry run — nothing was written)"]);
  assert.deepEqual(errored, []);
  assert.deepEqual(exitCodes, []);
});

test("gateway install writes the resolved unit to its path and says how to start it", async () => {
  const written: [string, string][] = [];
  const { deps, logged, errored, exitCodes } = makeHostDeps({ writeGatewayUnit: (path, content) => written.push([path, content]) });
  await dispatchHost(gatewayCmd("install"), deps);
  assert.deepEqual(written, [["/units/vetinari-gateway.service", "[Unit]\nDescription=fake"]]);
  assert.deepEqual(logged, [
    UNIT_HEADER,
    "Wrote /units/vetinari-gateway.service. Reload and start it:\n" +
      "  systemctl --user daemon-reload\n" +
      "  systemctl --user enable --now vetinari-gateway   # start now + at every login\n" +
      '  loginctl enable-linger "$USER"                       # and at boot\n' +
      "Re-run `vetinari gateway install` after a node or tsx upgrade — the unit pins their absolute paths.",
  ]);
  assert.deepEqual(errored, []);
  assert.deepEqual(exitCodes, []);
});

test("each gateway service verb exits with the code its systemctl run returns", async () => {
  const io = {} as ReturnType<HostDeps["defaultGatewayServiceIO"]>;
  for (const [verb, code] of [
    ["start", 0],
    ["stop", 1],
    ["restart", 5],
    ["status", 3],
  ] as const) {
    const calls: [string, unknown][] = [];
    const { deps, logged, exitCodes } = makeHostDeps({
      defaultGatewayServiceIO: () => io,
      runGatewayService: (v, given) => (calls.push([v, given]), Promise.resolve(code)),
      gateway: () => assert.fail("a service verb does not run the daemon"),
    });
    await dispatchHost(gatewayCmd(verb), deps);
    assert.deepEqual(calls, [[verb, io]], verb);
    assert.deepEqual(exitCodes, [code], verb);
    assert.deepEqual(logged, [], verb);
  }
});

test("a bare gateway, or any other first token, runs the daemon in the foreground and exits clean when it stops", async () => {
  for (const args of [[], ["serve"]]) {
    let ran = 0;
    const { deps, logged, errored, exitCodes } = makeHostDeps({ gateway: () => (ran++, Promise.resolve()) });
    await dispatchHost(gatewayCmd(...args), deps);
    assert.equal(ran, 1, args.join(" "));
    assert.deepEqual([logged, errored, exitCodes], [[], [], []], args.join(" "));
  }
});

test("on macOS, gateway install writes the launchd LaunchAgent and the service verbs run through launchctl", async () => {
  const writes: [string, string][] = [];
  const install = makeHostDeps({ platform: "darwin", writeGatewayUnit: (path, content) => void writes.push([path, content]) });
  await dispatchHost(gatewayCmd("install"), install.deps);
  assert.deepEqual(writes, [["/agents/vetinari-gateway.plist", "<plist>fake</plist>"]]);
  assert.match(install.logged.join("\n"), /vetinari gateway stop && vetinari gateway start/);
  const tools: string[] = [];
  const verb = makeHostDeps({
    platform: "darwin",
    runGatewayService: (_verb, _io, manager) => (tools.push(manager!.tool), Promise.resolve(0)),
  });
  await dispatchHost(gatewayCmd("start"), verb.deps);
  assert.deepEqual([tools, verb.exitCodes], [["launchctl"], [0]]);
});

// status: the one dashboard over the host registry, served until the process is killed.
const statusCmd = (...args: string[]) => parseArgs(["status", ...args]) as HostCommand;
type ServeOpts = Parameters<HostDeps["serveAllStatus"]>[1];

/** Run `status` with a fake server that records its call, and a park that resolves. */
const runStatus = async (cmd: HostCommand, overrides: Partial<HostDeps> = {}) => {
  const served: [string, ServeOpts][] = [];
  const order: string[] = [];
  const h = makeHostDeps({
    serveAllStatus: (dir, opts) => (served.push([dir, opts]), order.push("serve"), Promise.resolve() as never),
    waitForever: () => (order.push("park"), Promise.resolve()),
    ...overrides,
  });
  await dispatchHost(cmd, h.deps);
  return { ...h, served, order };
};

test("status serves the registry dashboard on 127.0.0.1:8765 by default, then parks", async () => {
  const { served, order, logged, errored, exitCodes } = await runStatus(statusCmd());
  assert.equal(served.length, 1);
  assert.equal(served[0][0], "/gateway");
  assert.equal(served[0][1].port, 8765);
  assert.equal(served[0][1].host, "127.0.0.1");
  assert.deepEqual(order, ["serve", "park"]);
  assert.deepEqual([logged, errored, exitCodes], [[], [], []]);
});

test("status takes VETINARI_STATUS_PORT and VETINARI_STATUS_HOST from the environment when no flag is given", async () => {
  const env = { VETINARI_STATUS_PORT: "9100", VETINARI_STATUS_HOST: "0.0.0.0" };
  const { served } = await runStatus(statusCmd(), { env });
  assert.deepEqual([served[0][1].port, served[0][1].host], [9100, "0.0.0.0"]);
  // An environment-supplied empty port keeps its old reading: port 0 (any free port).
  const empty = await runStatus(statusCmd(), { env: { VETINARI_STATUS_PORT: "" } });
  assert.equal(empty.served[0][1].port, 0);
});

test("status --port and --host win over the environment", async () => {
  const env = { VETINARI_STATUS_PORT: "9100", VETINARI_STATUS_HOST: "0.0.0.0" };
  const { served } = await runStatus(statusCmd("--port", "9200", "--host", "::1"), { env });
  assert.deepEqual([served[0][1].port, served[0][1].host], [9200, "::1"]);
});

test("status lists the Docker bridge subnets through the injected lister, so agent containers are refused", async () => {
  const { served } = await runStatus(statusCmd(), { listDockerBridgeSubnets: () => Promise.resolve(["172.18.0.0/16"]) });
  assert.deepEqual(await served[0][1].dockerPeerSubnets?.(), ["172.18.0.0/16"]);
});

test("status with a --port that is not a non-negative integer, or with no value, rejects with the Refusal and serves nothing", async () => {
  for (const args of [["--port"], ["--port", "x"], ["--port", "-1"], ["--port", "1.5"], ["--port", ""]]) {
    const { deps } = makeHostDeps({ serveAllStatus: () => assert.fail("refused before serving") });
    await assert.rejects(
      dispatchHost(statusCmd(...args), deps),
      (err: unknown) => err instanceof Refusal && err.message === "status --port needs a non-negative integer",
      JSON.stringify(args),
    );
  }
  const { deps } = makeHostDeps({ env: { VETINARI_STATUS_PORT: "nope" }, serveAllStatus: () => assert.fail("refused before serving") });
  await assert.rejects(dispatchHost(statusCmd(), deps), new Refusal("status --port needs a non-negative integer"));
});

test("status with --host given no value rejects with the Refusal and serves nothing", async () => {
  for (const args of [["--host"], ["--host", ""]]) {
    const { deps } = makeHostDeps({ serveAllStatus: () => assert.fail("refused before serving") });
    await assert.rejects(
      dispatchHost(statusCmd(...args), deps),
      (err: unknown) => err instanceof Refusal && err.message === "status --host needs a host, e.g. 127.0.0.1 or 0.0.0.0",
      JSON.stringify(args),
    );
  }
});

// migrate: a legacy `.sandcastle/config.mts` whose move lands in `vetinari/`, on a
// .gitignore that already ignores both dirs — so the plan is one move.
const legacyLayout = { legacyConfig: ".sandcastle/config.mts", oldState: ["config.mts"], gitignore: ".vetinari.local/\n.sandcastle/\n" };
const migratePlanText = "Moves (1):\n  .sandcastle/config.mts → vetinari/config.mts";

test("migrate --dry-run prints cwd's plan and changes nothing", async () => {
  const scanned: string[] = [];
  const { deps, logged, exitCodes } = makeHostDeps({
    scanLayout: (dir) => (scanned.push(dir), legacyLayout),
    applyLayoutMigration: () => assert.fail("a dry run applies nothing"),
  });
  await dispatchHost({ kind: "migrate", dryRun: true }, deps);
  assert.deepEqual(scanned, ["/repo"]);
  assert.deepEqual(logged, [migratePlanText, "\n(dry run — nothing was changed)"]);
  assert.deepEqual(exitCodes, []);
});

test("migrate applies cwd's plan and says what it did", async () => {
  const applied: Array<[string, unknown]> = [];
  const { deps, logged, exitCodes } = makeHostDeps({
    scanLayout: () => legacyLayout,
    applyLayoutMigration: (dir, plan) => {
      applied.push([dir, plan]);
      return { moved: plan.moves, gitignoreUpdated: true };
    },
  });
  await dispatchHost({ kind: "migrate", dryRun: false }, deps);
  assert.deepEqual(applied, [
    ["/repo", { moves: [{ from: ".sandcastle/config.mts", to: "vetinari/config.mts" }], gitignore: undefined, conflicts: [] }],
  ]);
  assert.deepEqual(logged, [migratePlanText, "\nMigrated: moved 1 path(s), updated .gitignore."]);
  assert.deepEqual(exitCodes, []);
});

test("migrate with a conflicting destination prints the refused plan, applies nothing and exits 4", async () => {
  const { deps, logged, exitCodes } = makeHostDeps({
    scanLayout: () => ({ ...legacyLayout, existing: ["vetinari/config.mts"] }),
    applyLayoutMigration: () => assert.fail("a conflict applies nothing"),
  });
  await dispatchHost({ kind: "migrate", dryRun: false }, deps);
  assert.deepEqual(logged, [
    "migrate REFUSED — 1 destination(s) already exist:\n  ✗ vetinari/config.mts\nMove or remove them, then re-run. Nothing will be changed until they are gone.",
  ]);
  assert.deepEqual(exitCodes, [4]);
});

// install: the wrapper goes in `<home>/.local/bin` unless --dir names another directory.
const installWith = (overrides: Partial<HostDeps> = {}) => {
  const installed: unknown[] = [];
  const h = makeHostDeps({
    homedir: () => "/home/op",
    env: { PATH: "/usr/bin:/opt/bin", SHELL: "/bin/bash" },
    resolvedWrapper: () => "#!/bin/sh\nexec fake-vetinari",
    readExistingWrapper: () => undefined,
    applyPathInstall: (plan) => void installed.push(plan),
    ...overrides,
  });
  return { ...h, installed };
};

test("install writes the wrapper into ~/.local/bin and, off PATH, prints the profile line that puts it on", async () => {
  const read: string[] = [];
  const { deps, logged, exitCodes, installed } = installWith({ readExistingWrapper: (dir) => (read.push(dir), undefined) });
  await dispatchHost({ kind: "install", args: [] }, deps);
  assert.deepEqual(read, ["/home/op/.local/bin"]);
  assert.deepEqual(installed, [
    {
      target: "/home/op/.local/bin/vetinari",
      content: "#!/bin/sh\nexec fake-vetinari",
      action: "write",
      onPath: false,
      profileLine: 'export PATH="/home/op/.local/bin:$PATH"',
    },
  ]);
  assert.deepEqual(logged, [
    "vetinari install → /home/op/.local/bin/vetinari\n\n#!/bin/sh\nexec fake-vetinari\n" +
      "Wrote /home/op/.local/bin/vetinari. Re-run `vetinari install` after moving this checkout — a node upgrade needs no rerun, since the wrapper takes node from PATH.\n\n" +
      '/home/op/.local/bin is not on your PATH — add this line to your shell profile:\n  export PATH="/home/op/.local/bin:$PATH"',
  ]);
  assert.deepEqual(exitCodes, []);
});

test("install --dir --dry-run plans the wrapper in that directory and writes nothing", async () => {
  const { deps, logged, exitCodes, installed } = installWith();
  await dispatchHost({ kind: "install", args: ["--dir", "/opt/bin", "--dry-run"] }, deps);
  assert.deepEqual(installed, []);
  assert.deepEqual(logged, ["vetinari install → /opt/bin/vetinari\n\n#!/bin/sh\nexec fake-vetinari\n(dry run — nothing was written)"]);
  assert.deepEqual(exitCodes, []);
});

test("install with --dir given no directory rejects with the Refusal and writes nothing", async () => {
  for (const args of [["--dir"], ["--dir", "--dry-run"]]) {
    const { deps, logged, installed } = installWith();
    await assert.rejects(
      dispatchHost({ kind: "install", args }, deps),
      (err: unknown) => err instanceof Refusal && err.message === "install --dir needs a directory, e.g. --dir ~/bin",
      JSON.stringify(args),
    );
    assert.deepEqual(installed, []);
    assert.deepEqual(logged, []);
  }
});

test("install over a file it did not write rejects with the Refusal, even on a dry run, and writes nothing", async () => {
  for (const args of [[], ["--dry-run"]]) {
    const { deps, logged, installed } = installWith({ readExistingWrapper: () => "#!/bin/sh\necho someone else's\n" });
    await assert.rejects(
      dispatchHost({ kind: "install", args }, deps),
      (err: unknown) =>
        err instanceof Refusal &&
        err.message ===
          "/home/op/.local/bin/vetinari already exists and was not written by `vetinari install` — refusing to replace it. Re-run with --force to overwrite it.",
      JSON.stringify(args),
    );
    assert.deepEqual(installed, []);
    assert.deepEqual(logged, []);
  }
});

// init: a greenfield, non-GitHub cwd — the whole scaffold is planned (not refused), so a
// terminal run reaches the Telegram offer.
const greenfield = {
  hasConfig: false,
  hasTsconfig: false,
  hasLocalDir: false,
  githubOrigin: false,
  configTemplate: "config",
  githubConfigTemplate: "github config",
  dockerfileTemplate: "dockerfile",
  tsconfigTemplate: "tsconfig",
};
const TG_OFFER = "\nWire this project's Telegram bot connection now? [y/N] ";

const initWith = (overrides: Partial<HostDeps> = {}) => {
  const labelSteps: Array<{ repo: string | undefined; isTTY: boolean; dryRun: boolean }> = [];
  const applied: string[] = [];
  const asked: string[] = [];
  const connects: unknown[][] = [];
  const h = makeHostDeps({
    scanInit: () => greenfield,
    applyInit: (dir) => {
      applied.push(dir);
      return {
        created: ["vetinari/config.mts", "vetinari/Dockerfile", "vetinari/tsconfig.json"],
        dirsCreated: [".vetinari.local"],
        gitignoreUpdated: true,
      };
    },
    repoForProject: () => "acme/widgets",
    offerGithubLabels: (_plan, repo, step) => {
      labelSteps.push({ repo, isTTY: step.isTTY, dryRun: step.dryRun });
      step.log("<label step>");
      return Promise.resolve();
    },
    ask: (q) => (asked.push(q), Promise.resolve("")),
    runTgConnect: (...args) => (connects.push(args), Promise.resolve({ ok: true, written: true })),
    ...overrides,
  });
  return { ...h, labelSteps, applied, asked, connects };
};

test("init --dry-run prints cwd's plan and the label commands, and writes nothing", async () => {
  const { deps, logged, exitCodes, labelSteps, applied, asked } = initWith({ isTTY: true });
  await dispatchHost({ kind: "init", dryRun: true }, deps);
  assert.equal(logged.length, 3);
  assert.match(
    logged[0],
    /^Scaffolding this project onto the vetinari\/ \+ \.vetinari\.local\/ layout:\n {2}\+ vetinari\/config\.mts — the skeleton with TODO stubs/,
  );
  assert.deepEqual(logged.slice(1), ["<label step>", "\n(dry run — nothing was written)"]);
  assert.deepEqual(labelSteps, [{ repo: "acme/widgets", isTTY: true, dryRun: true }]);
  assert.deepEqual(applied, []);
  assert.deepEqual(asked, []);
  assert.deepEqual(exitCodes, []);
});

test("init off a terminal lays the scaffold onto cwd, says what it did and offers no bot connection", async () => {
  const repoRoots: string[] = [];
  const { deps, logged, exitCodes, labelSteps, applied, asked } = initWith({
    isTTY: false,
    repoForProject: (root) => (repoRoots.push(root), undefined),
  });
  await dispatchHost({ kind: "init", dryRun: false }, deps);
  assert.deepEqual(applied, ["/repo"]);
  assert.deepEqual(repoRoots, ["/repo"]);
  assert.deepEqual(logged.slice(1), ["\nDone: created 3 file(s), created 1 dir(s), updated .gitignore.", "<label step>"]);
  assert.deepEqual(labelSteps, [{ repo: undefined, isTTY: false, dryRun: false }]);
  assert.deepEqual(asked, []);
  assert.deepEqual(exitCodes, []);
});

test("init on a terminal wires the Telegram bot connection into .vetinari.local when the offer is accepted", async () => {
  const sent: unknown[] = [];
  const { deps, logged, exitCodes, asked, connects } = initWith({
    isTTY: true,
    ask: (q) => (asked.push(q), Promise.resolve(" Yes ")),
    tgSend: (...args) => (sent.push(args), Promise.resolve(1)),
  });
  await dispatchHost({ kind: "init", dryRun: false }, deps);
  assert.deepEqual(asked, [TG_OFFER]);
  assert.equal(connects.length, 1);
  const [base, opts, io] = connects[0] as [string, unknown, Parameters<HostDeps["runTgConnect"]>[2]];
  assert.equal(base, "/repo/.vetinari.local");
  assert.deepEqual(opts, { noVerify: false, force: false });
  assert.equal(io.isTTY, true);
  // The collector prompts, sends and prints through the same injected effects.
  await io.ask("token? ");
  await io.send({ token: "t", chat: "c" }, "hi");
  io.log("connected");
  assert.deepEqual(asked, [TG_OFFER, "token? "]);
  assert.deepEqual(sent, [[{ token: "t", chat: "c" }, "hi"]]);
  assert.equal(logged.at(-1), "connected");
  assert.deepEqual(exitCodes, []);
});

test("init on a terminal leaves the bot connection alone when the offer is declined", async () => {
  const { deps, logged, exitCodes, asked, connects } = initWith({ isTTY: true, ask: (q) => (asked.push(q), Promise.resolve("n")) });
  await dispatchHost({ kind: "init", dryRun: false }, deps);
  assert.deepEqual(asked, [TG_OFFER]);
  assert.deepEqual(connects, []);
  assert.deepEqual(logged.slice(1), ["\nDone: created 3 file(s), created 1 dir(s), updated .gitignore.", "<label step>"]);
  assert.deepEqual(exitCodes, []);
});

// The Claude Code status bar runs `statusline` on every refresh, in any directory, and
// blanks the line on a non-zero exit: it must load no config and exit 0.
const noConfigLoad: Partial<HostDeps> = {
  resolveConfigPath: () => assert.fail("statusline must not resolve a config"),
  loadConfig: () => assert.fail("statusline must not load a config"),
};

test("statusline renders once with the --base-b64 command decoded, loads no config and exits 0", async () => {
  const renders: { baseCommand?: string }[] = [];
  const { deps, logged, errored, exitCodes } = makeHostDeps({
    ...noConfigLoad,
    runStatusLine: (opts) => {
      renders.push(opts);
      return Promise.resolve();
    },
  });
  await dispatchHost(parseArgs(["statusline", "--base-b64", Buffer.from("echo base").toString("base64")]) as HostCommand, deps);
  assert.deepEqual(renders, [{ baseCommand: "echo base" }]);
  assert.deepEqual(exitCodes, [0]);
  assert.deepEqual(logged, []);
  assert.deepEqual(errored, []);
});

test("statusline with no --base-b64, or a trailing one, renders with no base command", async () => {
  for (const argv of [["statusline"], ["statusline", "--base-b64"]]) {
    const renders: { baseCommand?: string }[] = [];
    const { deps, exitCodes } = makeHostDeps({
      ...noConfigLoad,
      runStatusLine: (opts) => {
        renders.push(opts);
        return Promise.resolve();
      },
    });
    await dispatchHost(parseArgs(argv) as HostCommand, deps);
    assert.deepEqual(renders, [{ baseCommand: undefined }], argv.join(" "));
    assert.deepEqual(exitCodes, [0]);
  }
});

/** Fake settings IO for `statusline install|uninstall`, recording the dirs read and every write. */
function settingsDeps(settings: Settings, opts: { inherited?: string; shadowed?: boolean } = {}) {
  const reads: string[] = [];
  const writes: { dir: string; settings: Settings }[] = [];
  const h = makeHostDeps({
    ...noConfigLoad,
    readSettings: (dir) => {
      reads.push(dir);
      return settings;
    },
    writeSettings: (dir, s) => writes.push({ dir, settings: s }),
    readInheritedStatusLine: () => opts.inherited,
    localStatusLineShadows: (dir) => {
      reads.push(dir);
      return opts.shadowed ?? false;
    },
  });
  return { ...h, reads, writes };
}

test("statusline install wraps cwd's existing line with the default run command, prints the plan and exits 0", async () => {
  const { deps, logged, errored, exitCodes, reads, writes } = settingsDeps({ statusLine: { type: "command", command: "echo mine" } });
  await dispatchHost(parseArgs(["statusline", "install"]) as HostCommand, deps);
  assert.deepEqual(reads, ["/repo", "/repo"]);
  assert.deepEqual(writes, [
    {
      dir: "/repo",
      settings: { statusLine: { type: "command", command: "vetinari statusline --base-b64 ZWNobyBtaW5l", refreshInterval: 5 } },
    },
  ]);
  assert.deepEqual(logged, [
    "Installed the Vetinari status line into .claude/settings.json, wrapping your existing status line (kept as line 1, with the 🏰 campaign line under it).",
  ]);
  assert.deepEqual(errored, []);
  assert.deepEqual(exitCodes, [0]);
});

test("statusline install honours --run-command, falls back to the default when it is trailing, and wraps the inherited line", async () => {
  const given = settingsDeps({}, { inherited: "echo user" });
  await dispatchHost(parseArgs(["statusline", "install", "--run-command", "npx vetinari statusline"]) as HostCommand, given.deps);
  assert.equal(given.writes[0].settings.statusLine?.command, "npx vetinari statusline --base-b64 ZWNobyB1c2Vy");
  const trailing = settingsDeps({});
  await dispatchHost(parseArgs(["statusline", "install", "--run-command"]) as HostCommand, trailing.deps);
  assert.equal(trailing.writes[0].settings.statusLine?.command, "vetinari statusline");
});

test("statusline install --dry-run prints the plan and the dry-run note, writing nothing", async () => {
  const { deps, logged, exitCodes, writes } = settingsDeps({});
  await dispatchHost(parseArgs(["statusline", "install", "--dry-run"]) as HostCommand, deps);
  assert.deepEqual(writes, []);
  assert.deepEqual(logged, ["Installed the Vetinari status line into .claude/settings.json.", "\n(dry run — nothing was written)"]);
  assert.deepEqual(exitCodes, [0]);
});

test("statusline install writes nothing when already installed or shadowed by settings.local.json", async () => {
  const installed = settingsDeps({ statusLine: { type: "command", command: "vetinari statusline" } });
  await dispatchHost(parseArgs(["statusline", "install"]) as HostCommand, installed.deps);
  assert.deepEqual(installed.writes, []);
  assert.deepEqual(installed.logged, ["The Vetinari status line is already installed in .claude/settings.json."]);
  assert.deepEqual(installed.exitCodes, [0]);
  const shadowed = settingsDeps({}, { shadowed: true });
  await dispatchHost(parseArgs(["statusline", "install"]) as HostCommand, shadowed.deps);
  assert.deepEqual(shadowed.writes, []);
  assert.match(shadowed.logged[0], /^A statusLine in \.claude\/settings\.local\.json takes precedence/);
  assert.deepEqual(shadowed.exitCodes, [0]);
});

test("statusline uninstall restores the wrapped line, prints the plan and exits 0", async () => {
  const { deps, logged, exitCodes, writes } = settingsDeps({
    statusLine: { type: "command", command: "vetinari statusline --base-b64 ZWNobyBtaW5l", refreshInterval: 5 },
  });
  await dispatchHost(parseArgs(["statusline", "uninstall"]) as HostCommand, deps);
  assert.deepEqual(writes, [{ dir: "/repo", settings: { statusLine: { type: "command", command: "echo mine", refreshInterval: 5 } } }]);
  assert.deepEqual(logged, ["Uninstalled the Vetinari status line from .claude/settings.json, restoring your previous status line."]);
  assert.deepEqual(exitCodes, [0]);
});

test("statusline uninstall --dry-run prints the plan and the dry-run note, writing nothing; nothing installed writes nothing", async () => {
  const dry = settingsDeps({ statusLine: { type: "command", command: "vetinari statusline" } });
  await dispatchHost(parseArgs(["statusline", "uninstall", "--dry-run"]) as HostCommand, dry.deps);
  assert.deepEqual(dry.writes, []);
  assert.deepEqual(dry.logged, ["Uninstalled the Vetinari status line from .claude/settings.json.", "\n(dry run — nothing was written)"]);
  assert.deepEqual(dry.exitCodes, [0]);
  const none = settingsDeps({});
  await dispatchHost(parseArgs(["statusline", "uninstall"]) as HostCommand, none.deps);
  assert.deepEqual(none.writes, []);
  assert.deepEqual(none.logged, ["No Vetinari status line to uninstall in .claude/settings.json — nothing changed."]);
  assert.deepEqual(none.exitCodes, [0]);
});
