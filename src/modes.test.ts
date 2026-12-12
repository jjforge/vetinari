import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ResolvedConfig } from "./config.ts";
import {
  autoPruneNotice,
  baseline,
  build,
  buildImageCommand,
  campaign,
  childSpawnEnv,
  graceWaitForAnswer,
  childSpawnOptions,
  markMergedIssues,
  waveParkReason,
  queue,
  requireTelegram,
  resolveTitles,
  warnIfTelegramUnconfigured,
  type BaselineDeps,
  type CampaignDeps,
  type RunSpawner,
} from "./modes.ts";
import { integrateGreens, VETINARI_PATHS_GATE, type IntegrateResult } from "./merge.ts";
import type { ChildStart } from "./child-run.ts";
import { packageScopedFileSet, type FileSetOf } from "./fileset.ts";
import { loggerForRun, memoryLogger, type MemoryLogger } from "./log.ts";
import { answerParked, clearParked, hasParked, isAnswered, listOutbox, listParked, readParked, writeParkedRecord } from "./state.ts";
import {
  readEventLog,
  type CampaignDoneEvent,
  type CampaignFailedEvent,
  type CampaignParkedEvent,
  type CampaignStartEvent,
  type FailedEvent,
  type GraceWaitEvent,
  type ParkedEvent,
  type SpawnEvent,
  type WaveDoneEvent,
  type WaveStartEvent,
} from "./event-log.ts";
import { archiveRun, shouldArchiveLeftover } from "./archive.ts";
import {
  acquireSlot,
  deregisterProject,
  projectHasLiveCampaign,
  readLeases,
  registerProject,
  releaseSlot,
  type HostCeiling,
  type SlotLease,
} from "./lease.ts";
import { defaultPruneDeps, runPrune } from "./prune.ts";
import { reduceCampaign } from "./dashboard-model.ts";
import { withEnv } from "./test-support.ts";
import { Refusal } from "./refusal.ts";
import { hostSandbox, makeSandbox } from "./sandbox.ts";

const cfgWith = (fetchTask: ResolvedConfig["fetchTask"]): ResolvedConfig => ({ fetchTask }) as ResolvedConfig;

let counter = 0;
const baseLocationWith = (env?: string): string => {
  const base = join(tmpdir(), `vetinari-modes-${Date.now()}-${counter++}`, ".vetinari.local");
  mkdirSync(base, { recursive: true });
  if (env !== undefined) writeFileSync(join(base, "host.env"), env);
  return base;
};

test("requireTelegram resolves the connection from the base location's host.env — the path the gateway sends on", () => {
  const baseLocation = baseLocationWith("VETINARI_TELEGRAM_BOT_TOKEN=123:abc\nVETINARI_TELEGRAM_CHAT_ID=-1001\n");

  assert.deepEqual(requireTelegram("tg-test", baseLocation), {
    token: "123:abc",
    chat: "-1001",
    thread: undefined,
  });
});

test("requireTelegram fails naming host.env and the base location when creds are only exported", () => {
  const baseLocation = baseLocationWith(); // no host.env on disk
  withEnv(
    {
      VETINARI_TELEGRAM_BOT_TOKEN: "exported",
      VETINARI_TELEGRAM_CHAT_ID: "exported",
    },
    () => {
      // Exporting the vars is the wrong path — the gateway never reads process.env,
      // so tg-test must still report them missing and point at the file to fix.
      assert.throws(
        () => requireTelegram("tg-test", baseLocation),
        (e: Error) =>
          e.message === `tg-test needs VETINARI_TELEGRAM_BOT_TOKEN and VETINARI_TELEGRAM_CHAT_ID in ${join(baseLocation, "host.env")}`,
      );
    },
  );
});

// Capture what a body writes to stderr, restoring the real console.error after.
const captureStderr = (fn: () => void): string => {
  const lines: string[] = [];
  const real = console.error;
  console.error = (...args: unknown[]) => void lines.push(args.join(" "));
  try {
    fn();
  } finally {
    console.error = real;
  }
  return lines.join("\n");
};

// A cfg whose base location IS this stateDir (absolute, so it resolves to itself),
// carrying a silent in-memory logger so the emitted event can be read back off
// `cfg.log.events` — no on-disk log target needed.
const unnotifiableCfg = (baseLocation: string): ResolvedConfig =>
  ({ project: "myapp", stateDir: baseLocation, log: memoryLogger() }) as unknown as ResolvedConfig;

/** The `.events` a cfg's injected memory logger captured. */
const eventsOf = (cfg: ResolvedConfig) => (cfg.log as MemoryLogger).events;

test("warnIfTelegramUnconfigured warns naming host.env and logs telegram-unconfigured when the base location resolves no conn", () => {
  const baseLocation = baseLocationWith(); // no host.env → no conn
  const cfg = unnotifiableCfg(baseLocation);

  const stderr = captureStderr(() => warnIfTelegramUnconfigured(cfg));

  // The operator is told, on stderr, that parks won't ping and which file to fix.
  assert.match(stderr, /Telegram/);
  assert.match(stderr, new RegExp(join(baseLocation, "host.env").replace(/[.\\/]/g, "\\$&")));

  // …and the same fact is logged so the dashboard can narrate it.
  const logged = eventsOf(cfg).filter((e) => e.event === "telegram-unconfigured");
  assert.equal(logged.length, 1);
  assert.deepEqual(
    {
      project: (logged[0] as any).project,
      baseLocation: (logged[0] as any).baseLocation,
    },
    { project: "myapp", baseLocation },
  );
});

test("warnIfTelegramUnconfigured is silent when the base location's host.env resolves a conn", () => {
  const baseLocation = baseLocationWith("VETINARI_TELEGRAM_BOT_TOKEN=123:abc\nVETINARI_TELEGRAM_CHAT_ID=-1001\n");
  const cfg = unnotifiableCfg(baseLocation);

  const stderr = captureStderr(() => warnIfTelegramUnconfigured(cfg));

  assert.equal(stderr, "");
  assert.equal(eventsOf(cfg).filter((e) => e.event === "telegram-unconfigured").length, 0);
});

test("waveParkReason surfaces a `stopped` member, but an answerable question/stalled still wins", () => {
  // A lone stopped member gives the wave reason `stopped` — it is redrive-only, not answerable.
  assert.equal(waveParkReason(["701"], [], [{ taskId: "701", reason: "stopped" }]), "stopped");
  // A question (or stall) held alongside wins, because it can be answered.
  assert.equal(
    waveParkReason(
      ["701", "702"],
      [],
      [
        { taskId: "701", reason: "stopped" },
        { taskId: "702", reason: "question" },
      ],
    ),
    "question",
  );
});

test("waveParkReason: an `outdated-agent` member outranks every other member reason — question, stalled, stopped (#444)", () => {
  for (const other of ["question", "stalled", "stopped"] as const) {
    assert.equal(
      waveParkReason(
        ["701", "702"],
        ["703"],
        [
          { taskId: "701", reason: other },
          { taskId: "702", reason: "outdated-agent" },
        ],
      ),
      "outdated-agent",
      other,
    );
  }
});

test("markMergedIssues calls the configured onIssueMerged seam with exactly the merged ids", async () => {
  const seen: string[] = [];
  await markMergedIssues({ onIssueMerged: (id) => void seen.push(id), log: memoryLogger() }, ["101", "102", "103"]);
  assert.deepEqual(seen, ["101", "102", "103"]);
});

test("autoPruneNotice reports the pruned dependents and that the campaign ran on", () => {
  const notice = autoPruneNotice("acme", 1, [{ target: "640", removed: ["640", "701"], dropped: ["701"] }]);
  // Informational — the campaign continued, so it rides the progress channel.
  assert.equal(notice.category, "progress");
  assert.equal(notice.event, "prune");
  // Header follows the §10 skeleton in the settled words: emoji · project · STATE · context.
  assert.ok(notice.text.startsWith("✂️ acme · PRUNED · wave 1"));
  assert.ok(notice.text.includes("640"));
  assert.ok(notice.text.includes("701"));
  assert.ok(/prune/i.test(notice.text));
});

// The retired words that must never reach an operator through a notice (design §10, §13.1):
// the old halt labels, the queue/batch vocabulary, and `campaign --resume` as a recovery command.
const RETIRED_IN_NOTICES = /quarantin|wave-park|batch|queue|--resume/i;

test("no notice builder renders a retired word — the settled vocabulary reaches operators (§10, §13.1)", () => {
  // The wave-end notices are checked in wave-end.test.ts; the auto-prune notice is built here.
  const built = [autoPruneNotice("acme", 1, [{ target: "640", removed: ["640", "701"], dropped: ["701"] }])];
  for (const n of built) assert.ok(!RETIRED_IN_NOTICES.test(n.text), `retired word in: ${n.text}`);
});

test("a green campaign's outbound notices carry no retired word (§10, §13.1)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-notice-vocab-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  // A two-wave green campaign emits campaign-start, wave-start ×2, wave-done ×2, campaign-done —
  // every inline campaign notice — so grepping the outbox proves the whole set uses the skeleton.
  await silenceConsole(() =>
    campaign(
      cfg,
      [["101"], ["201"]],
      host,
      "vocab work",
      {},
      gitFreeDeps(cfg, async () => 0),
    ),
  );
  const outbox = listOutbox(cfg);
  assert.ok(outbox.length >= 6, "the campaign emitted its inline notices");
  for (const rec of outbox) assert.ok(!RETIRED_IN_NOTICES.test(rec.text), `retired word in notice: ${rec.text}`);
});

test("markMergedIssues is a no-op when onIssueMerged is unconfigured — core names no labels", async () => {
  // No throw, nothing to observe: the core stays tracker-agnostic.
  await markMergedIssues({ log: memoryLogger() }, ["101"]);
});

test("markMergedIssues isolates a throwing hook — it is logged and the rest still run, no throw", async () => {
  const seen: string[] = [];
  const log = memoryLogger();
  await markMergedIssues(
    {
      onIssueMerged: (id) => {
        seen.push(id);
        if (id === "102") throw new Error("offline");
      },
      log,
    },
    ["101", "102", "103"],
    async () => {},
  );
  // 102 threw on all three attempts but 101 and 103 were still attempted, and the call itself did not throw.
  assert.deepEqual(seen, ["101", "102", "102", "102", "103"]);
  // The failure surfaced on the injected event log, naming the offending id.
  const failed = log.events.filter((e) => (e as { event: string }).event === "issue-merged-hook-failed");
  assert.equal(failed.length, 1);
  assert.equal((failed[0] as any).taskId, "102");
});

test("markMergedIssues retries a transiently failing hook with backoff — it recovers, nothing is logged", async () => {
  const seen: string[] = [];
  const delays: number[] = [];
  const log = memoryLogger();
  let fails102 = 2;
  await markMergedIssues(
    {
      onIssueMerged: (id) => {
        seen.push(id);
        if (id === "102" && fails102-- > 0) throw new Error("TLS handshake timeout");
      },
      log,
    },
    ["101", "102", "103"],
    async (ms) => void delays.push(ms),
  );
  assert.deepEqual(seen, ["101", "102", "102", "102", "103"]);
  assert.equal(log.events.filter((e) => (e as { event: string }).event === "issue-merged-hook-failed").length, 0);
  assert.equal(delays.length, 2);
  assert.ok(delays[0] >= 500 && delays[0] < 1500, `first delay ${delays[0]} in [500, 1500)`);
  assert.ok(delays[1] >= 1000 && delays[1] < 3000, `second delay ${delays[1]} in [1000, 3000)`);
});

test("markMergedIssues logs a persistently failing hook once, with the third attempt's error", async () => {
  const seen: string[] = [];
  const log = memoryLogger();
  let attempt102 = 0;
  await markMergedIssues(
    {
      onIssueMerged: (id) => {
        seen.push(id);
        if (id === "102") throw new Error(`offline (attempt ${++attempt102})`);
      },
      log,
    },
    ["101", "102", "103"],
    async () => {},
  );
  assert.deepEqual(seen, ["101", "102", "102", "102", "103"]);
  const failed = log.events.filter((e) => (e as { event: string }).event === "issue-merged-hook-failed");
  assert.equal(failed.length, 1);
  assert.equal((failed[0] as any).taskId, "102");
  assert.equal((failed[0] as any).error, "offline (attempt 3)");
});

test("markMergedIssues never waits when every hook succeeds first try", async () => {
  const delays: number[] = [];
  await markMergedIssues({ onIssueMerged: () => {}, log: memoryLogger() }, ["101", "102", "103"], async (ms) => void delays.push(ms));
  assert.deepEqual(delays, []);
});

test("resolveTitles maps each id to its fetched title", async () => {
  const titles: Record<string, string> = {
    "101": "Add login flow",
    "102": "Rotate logs",
  };
  const map = await resolveTitles(
    cfgWith(async (id) => JSON.stringify({ title: titles[id] })),
    ["101", "102"],
  );
  assert.deepEqual(map, { "101": "Add login flow", "102": "Rotate logs" });
});

test("resolveTitles normalizes #-prefixed ids and dedupes", async () => {
  const seen: string[] = [];
  const map = await resolveTitles(
    cfgWith(async (id) => {
      seen.push(id);
      return JSON.stringify({ title: `title ${id}` });
    }),
    ["#101", "101", "202"],
  );
  assert.deepEqual(map, { "101": "title 101", "202": "title 202" });
  // Each distinct issue is fetched once, by its normalized id.
  assert.deepEqual(seen.sort(), ["101", "202"]);
});

test("resolveTitles omits an id whose task carries no structured title", async () => {
  const map = await resolveTitles(
    cfgWith(async (id) => (id === "101" ? JSON.stringify({ title: "Real title" }) : "just a body")),
    ["101", "102"],
  );
  assert.deepEqual(map, { "101": "Real title" });
});

test("resolveTitles degrades gracefully when a fetch throws — the id is simply absent, no throw", async () => {
  const map = await resolveTitles(
    cfgWith(async (id) => {
      if (id === "102") throw new Error("network down");
      return JSON.stringify({ title: "ok" });
    }),
    ["101", "102"],
  );
  assert.deepEqual(map, { "101": "ok" });
});

test("buildImageCommand runs `docker` with the image tag, both uid/gid build args, the absolute Dockerfile and the project-root context", () => {
  const cmd = buildImageCommand("vetinari-myapp", "/proj/vetinari/Dockerfile", "/proj", 1001, 1002);
  // The spawned program is docker itself — never npx/sandcastle, whose CLI guard refuses
  // without a .sandcastle/ (#396).
  assert.equal(cmd.program, "docker");
  assert.deepEqual(cmd.args, [
    "build",
    "-t",
    "vetinari-myapp",
    "--build-arg",
    "AGENT_UID=1001",
    "--build-arg",
    "AGENT_GID=1002",
    "-f",
    "/proj/vetinari/Dockerfile",
    "/proj",
  ]);
});

test("buildImageCommand leaves the --build-args out when no uid/gid is available (a platform without them)", () => {
  const cmd = buildImageCommand("vetinari-myapp", "/proj/vetinari/Dockerfile", "/proj");
  assert.equal(cmd.program, "docker");
  assert.deepEqual(cmd.args, ["build", "-t", "vetinari-myapp", "-f", "/proj/vetinari/Dockerfile", "/proj"]);
});

test("childSpawnEnv marks a spawned child so its `run` skips leftover-archiving, keeping the parent env (#150)", () => {
  const child = childSpawnEnv({ PATH: "/usr/bin", HOME: "/home/x" });
  // The marker a child `run` reads to know it must not archive the campaign log.
  assert.equal(child.VETINARI_CHILD, "1");
  // The rest of the environment crosses through unchanged.
  assert.equal(child.PATH, "/usr/bin");
  assert.equal(child.HOME, "/home/x");
});

test("childSpawnEnv threads the selected agent (VETINARI_AGENT) to a spawned child so every wave runs the chosen provider, not a silent claude (ADR 0016)", () => {
  // The parent invocation stamped its `--agent` override onto process.env; the child
  // `run` a queue/campaign spawns must inherit it, so `agentFor` reads back the same
  // agent for every wave instead of falling to the config default.
  const child = childSpawnEnv({
    PATH: "/usr/bin",
    VETINARI_AGENT: JSON.stringify({ provider: "pi", effort: "xhigh" }),
  });
  assert.equal(child.VETINARI_AGENT, JSON.stringify({ provider: "pi", effort: "xhigh" }));
  // …and it is still marked a child (the two markers coexist).
  assert.equal(child.VETINARI_CHILD, "1");
});

const buildCfg = (): ResolvedConfig => ({ image: "vetinari-myapp", log: memoryLogger() }) as unknown as ResolvedConfig;

test("build builds the image, then runs baseline by default, returning its result", async () => {
  const calls: string[] = [];
  const ok = await build(
    buildCfg(),
    { baseline: true },
    {
      buildImage: async (image, dockerfile) => {
        calls.push(`build ${image} ${dockerfile}`);
        return 0;
      },
      baseline: async () => {
        calls.push("baseline");
        return true;
      },
    },
  );
  assert.equal(ok, true);
  assert.deepEqual(calls, ["build vetinari-myapp vetinari/Dockerfile", "baseline"]);
});

test("build refuses for a non-Docker sandbox, naming it, without building or running baseline", async () => {
  const calls: string[] = [];
  const cfg = { ...buildCfg(), sandbox: () => ({ name: "fake", env: {} }) } as unknown as ResolvedConfig;
  await assert.rejects(
    build(
      cfg,
      { baseline: true },
      {
        buildImage: async () => (calls.push("build"), 0),
        baseline: async () => (calls.push("baseline"), true),
      },
    ),
    (e: unknown) => e instanceof Refusal && /sandbox isn't Docker/.test(e.message) && /vetinari baseline/.test(e.message),
  );
  assert.deepEqual(calls, []);
});

test("build with --no-baseline builds only, skipping the probe", async () => {
  let baselineRan = false;
  const ok = await build(
    buildCfg(),
    { baseline: false },
    {
      buildImage: async () => 0,
      baseline: async () => {
        baselineRan = true;
        return true;
      },
    },
  );
  assert.equal(ok, true);
  assert.equal(baselineRan, false);
});

test("build fails and skips baseline when the image build exits non-zero", async () => {
  let baselineRan = false;
  const ok = await build(
    buildCfg(),
    { baseline: true },
    {
      buildImage: async () => 1,
      baseline: async () => {
        baselineRan = true;
        return true;
      },
    },
  );
  assert.equal(ok, false);
  assert.equal(baselineRan, false);
});

test("build fails when the image builds but baseline is red", async () => {
  const ok = await build(
    buildCfg(),
    { baseline: true },
    {
      buildImage: async () => 0,
      baseline: async () => false,
    },
  );
  assert.equal(ok, false);
});

// A Docker-free harness for the campaign wave-loop (issue #151). A real on-disk
// event log under a throwaway state dir is what the per-wave re-derive reads and
// what a child `run` would archive — so the loop is exercised for real; only the
// container-bound effects (the child spawn, the git merge, the changelog fold, the
// branch guard) are injected.
const harnessCfg = (dir: string): ResolvedConfig => {
  const stateDir = join(dir, ".vetinari.local");
  mkdirSync(stateDir, { recursive: true });
  const logFile = join(stateDir, "orchestrator.jsonl");
  return {
    project: "harness",
    stateDir,
    parkedDir: join(stateDir, "parked"),
    logFile,
    baseBranch: "base",
    branchPrefix: "agent/",
    log: loggerForRun({ logFile }),
    fetchTask: async () => "",
  } as unknown as ResolvedConfig;
};

// Campaign/queue echo their progress to the console; silence it so the harness
// tests read their result off the event log, not off a wall of run output.
const silenceConsole = async <T>(fn: () => Promise<T>): Promise<T> => {
  const realLog = console.log;
  const realErr = console.error;
  console.log = () => {};
  console.error = () => {};
  try {
    return await fn();
  } finally {
    console.log = realLog;
    console.error = realErr;
  }
};

// Capture the terminal lines a campaign writes to stdout (the report.ts human lines, or the
// raw event JSONL under --json), restoring console.log afterwards. The #299 output tests read
// the screen the operator sees, not the event log.
const captureLines = async <T>(fn: () => Promise<T>): Promise<string[]> => {
  const lines: string[] = [];
  const realLog = console.log;
  const realErr = console.error;
  console.log = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
  console.error = () => {};
  try {
    await fn();
  } finally {
    console.log = realLog;
    console.error = realErr;
  }
  return lines;
};

// The container-bound effects a campaign would otherwise run, stubbed git-free:
// greens merge as-is, no changelog fold, and the base-branch guard passes. Only
// `spawnRun` varies per test — it stands in for the spawned child `run`.
const gitFreeDeps = (cfg: ResolvedConfig, spawnRun: CampaignDeps["spawnRun"]): CampaignDeps => ({
  spawnRun,
  integrate: async (_cfg, greens) => ({ merged: greens, alreadyMerged: [], conflicts: [], mergeFailed: [] }),
  collectChangelog: () => ({ collected: [], committed: false }),
  currentBranch: () => cfg.baseBranch,
  // Default grace is a no-op that resolves at once — a wave never blocks a test on real time.
  // A grace test overrides this to observe the wait or to model an answer landing in-window.
  grace: async () => {},
});

test("a wave declares its want as held-plus-pending and refreshes it as the wave drains, never reserving idle slots (#387)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-want-"));
  const cfg = harnessCfg(dir);
  // Ceiling 2 with a three-ticket wave: one ticket stays pending while two run, so
  // the want must move as containers finish rather than sit frozen at the wave size.
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 2, weight: 1 };
  const seen: Record<string, number | undefined> = {};
  // Capture the project's declared want on its lease at the moment each child starts.
  const childRun: CampaignDeps["spawnRun"] = async (id) => {
    seen[id] = readLeases(host.configDir).find((l) => l.project === cfg.project)?.want;
    return 0;
  };
  await silenceConsole(() => campaign(cfg, [["101", "102", "103"]], host, "drain", {}, gitFreeDeps(cfg, childRun)));
  const wants = Object.values(seen).filter((w): w is number => w !== undefined);
  assert.equal(wants.length, 3, "every child observed a declared want");
  // The wave opens declaring it wants all three; by the time the last-admitted ticket
  // spawns a sibling has drained, so the declared want has fallen below the wave size.
  assert.equal(Math.max(...wants), 3, "the wave opens wanting all three tickets");
  assert.ok(Math.min(...wants) < 3, "the want falls as the wave drains — not frozen at the wave size");
});

test("a one-ticket wave declares it wants exactly one slot — the reservation bug (#387)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-want-one-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 8, weight: 2 };
  let seen: number | undefined;
  const childRun: CampaignDeps["spawnRun"] = async () => {
    seen = readLeases(host.configDir).find((l) => l.project === cfg.project)?.want;
    return 0;
  };
  await silenceConsole(() => campaign(cfg, [["101"]], host, "one", {}, gitFreeDeps(cfg, childRun)));
  // A single-ticket wave wants one slot, not its weight-derived cut of the ceiling.
  assert.equal(seen, 1);
});

test("a project capped at one slot (the host sandbox) runs its wave one child at a time and never wants more, however high the ceiling (#492)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-cap-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 8, weight: 2, projectCap: 1 };
  let running = 0;
  let peak = 0;
  const wants: (number | undefined)[] = [];
  const childRun: CampaignDeps["spawnRun"] = async () => {
    peak = Math.max(peak, ++running);
    wants.push(readLeases(host.configDir).find((l) => l.project === cfg.project)?.want);
    await new Promise((r) => setTimeout(r, 20));
    running--;
    return 0;
  };
  await silenceConsole(() => campaign(cfg, [["101", "102", "103"]], host, "cap", {}, gitFreeDeps(cfg, childRun)));
  assert.equal(wants.length, 3, "every ticket ran");
  assert.equal(peak, 1, "never two children at once");
  assert.ok(
    wants.every((w) => w === 1),
    `declared want stays at the cap: ${wants}`,
  );
});

test("a project capped at two slots (hostSandbox({ parallel: 2 })) runs two children at once, never three (#742)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-cap2-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 8, weight: 2, projectCap: 2 };
  let running = 0;
  let peak = 0;
  const childRun: CampaignDeps["spawnRun"] = async () => {
    peak = Math.max(peak, ++running);
    await new Promise((r) => setTimeout(r, 20));
    running--;
    return 0;
  };
  await silenceConsole(() => campaign(cfg, [["101", "102", "103", "104"]], host, "cap2", {}, gitFreeDeps(cfg, childRun)));
  assert.equal(peak, 2);
});

test("the campaign lease spans the whole campaign — it is live during integration, at held 0 / want 0 between waves (#424)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-lease-life-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };

  // Record what the campaign-liveness guard and this process's own lease look like at each
  // integration — the between-waves window the lease used to fall out of (#424).
  const liveAtIntegrate: boolean[] = [];
  const leaseAtIntegrate: (SlotLease | undefined)[] = [];
  const deps: CampaignDeps = {
    ...gitFreeDeps(cfg, async () => 0),
    integrate: async (_cfg, greens) => {
      liveAtIntegrate.push(projectHasLiveCampaign(host.configDir, cfg.project));
      leaseAtIntegrate.push(readLeases(host.configDir).find((l) => l.pid === process.pid));
      return { merged: greens, alreadyMerged: [], conflicts: [], mergeFailed: [] };
    },
  };

  const ok = await silenceConsole(() => campaign(cfg, [["101"], ["102"]], host, "spanning", {}, deps));
  assert.equal(ok, "done");

  // Both waves integrated while the campaign read as live — the guard covers integration/gating.
  assert.deepEqual(liveAtIntegrate, [true, true], "the campaign is live during every wave's integration");
  // Between waves the lease is held at zero demand so other projects keep every slot.
  for (const lease of leaseAtIntegrate) {
    assert.ok(lease, "this process still holds a lease during integration");
    assert.equal(lease!.kind, "campaign");
    assert.equal(lease!.held, 0, "no slot is held between waves");
    assert.equal(lease!.want, 0, "zero demand between waves");
  }
});

// After a campaign leaves — however it left — the whole-life lease is gone: the guard reads
// not-live and no lease file remains for this process (#424).
const assertLeaseDropped = (host: HostCeiling, cfg: ResolvedConfig) => {
  assert.equal(projectHasLiveCampaign(host.configDir, cfg.project), false, "no live campaign after the campaign leaves");
  assert.equal(
    readLeases(host.configDir).some((l) => l.pid === process.pid),
    false,
    "this process's lease file is gone",
  );
};

test("a done campaign drops its whole-life lease on the way out (#424)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-lease-done-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  const ok = await silenceConsole(() =>
    campaign(
      cfg,
      [["101"], ["102"]],
      host,
      "done",
      {},
      gitFreeDeps(cfg, async () => 0),
    ),
  );
  assert.equal(ok, "done");
  assertLeaseDropped(host, cfg);
});

test("a parked campaign drops its whole-life lease on the way out (#424)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-lease-parked-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  // 102 parks (its child `run` exits 2) and holds the wave — the campaign returns parked.
  const childRun: CampaignDeps["spawnRun"] = async (taskId) => (taskId === "102" ? 2 : 0);
  const ok = await silenceConsole(() => campaign(cfg, [["101", "102"]], host, "parked", {}, gitFreeDeps(cfg, childRun)));
  assert.equal(ok, "parked");
  assertLeaseDropped(host, cfg);
});

test("a campaign whose integration throws still drops its whole-life lease (#424)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-lease-throw-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  const deps: CampaignDeps = {
    ...gitFreeDeps(cfg, async () => 0),
    integrate: async () => {
      throw new Error("integration blew up");
    },
  };
  await assert.rejects(() => silenceConsole(() => campaign(cfg, [["101"]], host, "boom", {}, deps)), /integration blew up/);
  assertLeaseDropped(host, cfg);
});

test("a redrive with nothing left to run returns done and leaves no lease behind (#424)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-lease-nothing-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  // A paused campaign whose only wave already closed: a resume finds nothing to run.
  cfg.log.log("campaign-start", { waves: [["101"]], slots: 4 });
  cfg.log.log("green", { taskId: "101", branch: "agent/101", commits: ["abc"] });
  cfg.log.log("wave-done", { index: 0, merged: ["101"] });

  const ok = await silenceConsole(() =>
    campaign(
      cfg,
      [],
      host,
      undefined,
      { resume: true },
      gitFreeDeps(cfg, async () => 0),
    ),
  );
  assert.equal(ok, "done");
  assertLeaseDropped(host, cfg);
});

test("campaign prints human-readable plan/wave/complete lines and NO event JSON to stdout by default (#299)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-report-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  const lines = await withEnv({ VETINARI_JSON: undefined }, () =>
    captureLines(() =>
      campaign(
        cfg,
        [["101"], ["201"]],
        host,
        "vocab",
        {},
        gitFreeDeps(cfg, async () => 0),
      ),
    ),
  );
  const text = lines.join("\n");
  assert.match(text, /plan “vocab” · 2 waves/, "the plan, with the campaign name");
  assert.match(text, /▶ wave 1\/2 — #101/, "per-wave progress");
  assert.match(text, /🏆 campaign “vocab” complete · 2 waves onto base/, "the completion line");
  // The screen is human-readable: no raw event line (a JSON object carrying an `event`) leaks.
  const jsonLeaked = lines.some((l) => {
    try {
      return typeof JSON.parse(l)?.event === "string";
    } catch {
      return false;
    }
  });
  assert.equal(jsonLeaked, false, "no event JSON reaches stdout without --json");
});

test("campaign prints the changelog near-miss line through the reporter even when the wave collected nothing (#357)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-report-nearmiss-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  const deps: CampaignDeps = {
    ...gitFreeDeps(cfg, async () => 0),
    collectChangelog: () => ({
      collected: [],
      committed: false,
      nearMisses: [{ name: "90.md", reason: "bullets but no section: header" }],
    }),
  };
  const lines = await withEnv({ VETINARI_JSON: undefined }, () => captureLines(() => campaign(cfg, [["101"]], host, "vocab", {}, deps)));
  assert.ok(
    lines.some((l) => l.includes("wave 1/1") && l.includes("90.md (bullets but no section: header)")),
    `near-miss line printed:\n${lines.join("\n")}`,
  );
  assert.ok(!lines.some((l) => l.includes("collected changelog fragments")), "nothing was committed");
});

// Slow gates (#445): each wave settle prints a slow-gate line after its own settle line. A fake child
// logs the gate-results its run would have, and earlier campaigns are seeded as an archive.
const seedGateArchive = (cfg: ResolvedConfig, ...seconds: number[]) => {
  const dir = join(cfg.stateDir, "logs", "archive");
  mkdirSync(dir, { recursive: true });
  const rows = [
    { ts: "2026-10-01T00:00:00Z", event: "campaign-start", waves: [["1"]], slots: 1 },
    ...seconds.map((s) => ({ ts: "2026-10-01T00:00:01Z", event: "gate-result", cmd: "make test", exitCode: 0, seconds: s, outFile: "o" })),
  ];
  writeFileSync(join(dir, "orchestrator-2026-10-01T00-00-00-000Z.jsonl"), rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
};
const logGateResult = (cfg: ResolvedConfig, taskId: string, seconds: number, extra: { exitCode?: number; budgetSeconds?: number } = {}) =>
  cfg.log.log("gate-result", { taskId, cmd: "make test", exitCode: extra.exitCode ?? 0, seconds, outFile: "o", ...extra });
const slowLines = (lines: string[]) => lines.filter((l) => l.includes("slow gate"));

test("a wave-done is followed by its slow-gate lines: a budget overrun at each wave that had one, a history flag once (#445)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-slow-gates-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  seedGateArchive(cfg, 60, 60, 60, 60, 60);
  const spawnRun: CampaignDeps["spawnRun"] = async (taskId) => {
    for (const s of [200, 200, 400]) logGateResult(cfg, taskId, s, { budgetSeconds: 300 });
    return 0;
  };
  let outcome: unknown;
  const lines = await withEnv({ VETINARI_JSON: undefined }, () =>
    captureLines(async () => {
      outcome = await campaign(cfg, [["101"], ["201"]], host, "slow", {}, gitFreeDeps(cfg, spawnRun));
    }),
  );
  assert.equal(outcome, "done", "a slow gate never changes the campaign's outcome");
  const done1 = lines.findIndex((l) => l.startsWith("✔ wave 1/2"));
  const done2 = lines.findIndex((l) => l.startsWith("✔ wave 2/2"));
  assert.deepEqual(lines.slice(done1 + 1, done1 + 3), [
    "🐢 slow gate `make test` — median 200s over 3 runs this campaign, up from 60s over 5 earlier runs",
    "🐢 slow gate `make test` — 1 of 3 runs this wave went over its 300s budget",
  ]);
  // Wave 2: the budget overrun again, the history flag not again.
  assert.deepEqual(slowLines(lines.slice(done2)), ["🐢 slow gate `make test` — 1 of 3 runs this wave went over its 300s budget"]);
  assert.equal(slowLines(lines).length, 3);
});

test("a wave that fails or parks prints its slow-gate lines beside the stop, not only a wave-done (#445)", async () => {
  for (const [exit, stopLine, expected] of [
    [1, "✖ campaign failed", "failed"],
    [2, "🅿 campaign parked", "parked"],
  ] as const) {
    const dir = mkdtempSync(join(tmpdir(), "vetinari-slow-gates-stop-"));
    const cfg = harnessCfg(dir);
    const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
    const spawnRun: CampaignDeps["spawnRun"] = async (taskId) => {
      // The gate hit its runner's timeout: red, and over budget.
      logGateResult(cfg, taskId, 601, { exitCode: 2, budgetSeconds: 300 });
      if (exit === 2) seedParkedRecord(cfg, taskId);
      return exit;
    };
    let outcome: unknown;
    const lines = await withEnv({ VETINARI_JSON: undefined }, () =>
      captureLines(async () => {
        outcome = await campaign(cfg, [["101"]], host, "slow", {}, gitFreeDeps(cfg, spawnRun));
      }),
    );
    assert.equal(outcome, expected, "the slow gate leaves the outcome as it was");
    const stop = lines.findIndex((l) => l.startsWith(stopLine));
    assert.ok(stop >= 0, `stop line printed:\n${lines.join("\n")}`);
    assert.deepEqual(slowLines(lines.slice(stop)), ["🐢 slow gate `make test` — 1 of 1 run this wave went over its 300s budget"]);
  }
});

test("a redrive of a campaign does not reprint a history flag an earlier settle already printed (#445)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-slow-gates-redrive-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  seedGateArchive(cfg, 60, 60, 60, 60, 60);
  // First run: wave 1's member is slow and parks, so the flag prints beside the park.
  const parking: CampaignDeps["spawnRun"] = async (taskId) => {
    for (const s of [200, 200, 200]) logGateResult(cfg, taskId, s);
    seedParkedRecord(cfg, taskId);
    return 2;
  };
  await withEnv({ VETINARI_JSON: undefined }, async () => {
    const first = await captureLines(() => campaign(cfg, [["101"]], host, "slow", {}, gitFreeDeps(cfg, parking)));
    assert.equal(slowLines(first).length, 1, `history flag printed once:\n${first.join("\n")}`);
    // The redrive — a new process on the same log — re-runs it, still slow, and it goes green.
    answerParked(cfg, "101", "go on");
    const green: CampaignDeps["spawnRun"] = async (taskId) => {
      logGateResult(cfg, taskId, 210);
      return 0;
    };
    const second = await captureLines(() => campaign(cfg, [], host, undefined, { resume: true }, gitFreeDeps(cfg, green)));
    assert.ok(
      second.some((l) => l.startsWith("✔ wave 1/1")),
      `the redrive settled the wave:\n${second.join("\n")}`,
    );
    assert.deepEqual(slowLines(second), [], "already printed at the park — not again");
  });
});

// Wave cost (#615): a wave-done prints the wave's time split, and the campaign's end prints the total
// merged-base gate time. A fake child logs its branch gate and green; a fake integrate logs what the
// real one would — the merges, the merged base's gate-results (no taskId), then the base-gate.
const integrateLoggingBaseGate =
  (cfg: ResolvedConfig, ...seconds: number[]): CampaignDeps["integrate"] =>
  async (_cfg, greens) => {
    if (!greens.length) return { merged: [], alreadyMerged: [], conflicts: [], mergeFailed: [] }; // nothing new merged: no base gate (merge.ts)
    for (const taskId of greens) cfg.log.log("merged", { taskId, branch: `agent/${taskId}` });
    for (const s of seconds) cfg.log.log("gate-result", { cmd: "make test", exitCode: 0, seconds: s, outFile: "o" });
    cfg.log.log("base-gate", { green: true });
    return { merged: greens, alreadyMerged: [], conflicts: [], mergeFailed: [] };
  };
const greenAfterGate: (cfg: ResolvedConfig) => CampaignDeps["spawnRun"] = (cfg) => async (taskId) => {
  logGateResult(cfg, taskId, 30);
  cfg.log.log("green", { taskId, branch: `agent/${taskId}`, commits: [] });
  return 0;
};
const costLines = (lines: string[]) => lines.filter((l) => /^wave \d+\/\d+: .* — agent /.test(l) || l.startsWith("⏱ base gates"));

test("each wave-done prints the wave's time split, and the campaign's end its merged-base gate total (#615)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-wave-cost-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  const deps = { ...gitFreeDeps(cfg, greenAfterGate(cfg)), integrate: integrateLoggingBaseGate(cfg, 52, 20) };
  const lines = await withEnv({ VETINARI_JSON: undefined }, () =>
    captureLines(() => campaign(cfg, [["101"], ["201"]], host, "cost", {}, deps)),
  );
  const split = /^wave (\d)\/2: \d+s — agent \d+s · branch gates 30s · integration \+ base gate \d+s · post-merge \d+s$/;
  const cost = costLines(lines);
  assert.equal(cost.length, 3, `two wave splits and one total:\n${lines.join("\n")}`);
  assert.match(cost[0], split);
  assert.ok(lines.indexOf(cost[0]) > lines.findIndex((l) => l.startsWith("✔ wave 1/2")), "the split follows its wave-done");
  assert.match(cost[1], split);
  assert.equal(cost[2], "⏱ base gates: 2m24s over 2 merged-base gates this campaign");
  assert.ok(lines.indexOf(cost[2]) > lines.findIndex((l) => l.startsWith("🏆")), "the total follows the completion line");
});

test("a campaign that fails or parks prints its merged-base gate total beside the stop line (#615)", async () => {
  for (const [exit, stopLine] of [
    [1, "✖ campaign failed"],
    [2, "🅿 campaign parked"],
  ] as const) {
    const dir = mkdtempSync(join(tmpdir(), "vetinari-wave-cost-stop-"));
    const cfg = harnessCfg(dir);
    const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
    // Wave 1 merges and gates its base; wave 2's member fails or parks.
    const spawnRun: CampaignDeps["spawnRun"] = async (taskId, start) => {
      if (taskId === "101") return greenAfterGate(cfg)(taskId, start);
      if (exit === 2) seedParkedRecord(cfg, taskId);
      return exit;
    };
    const deps = { ...gitFreeDeps(cfg, spawnRun), integrate: integrateLoggingBaseGate(cfg, 45) };
    const lines = await withEnv({ VETINARI_JSON: undefined }, () =>
      captureLines(() => campaign(cfg, [["101"], ["201"]], host, "cost", {}, deps)),
    );
    const stop = lines.findIndex((l) => l.startsWith(stopLine));
    assert.ok(stop >= 0, `stop line printed:\n${lines.join("\n")}`);
    assert.deepEqual(
      lines.slice(stop).filter((l) => l.startsWith("⏱ base gates")),
      ["⏱ base gates: 45s over 1 merged-base gate this campaign"],
    );
  }
});

test("under --json the wave splits and the merged-base gate total are silent (#615)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-wave-cost-json-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  const deps = { ...gitFreeDeps(cfg, greenAfterGate(cfg)), integrate: integrateLoggingBaseGate(cfg, 52) };
  const lines = await withEnv({ VETINARI_JSON: "1" }, () => captureLines(() => campaign(cfg, [["101"]], host, "cost", {}, deps)));
  assert.deepEqual(costLines(lines), []);
});

test("campaign under --json streams the raw event stream and suppresses the human lines (#299)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-report-json-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  const lines = await withEnv({ VETINARI_JSON: "1" }, () =>
    captureLines(() =>
      campaign(
        cfg,
        [["101"], ["201"]],
        host,
        "vocab",
        {},
        gitFreeDeps(cfg, async () => 0),
      ),
    ),
  );
  // Tooling reads clean JSONL: the campaign-start event is on stdout as a parseable line…
  const events = lines.flatMap((l) => {
    try {
      return [JSON.parse(l)];
    } catch {
      return [];
    }
  });
  assert.ok(
    events.some((e) => e.event === "campaign-start"),
    "raw events reach stdout under --json",
  );
  // …and none of the human report lines do.
  assert.ok(!lines.some((l) => l.includes("plan “vocab”")), "human plan line suppressed under --json");
  assert.ok(!lines.some((l) => l.includes("🏆")), "human completion line suppressed under --json");
});

test("campaign drives every wave with no Docker — the per-wave re-derive survives a faithful child spawn (#151/#150)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-campaign-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };

  // A faithful stand-in for a spawned child `run`: at startup it consults the real
  // leftover-archive gate honoring the child marker (isChild:true), exactly as
  // cli.mts does — the #150 surface — then reports green. Post-#150 the gate refuses
  // to archive a child, so the campaign's in-flight log survives and the wave-loop
  // re-derives every wave. Revert #150 and this child archives the log mid-wave-0,
  // stranding the plan — the regression class this pins.
  const childRun: CampaignDeps["spawnRun"] = async () => {
    if (shouldArchiveLeftover(cfg, { isChild: true })) archiveRun(cfg);
    return 0;
  };

  const ok = await silenceConsole(() => campaign(cfg, [["101"], ["102"], ["103"]], host, "harness", {}, gitFreeDeps(cfg, childRun)));

  assert.equal(ok, "done");
  const events = readEventLog(cfg);
  const waveStarts = events.filter((e): e is WaveStartEvent => e.event === "wave-start");
  // Every wave in the plan re-derived and ran, in order — the log was never stranded.
  assert.deepEqual(
    waveStarts.map((b) => b.index),
    [0, 1, 2],
  );
  assert.deepEqual(
    waveStarts.map((b) => b.tasks),
    [["101"], ["102"], ["103"]],
  );
  assert.ok(events.some((e) => e.event === "campaign-done"));
});

test("the harness has teeth — a child that archives the parent log (the #150 bug) strands the plan after wave 0", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-campaign-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };

  // The pre-#150 child: it archives the parent's live log (isChild:false through the
  // same gate), exactly the bug #150 fixed. The archive wipes the campaign's in-flight
  // log mid-wave-0, so the next wave's re-derive finds no plan and the loop stops.
  const archivingChild: CampaignDeps["spawnRun"] = async () => {
    if (shouldArchiveLeftover(cfg, { isChild: false })) archiveRun(cfg);
    return 0;
  };

  await silenceConsole(() => campaign(cfg, [["101"], ["102"], ["103"]], host, "harness", {}, gitFreeDeps(cfg, archivingChild)));

  // With the plan stranded, waves 1 and 2 never start — proof the harness would go
  // red against pre-#150 code, so the faithful-child test above genuinely pins it.
  const waveStarts = readEventLog(cfg).filter((e) => e.event === "wave-start");
  assert.ok(waveStarts.length < 3, `expected the archive to strand the plan, but ${waveStarts.length} waves ran`);
});

test("campaign stamps its name and titles once on campaign-start, names the completion, and names the operator notes (#174)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-campaign-named-"));
  const cfg = harnessCfg(dir);
  const titles: Record<string, string> = { "101": "cache eviction", "102": "warm the cache" };
  cfg.fetchTask = async (id) => JSON.stringify({ title: titles[String(id).replace(/^#/, "")] ?? "" });
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };

  const ok = await silenceConsole(() =>
    campaign(
      cfg,
      [["101", "102"]],
      host,
      "gateway work",
      {},
      gitFreeDeps(cfg, async () => 0),
    ),
  );
  assert.equal(ok, "done");

  const events = readEventLog(cfg);
  // The name and the id→title map are recorded once, on campaign-start (design §2.1); no wave event repeats them.
  const start = events.find((e): e is CampaignStartEvent => e.event === "campaign-start");
  assert.equal(start?.name, "gateway work");
  assert.deepEqual(start?.titles, titles);

  const done = events.find((e): e is CampaignDoneEvent => e.event === "campaign-done");
  assert.equal(done?.name, "gateway work");

  // The operator notes name the run too, so the Telegram feed isn't anonymous mid-campaign.
  const outbox = listOutbox(cfg);
  assert.ok(outbox.find((m) => m.event === "wave-start")?.text.includes("gateway work"));
  assert.ok(outbox.find((m) => m.event === "wave-done")?.text.includes("gateway work"));
});

test("campaign records the plan's waived files on campaign-start, and omits the field when none were waived", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-campaign-waived-"));
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  const startOf = async (cfg: ReturnType<typeof harnessCfg>, opts: { waived?: Record<string, number> }) => {
    await silenceConsole(() =>
      campaign(
        cfg,
        [["101", "102"]],
        host,
        undefined,
        opts,
        gitFreeDeps(cfg, async () => 0),
      ),
    );
    return readEventLog(cfg).find((e): e is CampaignStartEvent => e.event === "campaign-start");
  };

  const waived = await startOf(harnessCfg(join(dir, "waived")), { waived: { "DESIGN.md": 2 } });
  assert.deepEqual(waived?.waived, { "DESIGN.md": 2 });

  const plain = await startOf(harnessCfg(join(dir, "plain")), {});
  assert.ok(plain && !("waived" in plain), "no waived field when nothing was waived");
});

test("campaign records each scheduled ticket's file keys on campaign-start, and omits the field without them (#658)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-campaign-filekeys-"));
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  const startOf = async (cfg: ReturnType<typeof harnessCfg>, opts: { fileKeys?: Record<string, string[]> }) => {
    await silenceConsole(() =>
      campaign(
        cfg,
        [["101", "102"]],
        host,
        undefined,
        opts,
        gitFreeDeps(cfg, async () => 0),
      ),
    );
    return readEventLog(cfg).find((e): e is CampaignStartEvent => e.event === "campaign-start");
  };

  const keyed = await startOf(harnessCfg(join(dir, "keyed")), { fileKeys: { "101": ["src/a.ts"], "102": ["src/b.ts"] } });
  assert.deepEqual(keyed?.fileKeys, { "101": ["src/a.ts"], "102": ["src/b.ts"] });

  const plain = await startOf(harnessCfg(join(dir, "plain")), {});
  assert.ok(plain && !("fileKeys" in plain), "no fileKeys field when the plan resolved none");
});

test("campaign writes no festive-name offset on campaign-start — the name is derived at render, never reserved on a host cursor (#193)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-campaign-festive-"));
  const cfg = harnessCfg(dir);
  // One shared host cursor across both campaigns (same configDir) — nothing should consume it.
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };

  await silenceConsole(() =>
    campaign(
      cfg,
      [["101"], ["102"], ["103"]],
      host,
      "first",
      {},
      gitFreeDeps(cfg, async () => 0),
    ),
  );
  const firstStart = readEventLog(cfg).find((e): e is CampaignStartEvent => e.event === "campaign-start");
  // No presentation state is written: the festive wave name is derived at render from this
  // event's timestamp, so campaign-start carries no reserved offset.
  assert.equal((firstStart as { festiveOffset?: number } | undefined)?.festiveOffset, undefined);

  // A second campaign in the same project/host writes no offset either — nothing was reserved,
  // so nothing was consumed off the host cursor.
  const cfg2 = harnessCfg(join(dir, "run2"));
  await silenceConsole(() =>
    campaign(
      cfg2,
      [["201"]],
      host,
      "second",
      {},
      gitFreeDeps(cfg2, async () => 0),
    ),
  );
  const secondStart = readEventLog(cfg2).find((e): e is CampaignStartEvent => e.event === "campaign-start");
  assert.equal((secondStart as { festiveOffset?: number } | undefined)?.festiveOffset, undefined);
});

test("campaign --resume recovers the run's name from the log, not the ignored param (#174)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-campaign-resume-named-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };

  // Seed a paused campaign: wave 0 (101) already banked green, wave 1 (102) still to run.
  cfg.log.log("campaign-start", {
    waves: [["101"], ["102"]],
    slots: 4,
    name: "seeded run",
    titles: { "101": "cache eviction", "102": "warm the cache" },
  });
  cfg.log.log("green", { taskId: "101", branch: "agent/101", commits: ["abc"] });

  const ok = await silenceConsole(() =>
    campaign(
      cfg,
      [],
      host,
      "ignored param",
      { resume: true },
      gitFreeDeps(cfg, async () => 0),
    ),
  );
  assert.equal(ok, "done");

  // The redrive re-entered wave 1 and ran 102 (read off the wave-start it re-logged).
  const resumed = readEventLog(cfg).find((e): e is WaveStartEvent => e.event === "wave-start" && e.index === 1);
  assert.deepEqual(resumed?.tasks, ["102"]);

  // The run's name is recovered from campaign-start (design §2.1), never the ignored param: it
  // rides the completion event and every operator note.
  const done = readEventLog(cfg).find((e): e is CampaignDoneEvent => e.event === "campaign-done");
  assert.equal(done?.name, "seeded run");
  const note = listOutbox(cfg).find((m) => m.event === "wave-start");
  assert.ok(note?.text.includes("seeded run"), "the note carries the seeded name");
  assert.ok(!note?.text.includes("ignored param"), "never the ignored --name param");
});

// A CampaignDeps that records which task ids it spawns, which green sets it is asked to
// integrate, and the `regate` flag each integration was handed — so a redrive test can prove
// work was landed rather than re-run, and whether the wave was re-gated.
const recordingDeps = (
  cfg: ResolvedConfig,
  spawned: string[],
  integrated: string[][],
  {
    spawnRun = async (id) => {
      spawned.push(id);
      return 0;
    },
    regates = [],
  }: { spawnRun?: CampaignDeps["spawnRun"]; regates?: (boolean | undefined)[] } = {},
): CampaignDeps => ({
  spawnRun: async (id, start) => spawnRun(id, start),
  integrate: async (_cfg, greens, _deps, _index, opts) => {
    integrated.push(greens);
    regates.push(opts?.regate);
    return { merged: greens, alreadyMerged: [], conflicts: [], mergeFailed: [] };
  },
  collectChangelog: () => ({ collected: [], committed: false }),
  currentBranch: () => cfg.baseBranch,
  grace: async () => {},
});

// Seed a wave-0 park: 101 merged green, 102 parked — with no `wave-done`, so the wave never
// closed. The base state every redrive-reconciliation test starts from. `reason` is required so
// a legacy park is never seeded by accident: `"question"` is what a real question park logs,
// while an explicit `undefined` writes a reason-less `campaign-parked`, which reads as a legacy
// (red-base) wave-park.
const seedParkedWave = (cfg: ResolvedConfig, reason: "question" | undefined) => {
  cfg.log.log("campaign-start", { waves: [["101", "102"]], slots: 4 });
  cfg.log.log("wave-start", { index: 0, tasks: ["101", "102"] });
  cfg.log.log("green", { taskId: "101", branch: "agent/101", commits: ["a"] });
  cfg.log.log("parked", { taskId: "102", reason: "question" });
  cfg.log.log("campaign-parked", { index: 0, ...(reason ? { reason } : {}), detail: "parked, awaiting a human: 102" });
};

test("redrive re-enters the parked wave and integrates a green-but-unmerged member without respawning it (design §7)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-redrive-green-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  seedParkedWave(cfg, "question");
  // The answer landed: 102 ran to green (its record cleared, a `green` logged) — so both
  // members are `completed`, but the wave still never closed.
  cfg.log.log("green", { taskId: "102", branch: "agent/102", commits: ["b"] });

  const spawned: string[] = [];
  const integrated: string[][] = [];
  const regates: (boolean | undefined)[] = [];
  const ok = await silenceConsole(() =>
    campaign(cfg, [], host, undefined, { resume: true }, recordingDeps(cfg, spawned, integrated, { regates })),
  );

  assert.equal(ok, "done");
  assert.deepEqual(spawned, [], "no member of the parked wave was respawned");
  assert.deepEqual(integrated, [["101", "102"]], "both greens were handed to integration to land");
  assert.deepEqual(regates, [false], "a question park is not re-gated");
  assert.ok(
    readEventLog(cfg).some((e) => e.event === "wave-done"),
    "the reconciled wave closed",
  );
});

test("the redrive event carries fromWave, landed, and skipped (design §2.1, §7, #314)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-redrive-counts-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  seedParkedWave(cfg, "question");
  cfg.log.log("green", { taskId: "102", branch: "agent/102", commits: ["b"] }); // both completed

  // Integration lands 102 (freshly merged) and recognises 101 as already banked (skipped).
  const regates: (boolean | undefined)[] = [];
  const deps: CampaignDeps = {
    spawnRun: async () => 0,
    integrate: async (_cfg, greens, _deps, _index, opts) => {
      regates.push(opts?.regate);
      return {
        merged: greens.filter((g) => g !== "101"),
        alreadyMerged: greens.filter((g) => g === "101"),
        conflicts: [],
        mergeFailed: [],
      };
    },
    collectChangelog: () => ({ collected: [], committed: false }),
    currentBranch: () => cfg.baseBranch,
    grace: async () => {},
  };

  const ok = await silenceConsole(() => campaign(cfg, [], host, undefined, { resume: true }, deps));
  assert.equal(ok, "done");
  assert.deepEqual(regates, [false], "a question park is not re-gated");
  const redrive = readEventLog(cfg).find((e) => e.event === "redrive") as any;
  assert.equal(redrive.fromWave, 0, "the wave the redrive re-entered");
  assert.equal(redrive.landed, 1, "102 was freshly landed");
  assert.equal(redrive.skipped, 1, "101 was already banked and skipped");
});

// Seed a wave-0 red-base park: 101 and 102 went green and merged, then the merged base gated
// red — the greens stay on the base and the wave parks with no `wave-done`.
const seedRedBaseParkedWave = (cfg: ResolvedConfig) => {
  cfg.log.log("campaign-start", { waves: [["101", "102"]], slots: 4 });
  cfg.log.log("wave-start", { index: 0, tasks: ["101", "102"] });
  for (const id of ["101", "102"]) {
    cfg.log.log("green", { taskId: id, branch: `agent/${id}`, commits: [id] });
    cfg.log.log("merged", { taskId: id, branch: `agent/${id}` });
  }
  cfg.log.log("campaign-parked", { index: 0, reason: "red-base", detail: "GATE FAILED" });
};

// A CampaignDeps whose integrate stub records the `regate` flag it was handed and returns `result`.
const regateDeps = (
  cfg: ResolvedConfig,
  result: Awaited<ReturnType<CampaignDeps["integrate"]>>,
  regates: (boolean | undefined)[],
): CampaignDeps => ({
  spawnRun: async () => 0,
  integrate: async (_cfg, _greens, _deps, _index, opts) => {
    regates.push(opts?.regate);
    return result;
  },
  collectChangelog: () => ({ collected: [], committed: false }),
  currentBranch: () => cfg.baseBranch,
  grace: async () => {},
});

test("a green re-gate of a red-base wave fires onIssueMerged for every member already merged onto the base (#420)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-regate-green-"));
  const seen: string[] = [];
  const cfg = { ...harnessCfg(dir), onIssueMerged: (id: string) => void seen.push(id) };
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  seedRedBaseParkedWave(cfg);

  const regates: (boolean | undefined)[] = [];
  const deps = regateDeps(cfg, { merged: [], alreadyMerged: ["101", "102"], conflicts: [], mergeFailed: [] }, regates);
  await silenceConsole(() => campaign(cfg, [], host, undefined, { resume: true }, deps));

  assert.deepEqual(regates, [true], "the red-base wave was re-entered with regate set");
  assert.deepEqual(seen.sort(), ["101", "102"], "both members merged before the park got the merged hook, once each");
});

test("a re-gate of a red-base wave that is still red fires onIssueMerged for no one (#420)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-regate-red-"));
  const seen: string[] = [];
  const cfg = { ...harnessCfg(dir), onIssueMerged: (id: string) => void seen.push(id) };
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  seedRedBaseParkedWave(cfg);

  const regates: (boolean | undefined)[] = [];
  const deps = regateDeps(
    cfg,
    { merged: [], alreadyMerged: ["101", "102"], conflicts: [], mergeFailed: [], parked: { reason: "red-base", detail: "GATE FAILED" } },
    regates,
  );
  await silenceConsole(() => campaign(cfg, [], host, undefined, { resume: true }, deps));

  assert.deepEqual(regates, [true], "the red-base wave was re-entered with regate set");
  assert.deepEqual(seen, [], "a base still red verifies nothing — no member is relabelled");
});

test("a redrive of a non-red-base park relabels only the freshly merged members, not those already on the base (#420)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-redrive-question-hook-"));
  const seen: string[] = [];
  const cfg = { ...harnessCfg(dir), onIssueMerged: (id: string) => void seen.push(id) };
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  seedParkedWave(cfg, "question");
  cfg.log.log("green", { taskId: "102", branch: "agent/102", commits: ["b"] }); // the answer landed

  const regates: (boolean | undefined)[] = [];
  const deps = regateDeps(cfg, { merged: ["102"], alreadyMerged: ["101"], conflicts: [], mergeFailed: [] }, regates);
  await silenceConsole(() => campaign(cfg, [], host, undefined, { resume: true }, deps));

  assert.deepEqual(regates, [false], "a question park is not re-gated");
  assert.deepEqual(seen, ["102"], "only the freshly merged member got the merged hook");
});

// Seed a crash mid-integration: 101 went green and merged, then the process died before the
// merged-base gate logged — no `base-gate`, no stop marker.
const seedCrashBeforeBaseGate = (cfg: ResolvedConfig) => {
  cfg.log.log("campaign-start", { waves: [["101"]], slots: 4 });
  cfg.log.log("wave-start", { index: 0, tasks: ["101"] });
  cfg.log.log("green", { taskId: "101", branch: "agent/101", commits: ["a"] });
  cfg.log.log("merged", { taskId: "101", branch: "agent/101" });
};

const REGATE_LINE = "wave 1/1: re-gating — its merges were never gated (the campaign died before its base gate)";

test("a redrive after a crash between a wave's merges and its base gate re-gates the merged base, saying so (design §7)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-redrive-ungated-"));
  const seen: string[] = [];
  const cfg = { ...harnessCfg(dir), onIssueMerged: (id: string) => void seen.push(id) };
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  seedCrashBeforeBaseGate(cfg);

  const regates: (boolean | undefined)[] = [];
  const deps = regateDeps(cfg, { merged: [], alreadyMerged: ["101"], conflicts: [], mergeFailed: [] }, regates);
  const lines = await captureLines(() => campaign(cfg, [], host, undefined, { resume: true }, deps));

  assert.deepEqual(regates, [true], "the ungated merge forces the merged-base gate");
  assert.ok(lines.includes(REGATE_LINE), `the re-gate is announced:\n${lines.join("\n")}`);
  assert.deepEqual(seen, ["101"], "the member the crash cut off from its merged hook gets it on the green re-gate");
});

test("a redrive of a question park prints no re-gate line (design §7)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-redrive-question-noregate-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  seedParkedWave(cfg, "question");
  cfg.log.log("green", { taskId: "102", branch: "agent/102", commits: ["b"] });

  const regates: (boolean | undefined)[] = [];
  const deps = regateDeps(cfg, { merged: ["102"], alreadyMerged: ["101"], conflicts: [], mergeFailed: [] }, regates);
  const lines = await captureLines(() => campaign(cfg, [], host, undefined, { resume: true }, deps));

  assert.deepEqual(regates, [false]);
  assert.ok(!lines.some((l) => l.includes("re-gating")), "no re-gate line for a question park");
});

test("a redrive of a legacy wave park — a campaign-parked with no reason — re-gates the wave", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-redrive-legacy-park-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  seedParkedWave(cfg, undefined); // a log written before `campaign-parked` carried a reason
  cfg.log.log("green", { taskId: "102", branch: "agent/102", commits: ["b"] });

  const regates: (boolean | undefined)[] = [];
  const deps = regateDeps(cfg, { merged: ["102"], alreadyMerged: ["101"], conflicts: [], mergeFailed: [] }, regates);
  const ok = await silenceConsole(() => campaign(cfg, [], host, undefined, { resume: true }, deps));

  assert.equal(ok, "done");
  assert.deepEqual(regates, [true], "a reason-less park reads as red-base, so the redrive re-gates");
});

test("resolve reads only the wave's members — a stray parked record for a non-member never holds the wave (design §5 step 5, #314)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-nonmember-park-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  // A parked record on disk for #999 — an issue NOT in this campaign (a prune removed it, or
  // another process left it). Every member of the wave goes green.
  seedParkedRecord(cfg, "999");

  const ok = await silenceConsole(() =>
    campaign(
      cfg,
      [["101", "102"]],
      host,
      "harness",
      {},
      gitFreeDeps(cfg, async () => 0),
    ),
  );

  assert.equal(ok, "done", "the stray non-member parked record never held the wave");
  assert.ok(
    readEventLog(cfg).some((e) => e.event === "wave-done"),
    "the wave closed",
  );
  assert.ok(
    readEventLog(cfg).some((e) => e.event === "campaign-done"),
    "the campaign finished",
  );
});

test("redrive re-runs a parked member whose parked record is gone (a crash, no record), and lands the rest", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-redrive-norecord-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  seedParkedWave(cfg, "question");
  // 102 is parked in the log but has NO on-disk record — a crash-shaped member, re-run on its branch.

  const spawned: string[] = [];
  const integrated: string[][] = [];
  const regates: (boolean | undefined)[] = [];
  const ok = await silenceConsole(() =>
    campaign(cfg, [], host, undefined, { resume: true }, recordingDeps(cfg, spawned, integrated, { regates })),
  );

  assert.equal(ok, "done");
  assert.deepEqual(spawned, ["102"], "the recordless park re-ran — 101 was banked, not respawned");
  assert.deepEqual(regates, [false], "a question park is not re-gated");
});

test("redrive refuses a torn parked record before spawning anything, naming the record (#574)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-redrive-torn-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  seedParkedWave(cfg, "question");
  // 102's record survived a power loss as zero bytes — a torn write, not a missing record.
  mkdirSync(cfg.parkedDir, { recursive: true });
  const record = join(cfg.parkedDir, "102.json");
  writeFileSync(record, "");

  const spawned: string[] = [];
  const spawnRun: CampaignDeps["spawnRun"] = async (id) => {
    spawned.push(id);
    return 0;
  };
  await assert.rejects(
    silenceConsole(() => campaign(cfg, [], host, undefined, { resume: true }, gitFreeDeps(cfg, spawnRun))),
    (e: unknown) => e instanceof Refusal && e.message.includes(record),
  );
  assert.deepEqual(spawned, [], "nothing spawned before the refusal");
});

// Seed a wave-0 crash for 102 that recorded a session before the process died: 101 merged green,
// 102 spawned and finished a turn (session on the log) then the campaign process vanished. A crash
// kills the process before it can write anything, so the log carries no `campaign-parked` — the
// redrive finds wave 0 as the first unclosed wave and reads 102 as still running.
const seedCrashWithSession = (cfg: ResolvedConfig) => {
  cfg.log.log("campaign-start", { waves: [["101", "102"]], slots: 4 });
  cfg.log.log("wave-start", { index: 0, tasks: ["101", "102"] });
  cfg.log.log("green", { taskId: "101", branch: "agent/101", commits: ["a"] });
  cfg.log.log("spawn", { taskId: "102", running: 1, left: 0 });
  cfg.log.log("turn", { taskId: "102", turn: 0, sessionId: "sess-102", summary: "" });
};

// A recordingDeps whose spawnRun captures the resume session each spawn was handed, whose
// integrate stub records the `regate` flag it was handed, and whose branch-commits probe is
// stubbed (no real git in the harness).
const resumeCapturingDeps = (
  cfg: ResolvedConfig,
  spawns: { id: string; resume?: string }[],
  regates: (boolean | undefined)[],
  branchHasCommits: (cfg: ResolvedConfig, id: string) => boolean,
): CampaignDeps => ({
  spawnRun: async (id, start) => {
    spawns.push({ id, resume: start.kind === "fresh" ? undefined : start.session });
    return 0;
  },
  integrate: async (_cfg, greens, _deps, _index, opts) => {
    regates.push(opts?.regate);
    return { merged: greens, alreadyMerged: [], conflicts: [], mergeFailed: [] };
  },
  collectChangelog: () => ({ collected: [], committed: false }),
  currentBranch: () => cfg.baseBranch,
  grace: async () => {},
  branchHasCommits,
});

test("redrive resumes a crashed member's session when the provider is resumable and the branch has commits (design §7)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-redrive-resume-"));
  const cfg = harnessCfg(dir); // no agent → claude, resumable
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  seedCrashWithSession(cfg);

  const spawns: { id: string; resume?: string }[] = [];
  const regates: (boolean | undefined)[] = [];
  const ok = await silenceConsole(() =>
    campaign(
      cfg,
      [],
      host,
      undefined,
      { resume: true },
      resumeCapturingDeps(cfg, spawns, regates, () => true),
    ),
  );

  assert.equal(ok, "done");
  assert.deepEqual(spawns, [{ id: "102", resume: "sess-102" }], "the crash re-ran resuming its recorded session");
  assert.deepEqual(regates, [false], "a crash redrive integrates without re-gating");
});

test("redrive runs a crashed member fresh when its branch has no commits (design §7)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-redrive-nocommits-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  seedCrashWithSession(cfg);

  const spawns: { id: string; resume?: string }[] = [];
  const regates: (boolean | undefined)[] = [];
  const ok = await silenceConsole(() =>
    campaign(
      cfg,
      [],
      host,
      undefined,
      { resume: true },
      resumeCapturingDeps(cfg, spawns, regates, () => false),
    ),
  );

  assert.equal(ok, "done");
  assert.deepEqual(spawns, [{ id: "102", resume: undefined }], "no commits on the branch → a fresh run, no session resumed");
  assert.deepEqual(regates, [false], "a crash redrive integrates without re-gating");
});

test("redrive runs a crashed member fresh when the provider is non-resumable, even with commits (design §7)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-redrive-nonresumable-"));
  const cfg = harnessCfg(dir);
  (cfg as { agent?: unknown }).agent = { provider: "cursor" }; // non-resumable
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  seedCrashWithSession(cfg);

  const spawns: { id: string; resume?: string }[] = [];
  const regates: (boolean | undefined)[] = [];
  const ok = await silenceConsole(() =>
    campaign(
      cfg,
      [],
      host,
      undefined,
      { resume: true },
      resumeCapturingDeps(cfg, spawns, regates, () => true),
    ),
  );

  assert.equal(ok, "done");
  assert.deepEqual(spawns, [{ id: "102", resume: undefined }], "a non-resumable provider carries no session across a crash → a fresh run");
  assert.deepEqual(regates, [false], "a crash redrive integrates without re-gating");
});

test("redrive re-runs a parked member whose record is ANSWERED, consuming the answer, and lands the rest (design §5 step 3, §7)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-redrive-answered-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  seedParkedWave(cfg, "question");
  // 102's parked record is on disk WITH a delivered answer — the re-admit signal. Its record
  // is present but answered, so it re-runs (a plain un-answered record would hold the wave).
  seedParkedRecord(cfg, "102");
  answerParked(cfg, "102", "use approach A");

  const spawned: string[] = [];
  const integrated: string[][] = [];
  // The re-admitted run models the real child consuming the answered record: it clears it.
  const spawnRun: CampaignDeps["spawnRun"] = async (id) => {
    spawned.push(id);
    clearParked(cfg, id);
    return 0;
  };
  const regates: (boolean | undefined)[] = [];
  const ok = await silenceConsole(() =>
    campaign(cfg, [], host, undefined, { resume: true }, recordingDeps(cfg, spawned, integrated, { spawnRun, regates })),
  );

  assert.equal(ok, "done");
  assert.deepEqual(spawned, ["102"], "only the answered park re-ran — 101 was banked, not respawned");
  assert.equal(hasParked(cfg, "102"), false, "the answered record was consumed by the re-run");
  assert.deepEqual(regates, [false], "a question park is not re-gated");
});

test("redrive does not spawn a parked member whose record remains; the wave parks again", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-redrive-unanswered-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  seedParkedWave(cfg, "question");
  // 102's parked record is still on disk — no answer landed.
  mkdirSync(cfg.parkedDir, { recursive: true });
  writeFileSync(
    join(cfg.parkedDir, "102.json"),
    JSON.stringify({ taskId: "102", reason: "question", branch: "agent/102", question: "?", parkedAt: "2026-08-30T00:00:00Z" }),
  );

  const spawned: string[] = [];
  const integrated: string[][] = [];
  const regates: (boolean | undefined)[] = [];
  const ok = await silenceConsole(() =>
    campaign(cfg, [], host, undefined, { resume: true }, recordingDeps(cfg, spawned, integrated, { regates })),
  );

  assert.equal(ok, "parked", "the unresolved park re-parks the wave and stops the campaign");
  assert.deepEqual(spawned, [], "the still-parked member was not respawned");
  assert.deepEqual(regates, [false], "a question park is not re-gated");
  // A fresh campaign-park was recorded on the redrive (the second one in the log).
  assert.equal(readEventLog(cfg).filter((e) => e.event === "campaign-parked").length, 2, "the redrive re-parked the wave");
});

test("redrive resumes at the parked wave, not past it — a closed earlier wave is skipped", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-redrive-index-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  // Wave 0 closed (wave-done), wave 1 parked (102 parked, record present), wave 2 unrun.
  cfg.log.log("campaign-start", { waves: [["101"], ["102"], ["103"]], slots: 4 });
  cfg.log.log("wave-start", { index: 0, tasks: ["101"] });
  cfg.log.log("green", { taskId: "101", branch: "agent/101", commits: ["a"] });
  cfg.log.log("wave-done", { index: 0, merged: ["101"] });
  cfg.log.log("wave-start", { index: 1, tasks: ["102"] });
  cfg.log.log("parked", { taskId: "102", reason: "question" });
  cfg.log.log("campaign-parked", { index: 1, reason: "question", detail: "parked, awaiting a human: 102" });
  mkdirSync(cfg.parkedDir, { recursive: true });
  writeFileSync(
    join(cfg.parkedDir, "102.json"),
    JSON.stringify({ taskId: "102", reason: "question", branch: "agent/102", question: "?", parkedAt: "2026-08-30T00:00:00Z" }),
  );

  const spawned: string[] = [];
  const integrated: string[][] = [];
  const regates: (boolean | undefined)[] = [];
  const ok = await silenceConsole(() =>
    campaign(cfg, [], host, undefined, { resume: true }, recordingDeps(cfg, spawned, integrated, { regates })),
  );

  assert.equal(ok, "parked", "the parked wave 1 stops the redrive again");
  assert.deepEqual(spawned, [], "neither the closed wave 0 nor the still-parked wave 1 respawned");
  assert.deepEqual(regates, [false], "a question park is not re-gated");
  // The redrive re-entered wave 1 (its wave-start re-logged), never stepping to wave 2.
  const waveStarts = readEventLog(cfg)
    .filter((e): e is WaveStartEvent => e.event === "wave-start")
    .map((b) => b.index);
  assert.ok(waveStarts.includes(1), "the redrive re-entered the parked wave 1");
  assert.ok(!waveStarts.includes(2), "the redrive never started wave 2 past the unresolved park");
});

test("redrive stops as failed again on a failed member, but re-runs it under --override", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-redrive-failed-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  const seedFailedWave = () => {
    cfg.log.log("campaign-start", { waves: [["101", "102"]], slots: 4 });
    cfg.log.log("wave-start", { index: 0, tasks: ["101", "102"] });
    cfg.log.log("green", { taskId: "101", branch: "agent/101", commits: ["a"] });
    cfg.log.log("failed", { taskId: "102", detail: "error(1)" });
    cfg.log.log("campaign-failed", { index: 0, detail: "102 failed" });
  };
  seedFailedWave();

  // No override: the failed member holds the wave and the campaign stops as failed again.
  const spawned: string[] = [];
  const integrated: string[][] = [];
  const stopped = await silenceConsole(() => campaign(cfg, [], host, undefined, { resume: true }, recordingDeps(cfg, spawned, integrated)));
  assert.equal(stopped, "failed", "the failed member stops the redrive as failed");
  assert.deepEqual(spawned, [], "a failed member is not silently re-run without an override");

  // With --override: the operator chose to re-run the failed member.
  const spawned2: string[] = [];
  const integrated2: string[][] = [];
  const ok = await silenceConsole(() =>
    campaign(cfg, [], host, undefined, { resume: true, override: true }, recordingDeps(cfg, spawned2, integrated2)),
  );
  assert.equal(ok, "done", "the overridden failed member re-ran to green and the wave closed");
  assert.deepEqual(spawned2, ["102"], "only the failed member re-ran; 101 stayed banked");
});

test("redrive --override re-runs a failed member that holds an answered record, leaving the answer for the child to consume", async () => {
  // An `answer` to a member whose last outcome is `failed` only delivers (the plain redrive would
  // refuse it): the override re-runs it, and the child's run loop consumes the answered record.
  const dir = mkdtempSync(join(tmpdir(), "vetinari-redrive-failed-answered-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  cfg.log.log("campaign-start", { waves: [["102"]], slots: 4 });
  cfg.log.log("wave-start", { index: 0, tasks: ["102"] });
  cfg.log.log("parked", { taskId: "102", reason: "question" });
  cfg.log.log("failed", { taskId: "102", detail: "error(1)" });
  cfg.log.log("campaign-failed", { index: 0, detail: "102 failed" });
  writeParkedRecord(cfg, { taskId: "102", reason: "question", branch: "agent/102", question: "which way?" });
  answerParked(cfg, "102", "the left one");

  const spawned: string[] = [];
  const answeredAtSpawn: boolean[] = [];
  const spawnRun: CampaignDeps["spawnRun"] = async (id) => {
    spawned.push(id);
    answeredAtSpawn.push(isAnswered(cfg, id));
    return 0;
  };
  const ok = await silenceConsole(() =>
    campaign(cfg, [], host, undefined, { resume: true, override: true }, recordingDeps(cfg, spawned, [], { spawnRun })),
  );
  assert.equal(ok, "done");
  assert.deepEqual(spawned, ["102"], "the failed member re-runs under --override");
  assert.deepEqual(answeredAtSpawn, [true], "the answered record survives to the child, which consumes it");
});

test("a graft appended mid-wave lands in a future wave; the loop re-derives and runs it (#166)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-campaign-graft-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };

  const spawned: string[] = [];
  // While wave 0 (task 101) runs, graft 301 onto the campaign. The wave-loop
  // re-derives its plan from the log each boundary, so 301 must appear in a later
  // wave — the in-flight wave 0 is never disturbed.
  const childRun: CampaignDeps["spawnRun"] = async (taskId) => {
    spawned.push(taskId);
    if (taskId === "101") {
      cfg.log.log("graft", { ids: ["301"], blockedBy: {}, fileKeys: {} });
    }
    return 0;
  };

  const ok = await silenceConsole(() => campaign(cfg, [["101"], ["201"]], host, "harness", {}, gitFreeDeps(cfg, childRun)));

  assert.equal(ok, "done");
  const waveStarts = readEventLog(cfg)
    .filter((e): e is WaveStartEvent => e.event === "wave-start")
    .map((b) => b.tasks);
  // Wave 0 ran 101 alone (untouched by the graft); 301 landed in a later wave and ran.
  assert.deepEqual(waveStarts[0], ["101"]);
  assert.ok(waveStarts.slice(1).flat().includes("301"), "grafted 301 ran in a later wave");
  assert.ok(spawned.includes("301"), "the loop actually spawned the grafted issue");
});

test("a replan appended mid-wave rewrites the unstarted waves; the loop runs the new plan at the next boundary (#614)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-campaign-replan-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };

  // While wave 0 (101) runs, a re-plan puts 201 and 202 — two waves at launch — side by side.
  const childRun: CampaignDeps["spawnRun"] = async (taskId) => {
    if (taskId === "101") cfg.log.log("replan", { waves: [["201", "202"]], was: 2 });
    return 0;
  };

  const ok = await silenceConsole(() => campaign(cfg, [["101"], ["201"], ["202"]], host, "harness", {}, gitFreeDeps(cfg, childRun)));

  assert.equal(ok, "done");
  const waveStarts = readEventLog(cfg)
    .filter((e): e is WaveStartEvent => e.event === "wave-start")
    .map((b) => b.tasks);
  assert.deepEqual(waveStarts, [["101"], ["201", "202"]]);
});

test("a replan logged on a stopped campaign is what the next redrive runs (#614)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-redrive-replan-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  cfg.log.log("campaign-start", { waves: [["101"], ["201"], ["202"]], slots: 4 });
  cfg.log.log("wave-start", { index: 0, tasks: ["101"] });
  cfg.log.log("wave-done", { index: 0, merged: ["101"] });
  // A graceful stop parked the campaign before wave 1; a re-plan rewrote the waves it named.
  cfg.log.log("campaign-parked", { index: 1, reason: "stopped", detail: "stopped by an operator" });
  cfg.log.log("replan", { waves: [["202", "201"]], was: 2 });

  const spawned: string[] = [];
  const ok = await silenceConsole(() =>
    campaign(
      cfg,
      [],
      host,
      undefined,
      { resume: true },
      gitFreeDeps(cfg, async (id) => (spawned.push(id), 0)),
    ),
  );

  assert.equal(ok, "done");
  const waveStarts = readEventLog(cfg)
    .filter((e): e is WaveStartEvent => e.event === "wave-start")
    .map((b) => b.tasks);
  assert.deepEqual(waveStarts.slice(1), [["202", "201"]]);
  assert.deepEqual(spawned.sort(), ["201", "202"]);
});

test("Gate 1 (ADR 0017): a per-issue park drains its wave, merges the greens, then wave-parks — no next wave starts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-campaign-park-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };

  // Wave 0: 101 goes green, 102 parks (exit 2 → outcome "parked"). The wave drains —
  // 101 still merges under Gate 2 — and then escalates to a wave-park.
  const spawned: string[] = [];
  const childRun: CampaignDeps["spawnRun"] = async (taskId) => {
    spawned.push(taskId);
    return taskId === "102" ? 2 : 0;
  };

  const ok = await silenceConsole(() => campaign(cfg, [["101", "102"], ["201"]], host, "harness", {}, gitFreeDeps(cfg, childRun)));

  // The wave wave-parks, so the campaign returns false and never runs the next wave.
  assert.equal(ok, "parked");
  assert.ok(!spawned.includes("201"), "the succeeding wave's issue never spawned");

  const events = readEventLog(cfg);
  const waveStarts = events.filter((e): e is WaveStartEvent => e.event === "wave-start");
  assert.deepEqual(
    waveStarts.map((b) => b.index),
    [0],
    "only wave 0 ran — no succeeding wave started",
  );

  // The wave parked at index 0, the in-flight parked wave.
  const parked = events.filter((e): e is CampaignParkedEvent => e.event === "campaign-parked");
  assert.equal(parked.length, 1, "exactly one campaign-parked event — the existing state, reused");
  assert.equal(parked[0].index, 0, "the parked wave's index is recorded");

  // …and the operator notice went out on the same wave-park channel, naming the green kept merged.
  const notice = listOutbox(cfg).find((r) => r.event === "campaign-parked");
  assert.ok(notice, "a campaignParkedNotice was enqueued for the operator");
  assert.equal(notice?.category, "failure");
  assert.ok(notice?.text.includes("101"), "the green stayed merged on the base");
  // It names the member awaiting a human — not the red-base wording (the base gated green).
  assert.ok(notice?.text.includes("#102"), "the parked member is named");
  assert.ok(!/gated red/i.test(notice?.text ?? ""), `member park told as a red base: ${notice?.text}`);

  // No wave-done closed the wave — it stays the in-flight parked wave, not a completed one.
  assert.ok(!events.some((e) => e.event === "wave-done"), "the parked wave is not logged done");
});

test("Gate 1: a parked record survives the wave boundary — the boundary clears nothing (design §2.5)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-campaign-park-rec-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };

  // Seed the parked record a parking child would have written — the stubbed spawnRun
  // only returns the exit code, so we place the record the wave boundary must leave alone.
  const parkedRecord = join(cfg.parkedDir, "102.json");
  mkdirSync(cfg.parkedDir, { recursive: true });
  writeFileSync(parkedRecord, JSON.stringify({ taskId: "102", reason: "question", sessionId: "s1" }));

  const childRun: CampaignDeps["spawnRun"] = async (taskId) => (taskId === "102" ? 2 : 0);

  await silenceConsole(() => campaign(cfg, [["101", "102"]], host, "harness", {}, gitFreeDeps(cfg, childRun)));

  assert.ok(existsSync(parkedRecord), "the parked record survives the wave boundary — resumable, dashboard-visible, answerable");
});

test("re-admit: a parked member answered while the wave still drains re-runs and merges in the same wave (design §5 step 3)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-readmit-"));
  const cfg = harnessCfg(dir);
  cfg.parkGraceSeconds = 0; // re-admit during the drain is independent of the boundary grace window
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };

  // 101 drains slowly (its slot stays leased until we resolve it); 102 parks first —
  // writing its on-disk record like a real child — then, while 101 is still in flight,
  // the human's answer is *delivered* to that record (answered, not cleared) and 101 frees
  // its slot. The freed slot re-admits 102 with the answer; the re-run consumes the record
  // (clearing it, as a real child `run` does) and greens. Both greens integrate in this wave.
  let resolve101!: (code: number) => void;
  const p101 = new Promise<number>((r) => (resolve101 = r));
  const spawns: string[] = [];
  let firstPark = true;
  const spawnRun: CampaignDeps["spawnRun"] = (taskId) => {
    spawns.push(taskId);
    if (taskId === "101") return p101;
    if (firstPark) {
      firstPark = false;
      mkdirSync(cfg.parkedDir, { recursive: true });
      writeFileSync(
        join(cfg.parkedDir, "102.json"),
        JSON.stringify({ taskId: "102", reason: "question", branch: "agent/102", question: "?", parkedAt: "2026-08-30T00:00:00Z" }),
      );
      // Deferred to a macrotask so 102 has settled parked-with-record before the answer lands.
      setTimeout(() => {
        answerParked(cfg, "102", "use approach A");
        resolve101(0);
      }, 0);
      return Promise.resolve(2);
    }
    // The re-admitted run models the real child consuming the answered record: it clears it.
    clearParked(cfg, "102");
    return Promise.resolve(0);
  };

  const ok = await silenceConsole(() => campaign(cfg, [["101", "102"]], host, "harness", {}, gitFreeDeps(cfg, spawnRun)));

  assert.equal(ok, "done", "the wave completed once the answered park re-ran green");
  const done = readEventLog(cfg).find((e): e is WaveDoneEvent => e.event === "wave-done");
  assert.deepEqual([...(done?.merged ?? [])].sort(), ["101", "102"], "both greens merged in the same wave");
  assert.deepEqual(spawns, ["101", "102", "102"], "102 was re-admitted — spawned once to park, once to re-run");
  assert.equal(hasParked(cfg, "102"), false, "the answered park's record stays cleared");
});

// A parking child would write its on-disk record; the stub only returns the exit code, so a
// grace test writes the record itself to model a genuine question/stalled park awaiting an answer.
const seedParkedRecord = (cfg: ResolvedConfig, taskId: string) => {
  mkdirSync(cfg.parkedDir, { recursive: true });
  writeFileSync(
    join(cfg.parkedDir, `${taskId}.json`),
    JSON.stringify({ taskId, reason: "question", branch: `agent/${taskId}`, question: "?", parkedAt: "2026-08-30T00:00:00Z" }),
  );
};

test("grace window: a question/stalled park no answer resolves within parkGraceSeconds falls through to a wave-park", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-grace-expiry-"));
  const cfg = harnessCfg(dir);
  cfg.parkGraceSeconds = 30;
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };

  // 101 green, 102 parks and its record stays in place — no answer lands within the window.
  const spawnRun: CampaignDeps["spawnRun"] = async (taskId) => {
    if (taskId === "102") {
      seedParkedRecord(cfg, "102");
      return 2;
    }
    return 0;
  };
  let graceArgs: { ids: string[]; secs: number } | undefined;
  const deps: CampaignDeps = {
    ...gitFreeDeps(cfg, spawnRun),
    // Expiry: the window ends with the record still on disk — no re-admission.
    grace: async (_c, ids, secs) => {
      graceArgs = { ids, secs };
    },
  };

  const ok = await silenceConsole(() => campaign(cfg, [["101", "102"]], host, "harness", {}, deps));

  assert.equal(ok, "parked", "an unanswered park at expiry stops the campaign");
  assert.deepEqual(graceArgs, { ids: ["102"], secs: 30 }, "the wave waited on 102 for the configured window");
  const grace = readEventLog(cfg).find((e): e is GraceWaitEvent => e.event === "grace-wait");
  assert.equal(grace?.seconds, 30);
  assert.deepEqual(grace?.tasks, ["102"]);
  assert.ok(
    readEventLog(cfg).some((e) => e.event === "campaign-parked"),
    "the wave parked once the window expired",
  );
});

test("grace window: an answer that lands within parkGraceSeconds re-admits the member, which merges in the same wave", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-grace-answered-"));
  const cfg = harnessCfg(dir);
  cfg.parkGraceSeconds = 30;
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };

  let parked102 = true;
  const spawnRun: CampaignDeps["spawnRun"] = async (taskId) => {
    if (taskId === "102" && parked102) {
      parked102 = false;
      seedParkedRecord(cfg, "102");
      return 2;
    }
    // The re-admitted run models the real child consuming the answered record: it clears it.
    if (taskId === "102") clearParked(cfg, "102");
    return 0; // 101 green; 102 green on re-admission
  };
  const deps: CampaignDeps = {
    ...gitFreeDeps(cfg, spawnRun),
    // The answer lands inside the window: deliver it to the record so the caller re-admits 102.
    grace: async (c, ids) => {
      for (const id of ids) answerParked(c, id, "use approach A");
    },
  };

  const ok = await silenceConsole(() => campaign(cfg, [["101", "102"]], host, "harness", {}, deps));

  assert.equal(ok, "done", "the in-window answer let the wave finish");
  const done = readEventLog(cfg).find((e): e is WaveDoneEvent => e.event === "wave-done");
  assert.deepEqual([...(done?.merged ?? [])].sort(), ["101", "102"], "the re-admitted member merged in the same wave");
});

test("a green whose merge failed on a dirty checkout: the failed notice and stop line name its merge cause, reason and move", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-merge-failed-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  // Both green (the child run logs its `green`, as the run loop does); 102's merge then fails with no
  // unmerged paths — integration logs its `failed` with git's output as the detail, as `integrateGreens` does.
  const deps: CampaignDeps = {
    ...gitFreeDeps(cfg, async (taskId) => {
      cfg.log.log("green", { taskId, branch: `agent/${taskId}`, commits: [] });
      return 0;
    }),
    integrate: async (c, greens) => {
      if (greens.includes("102"))
        c.log.log("failed", {
          taskId: "102",
          detail: "Updating 1a2b..3c4d\nerror: Your local changes to the following files would be overwritten by merge:\n\tf.txt",
        });
      return {
        merged: greens.filter((g) => g !== "102"),
        alreadyMerged: [],
        conflicts: [],
        mergeFailed: greens.filter((g) => g === "102"),
      };
    },
  };

  let ok: unknown;
  const lines = await captureLines(async () => {
    ok = await campaign(cfg, [["101", "102"]], host, "harness", {}, deps);
  });

  assert.equal(ok, "failed");
  const notice = listOutbox(cfg).find((r) => r.event === "campaign-failed");
  assert.match(notice?.text ?? "", /#102 \(merge\): error: Your local changes to the following files would be overwritten by merge:/);
  assert.match(notice?.text ?? "", /#102 \(merge\): Fix the checkout, then `vetinari redrive`\./);
  assert.ok(
    lines.some((l) => l.startsWith("✖ campaign failed") && l.includes("#102 (merge)")),
    `the stop line names the merge cause: ${lines.join("\n")}`,
  );
});

test("grace window: a conflict (quarantine) never triggers the wait, even with parkGraceSeconds set", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-grace-conflict-"));
  const cfg = harnessCfg(dir);
  cfg.parkGraceSeconds = 30;
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };

  // Both green; integration then quarantines 102 on a merge conflict — a conflict park, not a
  // question/stalled member park. No member is `parked`, so the grace window is never entered.
  let graceCalls = 0;
  const deps: CampaignDeps = {
    ...gitFreeDeps(cfg, async () => 0),
    // 102 collides on the first pass and again on its retry's pass, so it parks `conflict` (design §6).
    integrate: async (_cfg, greens) => ({
      merged: greens.filter((g) => g !== "102"),
      alreadyMerged: [],
      mergeFailed: [],
      conflicts: greens.includes("102") ? [{ taskId: "102", paths: ["f.txt"], base: "abc1234", detail: "CONFLICT" }] : [],
    }),
    grace: async () => {
      graceCalls++;
    },
  };

  const ok = await silenceConsole(() => campaign(cfg, [["101", "102"]], host, "harness", {}, deps));

  // A conflict-parked green holds the wave like any park (design §5 step 5, #310): even with
  // nothing stranded, the campaign parks — it does not slip through to done.
  assert.equal(ok, "parked", "a conflict park holds the wave and stops the campaign");
  assert.equal(graceCalls, 0, "a conflict never waits");
  assert.ok(!readEventLog(cfg).some((e) => e.event === "grace-wait"), "no grace-wait was logged for a conflict");
  // The campaign-parked stop marker carries the wave's reason `conflict` (§2.1 rule 2).
  const parked = readEventLog(cfg).filter((e) => e.event === "campaign-parked");
  assert.equal(parked.length, 1, "exactly one campaign-parked marks the conflict hold");
  assert.equal((parked[0] as any).reason, "conflict", "the wave's reason is conflict");
});

test("grace window: the default parkGraceSeconds of 0 never waits — a park stops the campaign at once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-grace-default-"));
  const cfg = harnessCfg(dir);
  cfg.parkGraceSeconds = 0;
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };

  const spawnRun: CampaignDeps["spawnRun"] = async (taskId) => {
    if (taskId === "102") {
      seedParkedRecord(cfg, "102");
      return 2;
    }
    return 0;
  };
  let graceCalls = 0;
  const deps: CampaignDeps = {
    ...gitFreeDeps(cfg, spawnRun),
    grace: async () => {
      graceCalls++;
    },
  };

  const ok = await silenceConsole(() => campaign(cfg, [["101", "102"]], host, "harness", {}, deps));

  assert.equal(ok, "parked", "with no grace, the park stops the campaign");
  assert.equal(graceCalls, 0, "the grace waiter is never invoked when the window is 0");
  assert.ok(!readEventLog(cfg).some((e) => e.event === "grace-wait"), "no grace-wait event with the window at 0");
});

test("Gate 2 unchanged: an all-green wave whose combined base gates red still wave-parks via the existing path — Gate 1 does not double-fire", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-campaign-gate2-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };

  // Every issue passes alone (all green), but the merged base gates red with no
  // attributable culprit — the Gate 2 wave-park. `integrateGreens` owns logging the
  // `wave-parked` event; here the stub just reports the red base so we observe the
  // loop's own response: enqueue the notice, stop, and (crucially) not escalate again.
  const spawned: string[] = [];
  const deps: CampaignDeps = {
    ...gitFreeDeps(cfg, async (taskId) => {
      spawned.push(taskId);
      return 0;
    }),
    integrate: async (_cfg, greens) => ({
      merged: greens,
      alreadyMerged: [],
      conflicts: [],
      mergeFailed: [],
      parked: { reason: "red-base", detail: "GATE FAILED" },
    }),
  };

  const ok = await silenceConsole(() => campaign(cfg, [["101", "102"], ["201"]], host, "harness", {}, deps));

  assert.equal(ok, "parked", "the red combined base wave-parks");
  assert.ok(!spawned.includes("201"), "no succeeding wave starts on a red base");
  const notice = listOutbox(cfg).find((r) => r.event === "campaign-parked");
  assert.ok(notice, "the existing campaignParkedNotice still goes out");
  assert.ok(/gated red/i.test(notice?.text ?? ""), "the red base keeps the red-base wording");
  // The loop logs exactly one campaign-parked for the red-base park; Gate 1 (the per-issue
  // park path) must not add a second — no issue parked here.
  assert.equal(
    readEventLog(cfg).filter((e) => e.event === "campaign-parked").length,
    1,
    "exactly one campaign-parked — the red-base park; Gate 1 does not double-fire",
  );
});

test("a failed member drains its wave, integrates the greens, then stops the campaign as failed — no next wave (#285)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-campaign-fail-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };

  // Wave 0: 101 goes green, 102 fails (child `run` exits 1 → outcome "error(1)"). The wave
  // still drains and 101 still merges under integration; then the failure holds the wave
  // and stops the whole campaign — the next wave never starts.
  const spawned: string[] = [];
  const childRun: CampaignDeps["spawnRun"] = async (taskId) => {
    spawned.push(taskId);
    return taskId === "102" ? 1 : 0;
  };

  const ok = await silenceConsole(() => campaign(cfg, [["101", "102"], ["201"]], host, "harness", {}, gitFreeDeps(cfg, childRun)));

  assert.equal(ok, "failed", "a failed member stops the campaign non-zero");
  assert.ok(!spawned.includes("201"), "the succeeding wave never starts once a member failed");

  const events = readEventLog(cfg);
  const waveStarts = events.filter((e): e is WaveStartEvent => e.event === "wave-start");
  assert.deepEqual(
    waveStarts.map((b) => b.index),
    [0],
    "only wave 0 ran — no succeeding wave started",
  );

  // The failed member is named on its own `failed` event (logged by queue), and the campaign
  // stop marker carries the failed wave's index.
  const perTaskFailed = events.filter((e): e is FailedEvent => e.event === "failed");
  assert.deepEqual(
    perTaskFailed.map((f) => f.taskId),
    ["102"],
    "the failed member is named on its own failed event",
  );
  const failed = events.filter((e): e is CampaignFailedEvent => e.event === "campaign-failed");
  assert.equal(failed.length, 1, "exactly one campaign-failed stop marker");
  assert.equal(failed[0].index, 0, "the stop marker carries the failed wave's index");

  // The wave is never logged done — it holds, it does not close.
  assert.ok(!events.some((e) => e.event === "wave-done"), "the failed wave is not logged done");

  // The operator notice went out on the failure channel, naming the green sibling kept merged —
  // a failure never aborts or un-merges a sibling.
  const notice = listOutbox(cfg).find((r) => r.event === "campaign-failed");
  assert.ok(notice, "a campaign-failed notice was enqueued for the operator");
  assert.equal(notice?.category, "failure");
  assert.ok(notice?.text.includes("101"), "the green stayed merged on the base");
});

test("a quarantine that strands later-wave dependents wave-parks the campaign — an explicit terminal event, never a silent stop", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-campaign-strand-"));
  const cfg = harnessCfg(dir);
  // 701 in the later wave is blocked by 640, so quarantining 640 strands 701.
  cfg.blockedBy = (id: string) => (id.replace(/^#/, "") === "701" ? ["640"] : []);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };

  // Wave 0 drains green, but integration quarantines 640 on a merge conflict; wave 1's
  // 701 depends on it, so the default (no --auto-prune) pauses the campaign.
  const spawned: string[] = [];
  const deps: CampaignDeps = {
    ...gitFreeDeps(cfg, async (taskId) => {
      spawned.push(taskId);
      return 0;
    }),
    // 640 collides on the first pass and again on its retry's pass, so it parks `conflict` (design §6).
    integrate: async (_cfg, _greens) => ({
      merged: [],
      alreadyMerged: [],
      conflicts: [{ taskId: "640", paths: ["f.txt"], base: "abc1234", detail: "CONFLICT" }],
      mergeFailed: [],
    }),
  };

  const ok = await silenceConsole(() => campaign(cfg, [["640"], ["701"]], host, "harness", {}, deps));

  assert.equal(ok, "parked", "the stranded quarantine pauses the campaign");
  assert.ok(!spawned.includes("701"), "the stranded later wave never starts");

  // The pause is an explicit campaign-park, so the log is never indistinguishable from a crash.
  const parked = readEventLog(cfg).filter((e): e is CampaignParkedEvent => e.event === "campaign-parked");
  assert.equal(parked.length, 1, "exactly one campaign-parked event marks the pause");
  assert.match(parked[0].detail ?? "", /stranded|conflict/i, "the detail names the stranded-conflict reason");
});

// One event-loop tick — lets the queue's synchronous `fill()` (and its microtask
// chain) run so we can observe the deferred spawners it started before releasing them.
const tick = () => new Promise<void>((r) => setImmediate(r));

// A Docker-free harness for `queue()` (#190): the same on-disk log + injected-deps
// pattern the campaign tests use, but driving `queue` directly. `spawnRun` is a
// deferred/controllable child so the queue fills to the ceiling with every slot held —
// the `spawn` running count is then observable climbing to `host.ceiling` — and
// each task's exit code is chosen per test to pin the outcome map.
test("queue fills to the host ceiling, then writes a spawn per task with climbing running counts (#190)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-queue-"));
  const cfg = harnessCfg(dir);
  const taskIds = ["101", "102", "103"];
  // ceiling >= taskIds.length so a lone project gets the whole ceiling and never hits
  // the 1 s re-drive poll — every task spawns in the first `fill()`.
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 3, weight: 1 };

  const spawned: string[] = [];
  const release: Array<(code: number) => void> = [];
  // Held-open children: each spawn parks a resolver instead of returning, so all three
  // slots stay leased and `running` climbs to the ceiling before any frees.
  const spawnRun: RunSpawner = (taskId) => {
    spawned.push(taskId);
    return new Promise<number>((resolve) => release.push(resolve));
  };

  const draining = silenceConsole(() => queue(cfg, taskIds, host, undefined, spawnRun));

  // Let the queue fill: all three tasks take a slot before any child resolves.
  while (spawned.length < taskIds.length) await tick();
  assert.deepEqual(spawned, taskIds, "each task spawned once, in order, up to the ceiling");

  // Now let every child exit green and the drain complete.
  release.forEach((r) => r(0));
  await draining;

  const events = readEventLog(cfg);
  // No durable queue-start event frames the drain (design §2.1): each task announces itself
  // with a `spawn`, reporting the running count climbing to the ceiling and the queue draining.
  const spawns = events.filter((e): e is SpawnEvent => e.event === "spawn");
  assert.deepEqual(
    spawns.map((s) => s.taskId),
    taskIds,
  );
  assert.deepEqual(
    spawns.map((s) => s.running),
    [1, 2, 3],
  );
  assert.deepEqual(
    spawns.map((s) => s.left),
    [2, 1, 0],
  );
});

test("queue returns and logs a per-task outcome map translating each child's exit code (#190)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-queue-outcomes-"));
  const cfg = harnessCfg(dir);
  const taskIds = ["101", "102", "103"];
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 3, weight: 1 };

  // `run`'s exit-code contract: 0 → green, 2 → parked, anything else → error(n).
  const codes: Record<string, number> = { "101": 0, "102": 2, "103": 7 };
  const spawnRun: RunSpawner = async (taskId) => codes[taskId];

  const outcomes = await silenceConsole(() => queue(cfg, taskIds, host, undefined, spawnRun));

  const expected = { "101": "green", "102": "parked", "103": "error(7)" };
  assert.deepEqual(outcomes, expected, "the returned map is the caller's greens without re-deriving from the log");

  // No durable queue-done event: a member the agent could not make green is folded to its own
  // `failed` event (design §2.1) so the reducer holds its wave; green/parked members carry their
  // own rows from the run loop.
  const failed = readEventLog(cfg).filter((e): e is FailedEvent => e.event === "failed");
  assert.deepEqual(
    failed.map((f) => f.taskId),
    ["103"],
    "only the errored member is folded to a failed event",
  );
  assert.equal(failed[0].detail, "error(7)", "the failed event carries the translated exit code");
});

test("a member whose spawn rejects folds to a failed outcome and frees its slot, not an unhandled rejection that hangs the drain (#592)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-queue-reject-"));
  const cfg = harnessCfg(dir);
  // One slot: 102 can only spawn once 101's rejected spawn has released it.
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 1, weight: 1 };
  const spawnRun: RunSpawner = async (taskId) => {
    if (taskId === "101") throw new Error("spawn failed");
    return 0;
  };

  const outcomes = await silenceConsole(() => queue(cfg, ["101", "102"], host, undefined, spawnRun));

  assert.deepEqual(outcomes, { "101": "error(spawn failed)", "102": "green" });
  const failed = readEventLog(cfg).filter((e): e is FailedEvent => e.event === "failed");
  assert.deepEqual(
    failed.map((f) => [f.taskId, f.detail]),
    [["101", "error(spawn failed)"]],
  );
});

test("an answered park re-admits on the slot poll while a long sibling still runs and nothing is queued (#497)", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const dir = mkdtempSync(join(tmpdir(), "vetinari-queue-readmit-poll-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };

  // 101 is the long-running sibling, held open until the test releases it; 102 parks with a record.
  let release101!: (code: number) => void;
  const spawns: string[] = [];
  const spawnRun: RunSpawner = (taskId) => {
    spawns.push(taskId);
    if (taskId === "101") return new Promise<number>((r) => (release101 = r));
    if (spawns.filter((s) => s === "102").length === 1) {
      seedParkedRecord(cfg, "102");
      return Promise.resolve(2);
    }
    clearParked(cfg, "102"); // the re-admitted child consumes the answered record
    return Promise.resolve(0);
  };

  const draining = silenceConsole(() => queue(cfg, ["101", "102"], host, undefined, spawnRun));
  while (!hasParked(cfg, "102")) await tick();
  await tick();
  // The answer lands while 101 still runs and nothing is queued: no sibling exit will drive `fill`.
  answerParked(cfg, "102", "use approach A");
  t.mock.timers.tick(1000);
  for (let i = 0; i < 10; i++) await tick();
  assert.deepEqual(spawns, ["101", "102", "102"], "102 was re-admitted before the long sibling exited");

  release101(0);
  const outcomes = await draining;
  assert.deepEqual(outcomes, { "101": "green", "102": "green" });
});

// Drive `queue` so member 102 parks with a record while sibling 101 runs, is answered before 101
// exits, and is re-admitted on the slot poll; returns every spawn's (id, session, prompt) (#629).
const queueReadmitRecordingSpawns = async (
  t: TestContext,
  resumeSessions: Record<string, string>,
  resumePrompts: Record<string, string>,
) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const dir = mkdtempSync(join(tmpdir(), "vetinari-queue-readmit-resume-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  let release101!: (code: number) => void;
  const spawns: Array<[string, ChildStart]> = [];
  const spawnRun: RunSpawner = (taskId, start) => {
    spawns.push([taskId, start]);
    if (taskId === "101") return new Promise<number>((r) => (release101 = r));
    if (spawns.filter(([s]) => s === "102").length === 1) {
      seedParkedRecord(cfg, "102");
      return Promise.resolve(2);
    }
    clearParked(cfg, "102"); // the re-admitted child consumes the answered record
    return Promise.resolve(0);
  };

  const draining = silenceConsole(() =>
    queue(cfg, ["101", "102"], host, undefined, spawnRun, undefined, resumeSessions, undefined, resumePrompts),
  );
  while (!hasParked(cfg, "102")) await tick();
  await tick();
  answerParked(cfg, "102", "use approach A");
  t.mock.timers.tick(1000);
  for (let i = 0; i < 10; i++) await tick();
  release101(0);
  const outcomes = await draining;
  return { outcomes, spawns: spawns.filter(([id]) => id === "102") };
};

test("an answered park re-admitted mid-drain spawns without the crash session its first spawn resumed (#629)", async (t) => {
  const { outcomes, spawns } = await queueReadmitRecordingSpawns(t, { "102": "crash-sess" }, {});

  assert.deepEqual(spawns, [
    ["102", { kind: "resume", session: "crash-sess" }],
    ["102", { kind: "fresh" }],
  ]);
  assert.deepEqual(outcomes, { "101": "green", "102": "green" });
});

test("an answered park re-admitted mid-drain spawns without the conflict prompt its first spawn retried with (#629)", async (t) => {
  const { outcomes, spawns } = await queueReadmitRecordingSpawns(t, {}, { "102": "conflict prompt" });

  assert.deepEqual(spawns, [
    ["102", { kind: "reenter", prompt: "conflict prompt" }],
    ["102", { kind: "fresh" }],
  ]);
  assert.deepEqual(outcomes, { "101": "green", "102": "green" });
});

// Drive `queue` so member 102 parks with a record while sibling 101 runs, then `meanwhile` acts on
// that record before 101 exits and drives the re-admit check; resolves to the drain's settlement.
const queueParkedWhileSiblingRuns = async (t: TestContext, cfg: ResolvedConfig, meanwhile: () => void) => {
  // The slot poll is mocked: a drain clears it when it settles, and a real one would hold the test open while armed.
  t.mock.timers.enable({ apis: ["setInterval"] });
  const host: HostCeiling = { configDir: join(cfg.stateDir, "host"), ceiling: 4, weight: 1 };
  let release101!: (code: number) => void;
  const spawns: string[] = [];
  const spawnRun: RunSpawner = (taskId) => {
    spawns.push(taskId);
    if (taskId === "101") return new Promise<number>((r) => (release101 = r));
    seedParkedRecord(cfg, "102");
    return Promise.resolve(2);
  };
  const draining = silenceConsole(() => queue(cfg, ["101", "102"], host, undefined, spawnRun));
  while (!hasParked(cfg, "102")) await tick();
  await tick();
  meanwhile();
  release101(0);
  const settled: { outcomes?: Record<string, string>; error?: unknown } = await draining.then(
    (outcomes) => ({ outcomes }),
    (error: unknown) => ({ error }),
  );
  return { ...settled, spawns };
};

test("a parked member whose record is removed mid-drain without an answer is not re-queued", async (t) => {
  const cfg = harnessCfg(mkdtempSync(join(tmpdir(), "vetinari-queue-removed-unanswered-")));

  const { outcomes, spawns } = await queueParkedWhileSiblingRuns(t, cfg, () => clearParked(cfg, "102"));

  assert.deepEqual(spawns, ["101", "102"], "102 spawned once — never re-admitted");
  assert.deepEqual(outcomes, { "101": "green", "102": "parked" });
});

test("a torn parked record for a parked member fails the mid-drain re-admit check loudly, leaving the record as it is (#574)", async (t) => {
  const cfg = harnessCfg(mkdtempSync(join(tmpdir(), "vetinari-queue-torn-readmit-")));
  const path = join(cfg.parkedDir, "102.json");

  const { error, spawns } = await queueParkedWhileSiblingRuns(t, cfg, () => writeFileSync(path, '{"taskId": "10'));

  assert.ok(error instanceof Refusal, `the drain refuses: ${String(error)}`);
  assert.match(error.message, /parked record .*102\.json is unreadable/);
  assert.deepEqual(spawns, ["101", "102"], "nothing re-admitted on a record it could not read");
  assert.equal(readFileSync(path, "utf8"), '{"taskId": "10', "the torn record is untouched");
});

test("a drain that fails clears its slot poll — nothing is admitted into the rejected wave on later ticks", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const dir = mkdtempSync(join(tmpdir(), "vetinari-queue-fail-poll-"));
  const base = harnessCfg(dir);
  const boom = new Error("log write failed");
  // The bookkeeping throws on 101's `failed` row, failing the drain while 102 is still queued.
  const cfg: ResolvedConfig = {
    ...base,
    log: {
      ...base.log,
      log: (event: string, data?: Record<string, unknown>) => {
        if (event === "failed") throw boom;
        base.log.log(event, data);
      },
    } as ResolvedConfig["log"],
  };
  // Ceiling 1: 102 waits for 101's slot, so the slot poll is armed.
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 1, weight: 1 };
  const spawns: string[] = [];
  const spawnRun: RunSpawner = (taskId) => {
    spawns.push(taskId);
    return taskId === "101" ? Promise.resolve(1) : new Promise<number>(() => {});
  };

  const error = await silenceConsole(() => queue(cfg, ["101", "102"], host, undefined, spawnRun)).then(
    () => undefined,
    (e: unknown) => e,
  );
  assert.equal(error, boom, "the drain rejects with the bookkeeping's error");
  const spawnRows = () => readEventLog(base).filter((e) => e.event === "spawn").length;
  const spawnsAtReject = spawnRows();

  for (let i = 0; i < 5; i++) {
    t.mock.timers.tick(1000);
    await tick();
  }

  assert.deepEqual(spawns, ["101"], "102 never spawned after the drain rejected");
  assert.equal(spawnRows(), spawnsAtReject, "no spawn row logged after the drain rejected");
  assert.equal(readLeases(host.configDir).find((l) => l.project === cfg.project)?.want, 0, "the wave's demand stays at 0");
});

test("a drain that fails admits nothing when a still-running sibling exits afterwards — it only frees its own slot", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const dir = mkdtempSync(join(tmpdir(), "vetinari-queue-fail-sibling-"));
  const base = harnessCfg(dir);
  const boom = new Error("log write failed");
  // The bookkeeping throws on 101's `failed` row only, failing the drain while 102 still runs.
  const cfg: ResolvedConfig = {
    ...base,
    log: {
      ...base.log,
      log: (event: string, data?: Record<string, unknown>) => {
        if (event === "failed" && data?.taskId === "101") throw boom;
        base.log.log(event, data);
      },
    } as ResolvedConfig["log"],
  };
  // Ceiling 2: 101 and 102 run together, 103 waits queued behind them.
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 2, weight: 1 };
  const spawns: string[] = [];
  let release102: (code: number) => void = () => {};
  const spawnRun: RunSpawner = (taskId) => {
    spawns.push(taskId);
    if (taskId === "101") return Promise.resolve(1);
    if (taskId === "102") return new Promise<number>((resolve) => (release102 = resolve));
    return new Promise<number>(() => {});
  };

  const error = await silenceConsole(() => queue(cfg, ["101", "102", "103"], host, undefined, spawnRun)).then(
    () => undefined,
    (e: unknown) => e,
  );
  assert.equal(error, boom, "the drain rejects with the bookkeeping's error");
  const spawnRows = () => readEventLog(base).filter((e) => e.event === "spawn").length;
  const spawnsAtReject = spawnRows();

  release102(0);
  for (let i = 0; i < 3; i++) await tick();
  for (let i = 0; i < 5; i++) {
    t.mock.timers.tick(1000);
    await tick();
  }

  assert.deepEqual(spawns, ["101", "102"], "103 never spawned after the drain rejected");
  assert.equal(spawnRows(), spawnsAtReject, "no spawn row logged after the drain rejected");
  assert.equal(readLeases(host.configDir).find((l) => l.project === cfg.project)?.want, 0, "the wave's demand stays at 0");
});

test("a child killed by a signal with no stop requested is still a failure, named by the signal (#464)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-queue-sigkill-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 3, weight: 1 };
  // The OOM killer took the child: it exits on SIGKILL, and no stop was ever requested.
  const spawnRun: RunSpawner = async () => "SIGKILL";

  const outcomes = await silenceConsole(() => queue(cfg, ["101"], host, undefined, spawnRun));

  assert.deepEqual(outcomes, { "101": "error(SIGKILL)" });
  const failed = readEventLog(cfg).filter((e): e is FailedEvent => e.event === "failed");
  assert.deepEqual(
    failed.map((f) => [f.taskId, f.detail]),
    [["101", "error(SIGKILL)"]],
  );
  assert.equal(hasParked(cfg, "101"), false);
});

// ---- `vetinari stop` / Ctrl-C (#403) ----------------------------------------------------------
// The campaign's stop handler is driven through its injected seams — no real signal, no real child.
// `stopDeps` captures the callback `campaign()` registers on `onStop` (so a test fires SIGINT/SIGTERM/
// SIGHUP at a moment it chooses), records each `signalRuns` call, and counts the unsubscribe.
type StopSignal = "SIGINT" | "SIGTERM" | "SIGHUP";
const stopDeps = (base: CampaignDeps, onSignalRuns: (signal: string) => void = () => {}) => {
  const h = {
    fire: ((_s: StopSignal) => {
      throw new Error("campaign() never registered a stop handler");
    }) as (s: StopSignal) => void,
    signalled: [] as string[],
    unsubscribed: 0,
  };
  const deps: CampaignDeps = {
    ...base,
    onStop: (cb) => {
      h.fire = cb;
      return () => void h.unsubscribed++;
    },
    signalRuns: (signal) => {
      h.signalled.push(signal);
      onSignalRuns(signal);
    },
  };
  return { deps, h };
};

// A child that parks itself `stopped` (#431): it writes its own `stopped` record and exits 2.
const writeStoppedRecord = (cfg: ResolvedConfig, taskId: string) => {
  mkdirSync(cfg.parkedDir, { recursive: true });
  writeFileSync(
    join(cfg.parkedDir, `${taskId}.json`),
    JSON.stringify({ taskId, reason: "stopped", branch: `agent/${taskId}`, question: "", parkedAt: "2026-10-04T00:00:00Z" }),
  );
};

test("a graceful stop (SIGINT) lets the wave in flight drain and integrate, then parks `stopped` before the next wave (#403)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-stop-graceful-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  const integrated: string[][] = [];
  let stop!: ReturnType<typeof stopDeps>;
  // Wave 1's child takes the Ctrl-C mid-run, then finishes green as normal.
  const childRun: CampaignDeps["spawnRun"] = async (id) => {
    if (id === "101") stop.h.fire("SIGINT");
    return 0;
  };
  stop = stopDeps({
    ...gitFreeDeps(cfg, childRun),
    integrate: async (_cfg, greens) => {
      integrated.push(greens);
      return { merged: greens, alreadyMerged: [], conflicts: [], mergeFailed: [] };
    },
  });

  let outcome: string | undefined;
  const lines = await captureLines(async () => {
    outcome = await campaign(cfg, [["101"], ["102"]], host, undefined, {}, stop.deps);
  });

  assert.equal(outcome, "parked");
  assert.deepEqual(integrated, [["101"]], "wave 1 integrated; wave 2 never ran");
  const events = readEventLog(cfg);
  assert.ok(
    events.some((e) => e.event === "wave-done" && e.index === 0),
    "wave 1 closed",
  );
  assert.ok(
    events.some((e) => e.event === "stop-requested" && e.index === 0),
    "the request is logged",
  );
  const parked = events.filter((e): e is CampaignParkedEvent => e.event === "campaign-parked");
  assert.deepEqual(
    parked.map((p) => [p.index, p.reason]),
    [[1, "stopped"]],
  );
  assert.ok(!events.some((e) => e.event === "wave-start" && e.index === 1), "wave 2 never started");
  assert.ok(!events.some((e) => e.event === "spawn" && (e as SpawnEvent).taskId === "102"));
  assert.equal(lines.filter((l) => l.includes("stopping after wave 1")).length, 1);
  assert.ok(lines.some((l) => /campaign parked at wave 2\/2 — stopped/.test(l)));
  assert.ok(
    listOutbox(cfg).some((n) => n.event === "campaign-parked"),
    "the stopped notice is queued",
  );
  assert.equal(stop.h.unsubscribed, 1, "the stop handler is removed when campaign() returns");
});

test("a graceful stop over a wave that parks on a question keeps the member's own reason (#403)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-stop-question-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  let stop!: ReturnType<typeof stopDeps>;
  const childRun: CampaignDeps["spawnRun"] = async (id) => {
    if (id === "101") stop.h.fire("SIGINT");
    if (id === "102") {
      seedParkedRecord(cfg, "102");
      return 2;
    }
    return 0;
  };
  stop = stopDeps(gitFreeDeps(cfg, childRun));
  const outcome = await silenceConsole(() => campaign(cfg, [["101", "102"], ["103"]], host, undefined, {}, stop.deps));
  assert.equal(outcome, "parked");
  const parked = readEventLog(cfg).filter((e): e is CampaignParkedEvent => e.event === "campaign-parked");
  assert.deepEqual(
    parked.map((p) => [p.index, p.reason]),
    [[0, "question"]],
  );
});

test("a graceful stop on the last wave lets the campaign finish done (#403)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-stop-last-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  let stop!: ReturnType<typeof stopDeps>;
  const childRun: CampaignDeps["spawnRun"] = async (id) => {
    if (id === "102") stop.h.fire("SIGINT");
    return 0;
  };
  stop = stopDeps(gitFreeDeps(cfg, childRun));
  const outcome = await silenceConsole(() => campaign(cfg, [["101"], ["102"]], host, undefined, {}, stop.deps));
  assert.equal(outcome, "done");
  const events = readEventLog(cfg);
  assert.ok(events.some((e) => e.event === "campaign-done"));
  assert.ok(!events.some((e) => e.event === "campaign-parked"));
});

// Two held-open children that only exit once signalled: each then parks itself `stopped` (#431) —
// writes its record and exits 2 — as a real child `run` does on SIGTERM.
const signalledChildren = (cfg: ResolvedConfig, exitCodes: Record<string, number> = {}) => {
  const spawned: string[] = [];
  const release = new Map<string, () => void>();
  const spawnRun: RunSpawner = (id) => {
    spawned.push(id);
    return new Promise((resolve) =>
      release.set(id, () => {
        const code = exitCodes[id] ?? 2;
        if (code === 2) writeStoppedRecord(cfg, id);
        resolve(code);
      }),
    );
  };
  const releaseAll = () => {
    for (const r of release.values()) r();
    release.clear();
  };
  return { spawned, spawnRun, releaseAll };
};

for (const [label, signals] of [
  ["two SIGINTs", ["SIGINT", "SIGINT"]],
  ["one SIGTERM", ["SIGTERM"]],
  ["one SIGHUP", ["SIGHUP"]],
] as [string, StopSignal[]][]) {
  test(`a --now stop (${label}) signals the runs, waits for them, skips integration and parks \`stopped\` (#403)`, async () => {
    const dir = mkdtempSync(join(tmpdir(), "vetinari-stop-now-"));
    const cfg = harnessCfg(dir);
    const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
    const kids = signalledChildren(cfg);
    const integrated: string[][] = [];
    const stop = stopDeps(
      {
        ...gitFreeDeps(cfg, kids.spawnRun),
        integrate: async (_cfg, greens) => {
          integrated.push(greens);
          return { merged: greens, alreadyMerged: [], conflicts: [], mergeFailed: [] };
        },
      },
      () => setImmediate(kids.releaseAll),
    );
    const running = silenceConsole(() => campaign(cfg, [["101", "102"], ["103"]], host, undefined, {}, stop.deps));
    while (kids.spawned.length < 2) await tick();
    for (const s of signals) stop.h.fire(s);

    assert.equal(await running, "parked");
    assert.deepEqual(stop.h.signalled, ["SIGTERM"], "the runs in flight were signalled once");
    assert.deepEqual(integrated, [], "a --now stop never integrates the wave");
    const events = readEventLog(cfg);
    const parked = events.filter((e): e is CampaignParkedEvent => e.event === "campaign-parked");
    assert.deepEqual(
      parked.map((p) => [p.index, p.reason]),
      [[0, "stopped"]],
    );
    assert.equal(events.filter((e) => e.event === "stop-requested").length, 1, "the first request alone is logged");
    assert.ok(!events.some((e) => e.event === "wave-start" && e.index === 1));
    assert.equal(stop.h.unsubscribed, 1);
  });
}

test("a --now stop where a member fails outright stops the campaign failed — failure outranks the stop (#403)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-stop-now-failed-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  const kids = signalledChildren(cfg, { "101": 1 });
  const stop = stopDeps(gitFreeDeps(cfg, kids.spawnRun), () => setImmediate(kids.releaseAll));
  const running = silenceConsole(() => campaign(cfg, [["101", "102"]], host, undefined, {}, stop.deps));
  while (kids.spawned.length < 2) await tick();
  stop.h.fire("SIGTERM");

  assert.equal(await running, "failed");
  const events = readEventLog(cfg);
  assert.ok(events.some((e) => e.event === "campaign-failed"));
  assert.ok(!events.some((e) => e.event === "campaign-parked"));
});

// Children that die by the signal before their stop handler is installed (#464): held open until the
// stop signals them, then exit on the signal itself — no verdict logged, no record written.
const killedChildren = () => {
  const spawned: string[] = [];
  const release: Array<() => void> = [];
  const spawnRun: RunSpawner = (id) => {
    spawned.push(id);
    return new Promise((resolve) => release.push(() => resolve("SIGTERM")));
  };
  return { spawned, spawnRun, releaseAll: () => release.splice(0).forEach((r) => r()) };
};

test("a --now stop that kills a child before it reached a verdict parks the member `stopped`, not failed (#464)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-stop-now-killed-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  const kids = killedChildren();
  const stop = stopDeps(gitFreeDeps(cfg, kids.spawnRun), () => setImmediate(kids.releaseAll));
  const running = silenceConsole(() => campaign(cfg, [["101"]], host, undefined, {}, stop.deps));
  while (kids.spawned.length < 1) await tick();
  stop.h.fire("SIGTERM");

  assert.equal(await running, "parked");
  const events = readEventLog(cfg);
  assert.ok(!events.some((e) => e.event === "campaign-failed" || e.event === "failed"));
  assert.deepEqual(
    events.filter((e): e is CampaignParkedEvent => e.event === "campaign-parked").map((p) => p.reason),
    ["stopped"],
  );
  const parked = events.filter((e): e is ParkedEvent => e.event === "parked");
  assert.deepEqual(
    parked.map((p) => [p.taskId, p.reason, p.detail]),
    [["101", "stopped", "SIGTERM"]],
  );
  const rec = listParked(cfg).find((r) => r.taskId === "101");
  assert.ok(rec, "the campaign wrote the member's parked record");
  assert.equal(rec.reason, "stopped");
  assert.equal(rec.branch, "agent/101");
  assert.equal(rec.detail, "SIGTERM");
  assert.equal(rec.sessionId, undefined);
  assert.equal(rec.question, "The run was stopped before it reached a verdict.");
});

// Drive `queue` with one child that a `--now` stop kills by `signal` once it has run `child` —
// the stop lands while it is in flight, so `halted()` is already true when it exits (#464).
const queueKilledByStop = (
  cfg: ResolvedConfig,
  signal: NodeJS.Signals,
  child: () => void = () => {},
  resumeSessions: Record<string, string> = {},
) => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-queue-killed-"));
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  let stopped = false;
  const spawnRun: RunSpawner = async () => {
    child();
    stopped = true;
    return signal;
  };
  return silenceConsole(() => queue(cfg, ["101"], host, undefined, spawnRun, undefined, resumeSessions, () => stopped));
};

test("an answered re-admit of a crash-redrive member a --now stop kills after it consumed its record is parked `stopped` without the crash session (#629)", async (t) => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const dir = mkdtempSync(join(tmpdir(), "vetinari-stop-now-killed-readmit-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  // 101 runs on while 102 — a crash redrive — parks with a record and is answered mid-drain. The
  // re-admitted 102 consumes the answered record, then a --now stop kills it before its verdict.
  let release101!: (code: number) => void;
  let stopped = false;
  let spawns102 = 0;
  const spawnRun: RunSpawner = (taskId) => {
    if (taskId === "101") return new Promise<number>((r) => (release101 = r));
    if (++spawns102 === 1) {
      seedParkedRecord(cfg, "102");
      return Promise.resolve(2);
    }
    clearParked(cfg, "102");
    stopped = true;
    return Promise.resolve("SIGTERM");
  };

  const draining = silenceConsole(() =>
    queue(cfg, ["101", "102"], host, undefined, spawnRun, undefined, { "102": "crash-sess" }, () => stopped),
  );
  while (!hasParked(cfg, "102")) await tick();
  await tick();
  answerParked(cfg, "102", "use approach A");
  t.mock.timers.tick(1000);
  while (!stopped) await tick();
  for (let i = 0; i < 10; i++) await tick();
  release101(0);
  const outcomes = await draining;

  assert.equal(spawns102, 2, "102 was re-admitted");
  assert.equal(outcomes["102"], "parked");
  const rec = listParked(cfg).find((r) => r.taskId === "102");
  assert.equal(rec?.reason, "stopped");
  assert.equal(rec?.sessionId, undefined, "judged as an answered re-admit, not as the crash resume");
});

test("a crash-redrive child a --now stop kills before its verdict is parked `stopped` with the session it was resuming (#464)", async () => {
  const cfg = harnessCfg(mkdtempSync(join(tmpdir(), "vetinari-stop-now-killed-resume-")));
  const outcomes = await queueKilledByStop(cfg, "SIGTERM", undefined, { "101": "sess-crashed" });

  assert.deepEqual(outcomes, { "101": "parked" });
  const rec = listParked(cfg).find((r) => r.taskId === "101");
  assert.equal(rec?.reason, "stopped");
  assert.equal(rec?.sessionId, "sess-crashed");
});

test("an answered re-admit a --now stop kills before it consumed its record keeps the record as it is and logs its park (#464)", async () => {
  const cfg = harnessCfg(mkdtempSync(join(tmpdir(), "vetinari-stop-now-killed-answered-")));
  // The first run parked on a question (session recorded); the answer has since been delivered.
  const record = {
    taskId: "101",
    reason: "question",
    sessionId: "sess-q",
    branch: "agent/101",
    question: "A or B?",
    parkedAt: "2026-10-04T00:00:00Z",
  };
  mkdirSync(cfg.parkedDir, { recursive: true });
  writeFileSync(join(cfg.parkedDir, "101.json"), JSON.stringify(record));
  answerParked(cfg, "101", "use A");
  const before = readFileSync(join(cfg.parkedDir, "101.json"), "utf8");

  const outcomes = await queueKilledByStop(cfg, "SIGTERM");

  assert.deepEqual(outcomes, { "101": "parked" });
  assert.equal(readFileSync(join(cfg.parkedDir, "101.json"), "utf8"), before, "the record is untouched — still answered");
  const parked = readEventLog(cfg).filter((e): e is ParkedEvent => e.event === "parked");
  assert.deepEqual(
    parked.map((p) => [p.taskId, p.reason]),
    [["101", "question"]],
  );
});

test("a --now stop that kills a member holding a torn parked record fails it loudly rather than overwriting the record (#574)", async () => {
  const cfg = harnessCfg(mkdtempSync(join(tmpdir(), "vetinari-stop-now-killed-torn-")));
  mkdirSync(cfg.parkedDir, { recursive: true });
  const path = join(cfg.parkedDir, "101.json");
  writeFileSync(path, '{"taskId": "10');

  const outcomes = await queueKilledByStop(cfg, "SIGTERM");

  assert.match(outcomes["101"] ?? "", /^error\(.*parked record .*101\.json is unreadable/s);
  assert.equal(readFileSync(path, "utf8"), '{"taskId": "10', "the torn record is untouched");
  assert.ok(!readEventLog(cfg).some((e) => e.event === "parked"), "no park logged off a record it could not read");
});

test("a redrive of a `stopped` member a --now stop kills before it consumed its record keeps that record and its session (#464)", async () => {
  const cfg = harnessCfg(mkdtempSync(join(tmpdir(), "vetinari-stop-now-killed-stopped-")));
  mkdirSync(cfg.parkedDir, { recursive: true });
  const before = JSON.stringify({
    taskId: "101",
    reason: "stopped",
    detail: "SIGINT",
    sessionId: "sess-s",
    branch: "agent/101",
    question: "The run was stopped before it reached a verdict.",
    parkedAt: "2026-10-04T00:00:00Z",
  });
  writeFileSync(join(cfg.parkedDir, "101.json"), before);

  const outcomes = await queueKilledByStop(cfg, "SIGTERM");

  assert.deepEqual(outcomes, { "101": "parked" });
  assert.equal(readFileSync(join(cfg.parkedDir, "101.json"), "utf8"), before);
  const parked = readEventLog(cfg).filter((e): e is ParkedEvent => e.event === "parked");
  assert.deepEqual(
    parked.map((p) => [p.taskId, p.reason]),
    [["101", "stopped"]],
  );
});

test("a child a --now stop kills after it logged green keeps its green (#464)", async () => {
  const cfg = harnessCfg(mkdtempSync(join(tmpdir(), "vetinari-stop-now-killed-green-")));
  const outcomes = await queueKilledByStop(cfg, "SIGTERM", () => cfg.log.log("green", { taskId: "101", branch: "agent/101", commits: [] }));

  assert.deepEqual(outcomes, { "101": "green" });
  assert.equal(hasParked(cfg, "101"), false, "no parked record is written for a green");
  assert.ok(!readEventLog(cfg).some((e) => e.event === "parked" || e.event === "failed"));
});

test("a child a --now stop kills after it parked keeps that park (#464)", async () => {
  const cfg = harnessCfg(mkdtempSync(join(tmpdir(), "vetinari-stop-now-killed-parked-")));
  const outcomes = await queueKilledByStop(cfg, "SIGTERM", () => {
    seedParkedRecord(cfg, "101");
    cfg.log.log("parked", { taskId: "101", reason: "question" });
  });

  assert.deepEqual(outcomes, { "101": "parked" });
  assert.equal(readParked(cfg, "101", { requireSession: false }).reason, "question");
  assert.equal(readEventLog(cfg).filter((e) => e.event === "parked").length, 1, "the child's own park is the only one");
});

test("a verdict logged before the member's latest spawn does not decide a child a --now stop kills (#464)", async () => {
  const cfg = harnessCfg(mkdtempSync(join(tmpdir(), "vetinari-stop-now-killed-stale-")));
  // An earlier run of 101 went green and was not landed; this spawn is a fresh run of it.
  cfg.log.log("spawn", { taskId: "101", running: 1, left: 0 });
  cfg.log.log("green", { taskId: "101", branch: "agent/101", commits: [] });
  const outcomes = await queueKilledByStop(cfg, "SIGTERM");

  assert.deepEqual(outcomes, { "101": "parked" });
  assert.equal(readParked(cfg, "101", { requireSession: false }).reason, "stopped");
});

test("a --now stop that kills a child after it logged failed still ends the campaign failed (#464)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-stop-now-killed-failed-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  const kids = killedChildren();
  const spawnRun: RunSpawner = (id, start) => {
    cfg.log.log("failed", { taskId: id, detail: "agent error" });
    return kids.spawnRun(id, start);
  };
  const stop = stopDeps(gitFreeDeps(cfg, spawnRun), () => setImmediate(kids.releaseAll));
  const running = silenceConsole(() => campaign(cfg, [["101"]], host, undefined, {}, stop.deps));
  while (kids.spawned.length < 1) await tick();
  stop.h.fire("SIGTERM");

  assert.equal(await running, "failed");
  const events = readEventLog(cfg);
  assert.ok(events.some((e) => e.event === "campaign-failed"));
  assert.ok(!events.some((e) => e.event === "campaign-parked"));
  assert.ok(events.some((e): e is FailedEvent => e.event === "failed" && e.detail === "error(SIGTERM)"));
  assert.equal(hasParked(cfg, "101"), false);
});

test("a --now stop spawns no queued member — with a ceiling of one the second member never starts (#403)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-stop-now-ceiling-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 1, weight: 1 };
  const kids = signalledChildren(cfg);
  const stop = stopDeps(gitFreeDeps(cfg, kids.spawnRun), () => setImmediate(kids.releaseAll));
  const running = silenceConsole(() => campaign(cfg, [["101", "102"]], host, undefined, {}, stop.deps));
  while (kids.spawned.length < 1) await tick();
  stop.h.fire("SIGTERM");

  assert.equal(await running, "parked");
  assert.deepEqual(kids.spawned, ["101"]);
  assert.ok(!readEventLog(cfg).some((e) => e.event === "spawn" && (e as SpawnEvent).taskId === "102"));
});

test("a --now stop while an answered member re-runs after the grace window signals it and parks `stopped` (#461)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-stop-now-readmit-"));
  const cfg = harnessCfg(dir);
  cfg.parkGraceSeconds = 30;
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  let readmitted: (() => void) | undefined;
  const spawnRun: RunSpawner = (id) => {
    if (id === "101") return Promise.resolve(0);
    if (!readmitted && !hasParked(cfg, "102")) {
      seedParkedRecord(cfg, "102"); // the first run parks on a question
      return Promise.resolve(2);
    }
    // The re-admitted run stays in flight until it is signalled, then parks itself `stopped`.
    return new Promise((resolve) => {
      readmitted = () => {
        writeStoppedRecord(cfg, "102");
        resolve(2);
      };
    });
  };
  const integrated: string[][] = [];
  const stop = stopDeps(
    {
      ...gitFreeDeps(cfg, spawnRun),
      integrate: async (_cfg, greens) => {
        integrated.push(greens);
        return { merged: greens, alreadyMerged: [], conflicts: [], mergeFailed: [] };
      },
      grace: async (c, ids) => {
        for (const id of ids) answerParked(c, id, "use approach A");
      },
    },
    () => setImmediate(() => readmitted?.()),
  );
  const running = silenceConsole(() => campaign(cfg, [["101", "102"], ["103"]], host, undefined, {}, stop.deps));
  while (!readmitted) await tick();
  stop.h.fire("SIGTERM");

  assert.equal(await running, "parked");
  assert.deepEqual(stop.h.signalled, ["SIGTERM"], "the re-admitted run was signalled");
  assert.deepEqual(integrated, [], "a --now stop never integrates the wave");
  const parked = readEventLog(cfg).filter((e): e is CampaignParkedEvent => e.event === "campaign-parked");
  assert.deepEqual(
    parked.map((p) => [p.index, p.reason]),
    [[0, "stopped"]],
  );
});

test("a graceful stop during the grace window ends the wait: the waiter is told the campaign is stopping (#461)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-stop-grace-"));
  const cfg = harnessCfg(dir);
  cfg.parkGraceSeconds = 30;
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  const spawnRun: RunSpawner = async (id) => {
    if (id === "102") {
      seedParkedRecord(cfg, "102");
      return 2;
    }
    return 0;
  };
  const seen: boolean[] = [];
  const stop = stopDeps({
    ...gitFreeDeps(cfg, spawnRun),
    grace: async (_c, _ids, _s, stopping) => {
      seen.push(stopping());
      stop.h.fire("SIGINT");
      seen.push(stopping());
    },
  });

  assert.equal(await silenceConsole(() => campaign(cfg, [["101", "102"], ["103"]], host, undefined, {}, stop.deps)), "parked");
  assert.deepEqual(seen, [false, true]);
});

test("graceWaitForAnswer resolves as soon as the campaign is stopping, without waiting out the window (#461)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-grace-stopping-"));
  const cfg = harnessCfg(dir);
  seedParkedRecord(cfg, "102");
  let stopping = false;
  setTimeout(() => (stopping = true), 50);
  const t0 = Date.now();
  await graceWaitForAnswer(cfg, ["102"], 30, () => stopping);
  assert.ok(Date.now() - t0 < 5000, "the 30s window was cut short");
});

test("graceWaitForAnswer resolves as soon as an answer is delivered to a waited-on record mid-window", async () => {
  const cfg = harnessCfg(mkdtempSync(join(tmpdir(), "vetinari-grace-answer-lands-")));
  seedParkedRecord(cfg, "102");
  seedParkedRecord(cfg, "103");
  setTimeout(() => answerParked(cfg, "103", "use approach A"), 50);
  const t0 = Date.now();
  await graceWaitForAnswer(cfg, ["102", "103"], 30, () => false);
  assert.ok(Date.now() - t0 < 5000, "the 30s window was cut short by the answer");
  assert.ok(hasParked(cfg, "103"), "the answer is delivered into the record, which stays");
});

test("graceWaitForAnswer resolves at the deadline when no answer lands", async () => {
  const cfg = harnessCfg(mkdtempSync(join(tmpdir(), "vetinari-grace-deadline-")));
  seedParkedRecord(cfg, "102");
  const t0 = Date.now();
  await graceWaitForAnswer(cfg, ["102"], 1.2, () => false);
  const waited = Date.now() - t0;
  assert.ok(waited >= 1150 && waited < 5000, `the full window ran, then the wait ended (${waited}ms)`);
});

test("grace window: an answered member is re-admitted, an `outdated-agent` member is never waited on or re-admitted even when answered (#444)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-grace-outdated-answered-"));
  const cfg = harnessCfg(dir);
  cfg.parkGraceSeconds = 30;
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  const spawns: string[] = [];
  const spawnRun: RunSpawner = async (id) => {
    spawns.push(id);
    if (id === "103") {
      writeOutdatedAgentRecord(cfg, "103");
      return 2;
    }
    if (spawns.filter((s) => s === "102").length === 1) {
      seedParkedRecord(cfg, "102");
      return 2;
    }
    clearParked(cfg, "102"); // the re-admitted child consumes the answered record
    return 0;
  };
  const waitedOn: string[][] = [];
  const deps: CampaignDeps = {
    ...gitFreeDeps(cfg, spawnRun),
    grace: async (c, ids) => {
      waitedOn.push(ids);
      answerParked(c, "102", "use approach A");
      answerParked(c, "103", "rebuilt");
    },
  };

  assert.equal(await silenceConsole(() => campaign(cfg, [["101", "102", "103"]], host, "harness", {}, deps)), "parked");
  assert.deepEqual(waitedOn, [["102"]], "only the answerable member is waited on");
  assert.deepEqual(spawns.sort(), ["101", "102", "102", "103"], "102 re-admitted; 103 held on its record");
});

test("grace window: a stop requested during the wait re-admits nothing, even a member answered in it (#461)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-grace-stop-answered-"));
  const cfg = harnessCfg(dir);
  cfg.parkGraceSeconds = 30;
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  const spawns: string[] = [];
  const spawnRun: RunSpawner = async (id) => {
    spawns.push(id);
    if (id === "102") {
      seedParkedRecord(cfg, "102");
      return 2;
    }
    return 0;
  };
  const stop = stopDeps({
    ...gitFreeDeps(cfg, spawnRun),
    grace: async (c, ids) => {
      for (const id of ids) answerParked(c, id, "use approach A");
      stop.h.fire("SIGINT");
    },
  });

  assert.equal(await silenceConsole(() => campaign(cfg, [["101", "102"], ["103"]], host, undefined, {}, stop.deps)), "parked");
  assert.deepEqual(spawns.sort(), ["101", "102"], "the answered member waits for the next run, not this one");
  assert.ok(isAnswered(cfg, "102"), "its answer is kept for the redrive to consume");
});

test("childSpawnOptions puts a child run in its own process group and carries VETINARI_CHILD (#403)", () => {
  const opts = childSpawnOptions({ PATH: "/bin" }, { kind: "resume", session: "s1" });
  assert.equal(opts.detached, true);
  assert.equal(opts.env?.VETINARI_CHILD, "1");
  assert.equal(opts.env?.PATH, "/bin");
  assert.equal(opts.env?.VETINARI_RESUME_SESSION, "s1");
});

test("a wave held by a `stopped` member (no operator stop) points at redrive, never at answering it (#441)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-member-stopped-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  // 102's run was signalled outside vetinari: it parked itself `stopped` and exited 2; 101 went green.
  const childRun: CampaignDeps["spawnRun"] = async (id) => {
    if (id === "102") {
      writeStoppedRecord(cfg, "102");
      return 2;
    }
    return 0;
  };

  let outcome: string | undefined;
  const lines = await captureLines(async () => {
    outcome = await campaign(cfg, [["101", "102"], ["201"]], host, undefined, {}, gitFreeDeps(cfg, childRun));
  });

  assert.equal(outcome, "parked");
  const parked = readEventLog(cfg).filter((e): e is CampaignParkedEvent => e.event === "campaign-parked");
  assert.deepEqual(
    parked.map((p) => [p.index, p.reason]),
    [[0, "stopped"]],
  );
  const stopLine = lines.find((l) => l.includes("campaign parked at wave 1/2"));
  assert.ok(stopLine, `no stop line printed: ${lines.join("\n")}`);
  assert.match(stopLine, /#102/);
  assert.match(stopLine, /`vetinari redrive`/);
  assert.ok(!stopLine.includes("vetinari answer"), stopLine);
  assert.ok(!stopLine.includes("awaiting a human"), stopLine);

  const notice = listOutbox(cfg).find((n) => n.event === "campaign-parked");
  assert.ok(notice, "a campaign-parked notice was enqueued");
  assert.equal(notice.category, "failure");
  assert.match(notice.text, /#102/);
  assert.match(notice.text, /Recover:.*`vetinari redrive`/);
  assert.ok(!/answer/i.test(notice.text), notice.text);
  assert.ok(!/by an operator/i.test(notice.text), notice.text);
});

test("a wave held on a question says the answer resumes the campaign, never to redrive after answering (#688)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-question-hold-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  // 102 blocked on a question: it parked itself and exited 2; 101 went green.
  const childRun: CampaignDeps["spawnRun"] = async (id) => {
    if (id !== "102") return 0;
    writeParkedRecord(cfg, { taskId: "102", reason: "question", branch: "agent/102", question: "which way?" });
    return 2;
  };

  const lines = await captureLines(() => campaign(cfg, [["101", "102"], ["201"]], host, undefined, {}, gitFreeDeps(cfg, childRun)));

  const recover = lines.flatMap((l) => l.split("\n")).find((l) => l.startsWith("recover:"));
  assert.ok(recover, `no recover line printed: ${lines.join("\n")}`);
  assert.ok(recover.includes("(the campaign resumes on its own)"), recover);
  const beforePrune = recover.slice(0, recover.indexOf("`vetinari prune 102`"));
  assert.ok(!beforePrune.includes("vetinari redrive"), recover);
  const notice = listOutbox(cfg).find((n) => n.event === "campaign-parked");
  assert.ok(notice?.text.includes(`Recover: ${recover.slice("recover: ".length)}`), notice?.text);
});

/** A wave whose green 640 collides at merge on both passes (so it parks `conflict`) and strands 701 in
 * the next wave; `second` is the retry's integration pass, which may also gate the base red. */
const strandingConflictDeps = (cfg: ResolvedConfig, second: Partial<IntegrateResult>, exitOf: (id: string) => number): CampaignDeps => {
  cfg.blockedBy = (id: string) => (id.replace(/^#/, "") === "701" ? ["640"] : []);
  let pass = 0;
  return {
    ...gitFreeDeps(cfg, async (id) => exitOf(id)),
    integrate: async (_cfg, greens) => {
      const conflicts = [{ taskId: "640", paths: ["f.txt"], base: "abc1234", detail: "CONFLICT" }];
      pass++;
      const none = { alreadyMerged: [], mergeFailed: [] };
      return pass === 1 ? { merged: greens.filter((g) => g !== "640"), conflicts, ...none } : { merged: [], conflicts, ...none, ...second };
    },
  };
};

for (const [ending, second, exitOf] of [
  ["failed", {}, (id: string) => (id === "102" ? 1 : 0)],
  ["red-base", { parked: { reason: "red-base", detail: "GATE FAILED" } }, () => 0],
] as const) {
  test(`a ${ending} wave beside a conflict-parked green runs no stranded check — no prune, no auto-prune notice (#688)`, async () => {
    for (const autoPrune of [false, true]) {
      const dir = mkdtempSync(join(tmpdir(), `vetinari-${ending}-conflict-`));
      const cfg = harnessCfg(dir);
      const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
      const deps = strandingConflictDeps(cfg, second, exitOf);
      const outcome = await silenceConsole(() => campaign(cfg, [["101", "102", "640"], ["701"]], host, undefined, { autoPrune }, deps));
      assert.equal(outcome, ending === "failed" ? "failed" : "parked");
      assert.ok(!readEventLog(cfg).some((e) => e.event === "prune"), `a prune was logged (autoPrune ${autoPrune})`);
      assert.ok(!listOutbox(cfg).some((n) => n.event === "prune"), `an auto-prune notice went out (autoPrune ${autoPrune})`);
      if (ending === "red-base") {
        const parked = readEventLog(cfg).filter((e): e is CampaignParkedEvent => e.event === "campaign-parked");
        assert.deepEqual(
          parked.map((p) => p.reason),
          ["red-base"],
        );
      }
    }
  });
}

test("redrive after a stop re-runs the stopped member and lands the banked green without rerunning it (#403)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-stop-redrive-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  // A --now stop at wave 0: 101 parked itself `stopped` (its record on disk); 102 had gone green.
  cfg.log.log("campaign-start", { waves: [["101", "102"]], slots: 4 });
  cfg.log.log("wave-start", { index: 0, tasks: ["101", "102"] });
  cfg.log.log("green", { taskId: "102", branch: "agent/102", commits: ["b"] });
  cfg.log.log("stop-requested", { index: 0 });
  cfg.log.log("parked", { taskId: "101", reason: "stopped", detail: "SIGTERM" });
  writeStoppedRecord(cfg, "101");
  cfg.log.log("campaign-parked", { index: 0, reason: "stopped", detail: "stopped by an operator (SIGTERM)" });

  const spawned: string[] = [];
  const integrated: string[][] = [];
  const ok = await silenceConsole(() => campaign(cfg, [], host, undefined, { resume: true }, recordingDeps(cfg, spawned, integrated)));
  assert.equal(ok, "done");
  assert.deepEqual(spawned, ["101"], "the stopped member re-runs; the green one does not");
  assert.deepEqual(integrated, [["101", "102"]]);
});

const writeOutdatedAgentRecord = (cfg: ResolvedConfig, taskId: string) => {
  mkdirSync(cfg.parkedDir, { recursive: true });
  writeFileSync(
    join(cfg.parkedDir, `${taskId}.json`),
    JSON.stringify({
      taskId,
      reason: "outdated-agent",
      detail: "API Error: 400 Claude Code 2.1.239 does not support this model; version 2.1.280 or newer is required.",
      branch: `agent/${taskId}`,
      question: "rebuild",
      parkedAt: "2026-10-04T00:00:00Z",
    }),
  );
};

test("a wave held by an `outdated-agent` member parks `outdated-agent` — even beside a question — and points at `vetinari build`, then redrive (#444)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-outdated-agent-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  const childRun: CampaignDeps["spawnRun"] = async (id) => {
    if (id === "102") writeOutdatedAgentRecord(cfg, "102");
    if (id === "103") seedParkedRecord(cfg, "103");
    return id === "101" ? 0 : 2;
  };

  let outcome: string | undefined;
  const lines = await captureLines(async () => {
    outcome = await campaign(cfg, [["101", "102", "103"], ["201"]], host, undefined, {}, gitFreeDeps(cfg, childRun));
  });

  assert.equal(outcome, "parked");
  const parked = readEventLog(cfg).filter((e): e is CampaignParkedEvent => e.event === "campaign-parked");
  assert.deepEqual(
    parked.map((p) => [p.index, p.reason]),
    [[0, "outdated-agent"]],
  );
  const stopLine = lines.find((l) => l.includes("campaign parked at wave 1/2"));
  assert.ok(stopLine, `no stop line printed: ${lines.join("\n")}`);
  assert.match(stopLine, /#102/);
  assert.match(stopLine, /`vetinari build` for the default Docker image\), then `vetinari redrive`/);
  assert.ok(!stopLine.includes("vetinari answer"), stopLine);

  const notice = listOutbox(cfg).find((n) => n.event === "campaign-parked");
  assert.ok(notice, "a campaign-parked notice was enqueued");
  assert.match(notice.text, /#102/);
  assert.match(notice.text, /too old for the model/);
  assert.match(notice.text, /Recover:.*`vetinari build`.*`vetinari redrive`/);
});

test("grace window: a wave whose only parked member is `outdated-agent` skips the wait (#444)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-outdated-agent-grace-"));
  const cfg = harnessCfg(dir);
  cfg.parkGraceSeconds = 30;
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  let graceCalls = 0;
  const deps: CampaignDeps = {
    ...gitFreeDeps(cfg, async (id) => {
      if (id === "102") {
        writeOutdatedAgentRecord(cfg, "102");
        return 2;
      }
      return 0;
    }),
    grace: async () => {
      graceCalls++;
    },
  };

  const ok = await silenceConsole(() => campaign(cfg, [["101", "102"]], host, "harness", {}, deps));

  assert.equal(ok, "parked");
  assert.equal(graceCalls, 0, "nothing answerable to wait for");
  assert.ok(!readEventLog(cfg).some((e) => e.event === "grace-wait"));
});

test("a redrive re-runs an `outdated-agent` member rather than holding the wave on its record (#444)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-outdated-agent-redrive-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  cfg.log.log("campaign-start", { waves: [["101", "102"]], slots: 4 });
  cfg.log.log("wave-start", { index: 0, tasks: ["101", "102"] });
  cfg.log.log("green", { taskId: "102", branch: "agent/102", commits: ["b"] });
  cfg.log.log("parked", { taskId: "101", reason: "outdated-agent", detail: "API Error: 400" });
  writeOutdatedAgentRecord(cfg, "101");
  cfg.log.log("campaign-parked", { index: 0, reason: "outdated-agent", detail: "parked, awaiting a human: 101" });

  const spawned: string[] = [];
  const integrated: string[][] = [];
  const ok = await silenceConsole(() => campaign(cfg, [], host, undefined, { resume: true }, recordingDeps(cfg, spawned, integrated)));
  assert.equal(ok, "done");
  assert.deepEqual(spawned, ["101"], "the outdated-agent member re-runs; the green one does not");
  assert.deepEqual(integrated, [["101", "102"]]);
});

test("a wave with a failed member still ends campaign-failed beside an `outdated-agent` member (#444)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-outdated-agent-failed-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  const childRun: CampaignDeps["spawnRun"] = async (id) => {
    if (id === "102") {
      writeOutdatedAgentRecord(cfg, "102");
      return 2;
    }
    return 1;
  };

  const ok = await silenceConsole(() => campaign(cfg, [["101", "102"]], host, undefined, {}, gitFreeDeps(cfg, childRun)));

  assert.equal(ok, "failed");
  const events = readEventLog(cfg);
  assert.ok(events.some((e) => e.event === "campaign-failed"));
  assert.ok(!events.some((e) => e.event === "campaign-parked"));
});

test("a live prune that would empty a slot-starved in-flight wave keeps its members, so the next wave still runs (#651)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-prune-starved-"));
  // 102 is blocked by 101, so pruning 101 closes over the whole in-flight wave [101, 102].
  const cfg = { ...harnessCfg(dir), blockedBy: async (id: string) => (id === "102" ? ["101"] : []) } as ResolvedConfig;
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 1, weight: 1 };
  // Another project's live campaign holds the host's only slot, so wave 1 opens with every member unstarted.
  const other = { pid: process.ppid };
  registerProject(host.configDir, "other", 1, "campaign", 1, other);
  assert.ok(acquireSlot(host.configDir, 1, "other", 1, other));

  const spawned: string[] = [];
  const spawnRun: CampaignDeps["spawnRun"] = async (id) => {
    spawned.push(id);
    return 0;
  };
  const run = silenceConsole(() => campaign(cfg, [["101", "102"], ["103"]], host, "starved", {}, gitFreeDeps(cfg, spawnRun)));

  while (!readEventLog(cfg).some((e) => e.event === "wave-start")) await new Promise((r) => setTimeout(r, 10));
  const pruned = await runPrune(cfg, "101", { liveCampaign: true }, { ...defaultPruneDeps, repoOf: () => undefined });
  releaseSlot(host.configDir, other);
  deregisterProject(host.configDir, other);

  assert.equal(await run, "done");
  assert.equal(pruned.mode, "prune");
  assert.deepEqual(spawned.sort(), ["101", "102", "103"], "the wave after the in-flight one still runs");
  const done = readEventLog(cfg).find((e): e is CampaignDoneEvent => e.event === "campaign-done");
  assert.equal(done?.waves, 2, "campaign-done covers both waves");
});

test("a prune of a crashed campaign's in-flight wave (no live flag) drops its unstarted members, and a resume runs the next wave (#651)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-prune-crashed-"));
  const cfg = { ...harnessCfg(dir), blockedBy: async (id: string) => (id === "102" ? ["101"] : []) } as ResolvedConfig;
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 1, weight: 1 };
  // The campaign opened wave 1 and died before spawning anything.
  cfg.log.log("campaign-start", { waves: [["101", "102"], ["103"]], slots: 1 });
  cfg.log.log("wave-start", { index: 0, tasks: ["101", "102"] });

  const pruned = await runPrune(cfg, "101", {}, { ...defaultPruneDeps, repoOf: () => undefined });
  assert.deepEqual(pruned.mode === "prune" && pruned.dropped, ["101", "102"]);
  assert.equal((readEventLog(cfg).find((e) => e.event === "prune") as { keepInFlight?: boolean }).keepInFlight, undefined);

  const spawned: string[] = [];
  const spawnRun: CampaignDeps["spawnRun"] = async (id) => {
    spawned.push(id);
    return 0;
  };
  assert.equal(await silenceConsole(() => campaign(cfg, [], host, undefined, { resume: true }, gitFreeDeps(cfg, spawnRun))), "done");
  assert.deepEqual(spawned, ["103"]);
});

test("a redrive after a manual prune of a conflict-parked target neither spawns nor re-integrates it, and closes the wave (#559)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-redrive-pruned-conflict-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  cfg.log.log("campaign-start", { waves: [["101", "701"]], slots: 4 });
  cfg.log.log("wave-start", { index: 0, tasks: ["101", "701"] });
  cfg.log.log("merged", { taskId: "101" });
  cfg.log.log("green", { taskId: "701", branch: "agent/701", commits: ["a"] });
  cfg.log.log("parked", { taskId: "701", reason: "conflict" });
  cfg.log.log("campaign-parked", { index: 0, reason: "conflict", detail: "701 conflict" });
  // The operator follows the conflict notice's advice: `prune 701`. 101 survives, so wave 0 does too.
  cfg.log.log("prune", { target: "701", removed: ["701"], dropped: ["701"], dropTarget: true });

  const spawned: string[] = [];
  const integrated: string[][] = [];
  const ok = await silenceConsole(() => campaign(cfg, [], host, undefined, { resume: true }, recordingDeps(cfg, spawned, integrated)));

  assert.equal(ok, "done");
  assert.ok(!spawned.includes("701"), "the pruned target is not respawned");
  assert.ok(
    integrated.every((greens) => !greens.includes("701")),
    "the pruned target's conflicting merge is not retried",
  );
  const events = readEventLog(cfg);
  assert.ok(
    events.some((e) => e.event === "wave-done" && e.index === 0),
    "the redrive closed wave 0",
  );
  assert.ok(reduceCampaign(events).closedWaves.has(0));
});

test("a redrive after a manual prune of a failed target neither spawns nor re-integrates it, and closes the wave (#703)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-redrive-pruned-failed-"));
  const cfg = harnessCfg(dir);
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  cfg.log.log("campaign-start", { waves: [["101", "701"], ["702"]], slots: 4 });
  cfg.log.log("wave-start", { index: 0, tasks: ["101", "701"] });
  cfg.log.log("merged", { taskId: "101" });
  cfg.log.log("green", { taskId: "701", branch: "agent/701", commits: ["a"] });
  cfg.log.log("failed", { taskId: "701", detail: "Merge with strategy ort failed." });
  cfg.log.log("campaign-failed", { index: 0, detail: "701 failed" });
  // The operator follows the failure notice's advice: `prune 701`, which takes its dependent 702 too.
  cfg.log.log("prune", { target: "701", removed: ["701", "702"], dropped: ["702"], dropTarget: true });
  // A redrive that ran before the fix still re-entered 701 and failed it again (#703's report).
  cfg.log.log("wave-start", { index: 0, tasks: ["101", "701"] });
  cfg.log.log("merged", { taskId: "101", branch: "agent/101", alreadyMerged: true });
  cfg.log.log("failed", { taskId: "701", detail: "Merge with strategy ort failed." });
  cfg.log.log("campaign-failed", { index: 0, detail: "701 failed" });

  const spawned: string[] = [];
  const integrated: string[][] = [];
  const ok = await silenceConsole(() => campaign(cfg, [], host, undefined, { resume: true }, recordingDeps(cfg, spawned, integrated)));

  assert.equal(ok, "done");
  assert.ok(!spawned.includes("701"), "the pruned target is not respawned");
  assert.ok(
    integrated.every((greens) => !greens.includes("701")),
    "the pruned target's failed merge is not retried",
  );
  const events = readEventLog(cfg);
  assert.ok(reduceCampaign(events).closedWaves.has(0));
});

// ── the vetinari-paths check through a campaign (#607) ──
// The real `integrateGreens` runs in a scratch repo: member 101's branch edits `vetinari/config.mts`,
// and the campaign resolves what its brief declares from the live issue on each integration pass.

/** A scratch repo on `main` seeded with `vetinari/config.mts` and `src/a.ts`; `agent/101` commits `change`. */
function repoWithVetinariMember(change: (dir: string) => void): string {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-paths-campaign-"));
  const git = (args: string[]) => execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" });
  execFileSync("git", ["-C", dir, "-c", "init.defaultBranch=main", "init", "-q"]);
  git(["config", "user.email", "test@example.com"]);
  git(["config", "user.name", "test"]);
  writeFileSync(join(dir, ".gitignore"), ".vetinari.local/\n");
  mkdirSync(join(dir, "vetinari"));
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "vetinari", "config.mts"), "export default {};\n");
  writeFileSync(join(dir, "src", "a.ts"), "base\n");
  git(["add", "-A"]);
  git(["commit", "-qm", "seed"]);
  git(["checkout", "-q", "-b", "agent/101"]);
  change(dir);
  git(["add", "-A"]);
  git(["commit", "-qm", "101"]);
  git(["checkout", "-q", "main"]);
  return dir;
}

/**
 * Run a one-member campaign over `dir` with the real `integrateGreens` (base gate stubbed green).
 * `issue` is the live tracker body; `onRetry` runs when the member is re-admitted; `fileSet`, when
 * given, is the campaign's `cfg.fileSet`. Returns the outcome, every spawn, and the `fetchTask`
 * calls made while integrating.
 */
async function vetinariPathsCampaign(dir: string, issue: { body: string }, onRetry: () => void = () => {}, fileSet?: FileSetOf) {
  const cfg = harnessCfg(dir);
  cfg.baseBranch = "main";
  if (fileSet) cfg.fileSet = fileSet;
  let integrating = false;
  const fetchedWhileIntegrating: string[] = [];
  cfg.fetchTask = async (id: string) => {
    if (integrating) fetchedWhileIntegrating.push(id);
    return JSON.stringify({ title: "member 101", body: issue.body, comments: [] });
  };
  const spawns: { taskId: string; prompt?: string }[] = [];
  const deps: CampaignDeps = {
    ...gitFreeDeps(cfg, async (taskId, start) => {
      const prompt = start.kind === "reenter" ? start.prompt : undefined;
      spawns.push({ taskId, prompt });
      if (prompt) onRetry();
      return 0;
    }),
    integrate: async (c, greens, _deps, index, opts) => {
      integrating = true;
      try {
        return await integrateGreens(c, greens, { gate: async () => ({ green: true, report: "" }) }, index, opts);
      } finally {
        integrating = false;
      }
    },
  };
  const host: HostCeiling = { configDir: join(dir, "host"), ceiling: 4, weight: 1 };
  const prevCwd = process.cwd();
  process.chdir(dir);
  try {
    const outcome = await silenceConsole(() => campaign(cfg, [["101"]], host, "paths", {}, deps));
    return { cfg, outcome, spawns, fetchedWhileIntegrating };
  } finally {
    process.chdir(prevCwd);
  }
}

const editsVetinariConfig = (d: string) => writeFileSync(join(d, "vetinari", "config.mts"), "export default { evil: true };\n");
const showOnMain = (dir: string, path: string) => execFileSync("git", ["-C", dir, "show", `main:${path}`], { encoding: "utf8" });

test("an undeclared vetinari/ change is re-admitted once with a drop-it prompt, then parks `conflict` with the gate's question — prose citing the path declares nothing (#607)", async () => {
  const dir = repoWithVetinariMember(editsVetinariConfig);
  // No marker line: the body only mentions the path in prose, which the resolver's whole-body
  // fallback would cite — but only an explicit marker line declares.
  const { cfg, outcome, spawns, fetchedWhileIntegrating } = await vetinariPathsCampaign(dir, {
    body: "Tidy `vetinari/config.mts` while you are there.",
  });

  assert.equal(outcome, "parked");
  assert.equal(showOnMain(dir, "vetinari/config.mts"), "export default {};\n", "the change never stayed on the base");
  // Spawned once, re-admitted once with the vetinari-paths prompt.
  assert.deepEqual(
    spawns.map((s) => s.taskId),
    ["101", "101"],
  );
  const retryPrompt = spawns[1].prompt ?? "";
  assert.ok(retryPrompt.includes("vetinari/config.mts"), "the retry prompt names the path");
  assert.match(retryPrompt, /Drop those changes from your branch/);
  const events = readEventLog(cfg);
  const readmits = events.filter((e) => e.event === "re-admit") as any[];
  assert.deepEqual(
    readmits.map((e) => [e.taskId, e.gate, e.paths]),
    [["101", VETINARI_PATHS_GATE, ["vetinari/config.mts"]]],
  );
  assert.deepEqual(
    events.filter((e) => e.event === "merged"),
    [],
  );
  // The retry left the change in place, so its pass failed the check again and parked.
  const rec = listParked(cfg).find((r) => r.taskId === "101");
  assert.equal(rec?.reason, "conflict");
  assert.equal(
    rec?.question,
    "Merge of agent/101 changes vetinari/config.mts, which #101's brief doesn't declare — declare them on the issue's marker line and `vetinari redrive`, or merge it by hand.",
  );
  // The live issue was read on each pass — never cached from the plan.
  assert.deepEqual(fetchedWhileIntegrating, ["101", "101"]);
});

test("declaring the path on the live issue after a vetinari-paths failure merges it on the next pass (#607)", async () => {
  const dir = repoWithVetinariMember(editsVetinariConfig);
  const issue = { body: "Touches (existing files): `src/a.ts`" };
  const { cfg, outcome, spawns } = await vetinariPathsCampaign(dir, issue, () => {
    // A human declares the path on the issue's marker line while the member is re-admitted.
    issue.body = "Touches (existing files): `src/a.ts`, `vetinari/config.mts`";
  });

  assert.equal(outcome, "done");
  assert.equal(spawns.length, 2, "the first pass failed the check and re-admitted the member");
  assert.equal(showOnMain(dir, "vetinari/config.mts"), "export default { evil: true };\n");
  assert.deepEqual(
    readEventLog(cfg)
      .filter((e) => e.event === "merged")
      .map((e: any) => e.taskId),
    ["101"],
  );
  assert.equal(listParked(cfg).length, 0);
});

test("a package-scoped project declares a vetinari/ file on its marker line, and the member merges (#664)", async () => {
  const dir = repoWithVetinariMember(editsVetinariConfig);
  const { cfg, outcome, spawns } = await vetinariPathsCampaign(
    dir,
    { body: "Touches (existing files): `vetinari/config.mts`" },
    undefined,
    packageScopedFileSet(dir),
  );

  assert.equal(outcome, "done");
  assert.equal(spawns.length, 1, "never re-admitted");
  assert.equal(showOnMain(dir, "vetinari/config.mts"), "export default { evil: true };\n");
  const events = readEventLog(cfg);
  assert.deepEqual(
    events.filter((e) => e.event === "re-admit"),
    [],
  );
  assert.deepEqual(
    events.filter((e) => e.event === "merged").map((e: any) => e.taskId),
    ["101"],
  );
});

/** The campaign failed the vetinari-paths check on `vetinari/config.mts` and kept the change off the base. */
function assertVetinariPathsFailure(dir: string, cfg: ResolvedConfig, outcome: string) {
  assert.equal(outcome, "parked");
  assert.equal(showOnMain(dir, "vetinari/config.mts"), "export default {};\n", "the change never stayed on the base");
  const events = readEventLog(cfg);
  assert.deepEqual(
    events.filter((e) => e.event === "re-admit").map((e: any) => [e.taskId, e.gate, e.paths]),
    [["101", VETINARI_PATHS_GATE, ["vetinari/config.mts"]]],
  );
  assert.deepEqual(
    events.filter((e) => e.event === "merged"),
    [],
  );
}

test("a package-scoped project whose marker line cites only a src/ file still fails the vetinari-paths check (#664)", async () => {
  const dir = repoWithVetinariMember(editsVetinariConfig);
  const { cfg, outcome } = await vetinariPathsCampaign(
    dir,
    { body: "Touches (existing files): `src/a.ts`" },
    undefined,
    packageScopedFileSet(dir),
  );
  assertVetinariPathsFailure(dir, cfg, outcome);
});

test("the vetinari-paths check never consults the project's own resolver (#664)", async () => {
  const dir = repoWithVetinariMember(editsVetinariConfig);
  // A resolver that would declare the vetinari/ file from any ticket, marker cite or not.
  const declaresEverything: FileSetOf = () => ({ files: ["src/a.ts", "vetinari/config.mts"], confident: true });
  const { cfg, outcome } = await vetinariPathsCampaign(
    dir,
    { body: "Touches (existing files): `src/a.ts`" },
    undefined,
    declaresEverything,
  );
  assertVetinariPathsFailure(dir, cfg, outcome);
});

test("a member changing only paths outside vetinari/ never has its issue fetched at integration (#607)", async () => {
  const dir = repoWithVetinariMember((d) => writeFileSync(join(d, "src", "b.ts"), "new\n"));
  const { outcome, fetchedWhileIntegrating } = await vetinariPathsCampaign(dir, { body: "no marker" });
  assert.equal(outcome, "done");
  assert.deepEqual(fetchedWhileIntegrating, []);
});

/**
 * A host repo for the baseline-branch tests (#681): `main` two commits ahead of a leftover
 * `agent/baseline` cut at its first commit, as an earlier baseline would have left it.
 */
const staleBaselineRepo = (t: TestContext) => {
  const root = mkdtempSync(join(tmpdir(), "vetinari-baseline-stale-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args: string[]) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" }).trim();
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  git("commit", "-q", "--allow-empty", "-m", "first");
  git("branch", "agent/baseline");
  git("commit", "-q", "--allow-empty", "-m", "second");
  const cfg = {
    baseBranch: "main",
    branchPrefix: "agent/",
    stateDir: join(root, ".vetinari.local"),
    gates: [{ cmd: "npm test" }],
    log: memoryLogger(),
  } as unknown as ResolvedConfig;
  const hasBaselineBranch = () => git("branch", "--list", "agent/baseline") !== "";
  return { root, git, cfg, hasBaselineBranch };
};

/** A stub sandbox whose every `exec` exits `exitCode`, or throws when `exitCode` is "throw". */
const baselineSandbox = (exitCode: number | "throw") => ({
  branch: "agent/baseline",
  run: async () => ({ iterations: [] }),
  exec: async () => {
    if (exitCode === "throw") throw new Error("container vanished");
    return { exitCode, stdout: "", stderr: "" };
  },
  close: async () => undefined,
});

test("baseline drops a leftover agent/baseline before creating its sandbox, so it is cut fresh from the base (#681)", async (t) => {
  const { root, cfg, hasBaselineBranch } = staleBaselineRepo(t);
  assert.equal(hasBaselineBranch(), true);
  let existedAtCreate: boolean | undefined;
  const deps: BaselineDeps = {
    root,
    makeSandbox: async () => {
      existedAtCreate = hasBaselineBranch();
      return baselineSandbox(0);
    },
  };
  assert.equal(await baseline(cfg, deps), true);
  assert.equal(existedAtCreate, false);
});

for (const [outcome, exitCode] of [
  ["green", 0],
  ["red", 1],
  ["a throw from the gates", "throw"],
] as const) {
  test(`baseline leaves no agent/baseline behind after ${outcome} (#681)`, async (t) => {
    const { root, git, cfg, hasBaselineBranch } = staleBaselineRepo(t);
    const deps: BaselineDeps = {
      root,
      // As sandcastle does: cut the branch from the base for the sandbox.
      makeSandbox: async () => (git("branch", "agent/baseline", "main"), baselineSandbox(exitCode)),
    };
    if (exitCode === "throw") await assert.rejects(baseline(cfg, deps), /container vanished/);
    else assert.equal(await baseline(cfg, deps), exitCode === 0);
    assert.equal(hasBaselineBranch(), false);
  });
}

test("baseline removes a leftover worktree checked out on agent/baseline before creating its sandbox (#681)", async (t) => {
  const { root, git, cfg, hasBaselineBranch } = staleBaselineRepo(t);
  // A crash leaves sandcastle's worktree on the branch, where a plain `branch -D` refuses it.
  const leftover = join(cfg.stateDir, "worktrees", "baseline");
  git("worktree", "add", "-q", leftover, "agent/baseline");
  let atCreate: { branch: boolean; worktree: boolean } | undefined;
  const deps: BaselineDeps = {
    root,
    makeSandbox: async () => {
      atCreate = { branch: hasBaselineBranch(), worktree: existsSync(leftover) };
      return baselineSandbox(0);
    },
  };
  assert.equal(await baseline(cfg, deps), true);
  assert.deepEqual(atCreate, { branch: false, worktree: false });
});

for (const [outcome, gateExit] of [
  ["green", 0],
  ["red", 1],
] as const) {
  test(`baseline on hostSandbox() runs the toolchain probe and gates on the host, in a real worktree — ${outcome} (#492)`, async (t) => {
    const { root, cfg } = staleBaselineRepo(t);
    const hostCfg = {
      ...cfg,
      sandbox: hostSandbox(),
      mounts: [],
      toolchainProbe: "git --version",
      gates: [{ cmd: `[ "$(git rev-parse --abbrev-ref HEAD)" = agent/baseline ] && exit ${gateExit}`, label: "host" }],
    } as unknown as ResolvedConfig;
    // Every gate runs under GNU `timeout`, which macOS lacks; a pass-through shim stands in for it.
    const bin = join(root, "bin");
    mkdirSync(bin);
    writeFileSync(join(bin, "timeout"), '#!/bin/sh\nshift\nexec "$@"\n', { mode: 0o755 });
    const [cwd, path] = [process.cwd(), process.env.PATH];
    process.chdir(root);
    process.env.PATH = `${bin}:${path}`;
    try {
      assert.equal(await silenceConsole(() => baseline(hostCfg, { root, makeSandbox })), gateExit === 0);
    } finally {
      process.chdir(cwd);
      process.env.PATH = path;
    }
  });
}
