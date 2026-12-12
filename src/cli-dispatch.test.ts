import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { dispatch, identityLine, parseArgs, type Command, type DispatchDeps, type ProjectCommand } from "./cli-dispatch.ts";
import { isHostCommand } from "./cli-host.ts";
import { MODES } from "./help.ts";
import { LiveCampaignRefusal, projectHasLiveCampaign, registerProject } from "./lease.ts";
import { GraftRejectedError } from "./graft.ts";
import { Refusal } from "./refusal.ts";
import { withEnv } from "./test-support.ts";
import { buildStatus } from "./dashboard-status.ts";
import { readEventLog } from "./event-log.ts";
import { formatGatewayStatus } from "./gateway.ts";
import { answerParked, listParked, writeParkedRecord, type ParkReason } from "./state.ts";
import { hostSandbox } from "./sandbox.ts";

// A spy that records each call's arguments and returns a canned value.
function spy<T>(ret?: T) {
  const calls: unknown[][] = [];
  const fn = (...args: unknown[]) => {
    calls.push(args);
    return ret as T;
  };
  return Object.assign(fn, { calls });
}

// A DispatchDeps whose every handler is a spy, so a routing test asserts on captured
// calls with no real spawn. `overrides` swaps in a return value or a throwing stub.
function makeDeps(overrides: Partial<DispatchDeps> = {}) {
  const logged: string[] = [];
  const errored: string[] = [];
  const exitCodes: number[] = [];
  const cfg = {
    project: "demo",
    stateDir: ".vetinari.local",
    listByLabel: () => [],
    log: { log: spy() },
    postComment: spy(Promise.resolve()),
  } as unknown as DispatchDeps["cfg"];
  const deps: DispatchDeps = {
    cfg,
    host: {} as DispatchDeps["host"],
    isTTY: false,
    log: (m: string) => logged.push(m),
    error: (m: string) => errored.push(m),
    setExitCode: (c: number) => exitCodes.push(c),
    exit: spy() as unknown as DispatchDeps["exit"],
    selectAgent: spy(),
    isCampaignChild: false,
    childStart: { kind: "fresh" },
    archiveLeftoverRun: spy(),
    archiveIfIdle: spy(),
    askUnderspecified: spy("drop") as unknown as DispatchDeps["askUnderspecified"],
    build: spy(Promise.resolve(true)) as unknown as DispatchDeps["build"],
    baseline: spy(Promise.resolve(true)) as unknown as DispatchDeps["baseline"],
    runLoop: spy(Promise.resolve("green")) as unknown as DispatchDeps["runLoop"],
    campaign: spy(Promise.resolve("done")) as unknown as DispatchDeps["campaign"],
    expandSelection: spy(Promise.resolve([])) as unknown as DispatchDeps["expandSelection"],
    runCampaignPlan: spy(
      Promise.resolve({ waves: [], waveArgs: "", report: "", suggestedName: "" }),
    ) as unknown as DispatchDeps["runCampaignPlan"],
    runFilesetCheck: spy(Promise.resolve([])) as unknown as DispatchDeps["runFilesetCheck"],
    runPrune: spy(
      Promise.resolve({
        mode: "prune",
        project: "demo",
        repo: undefined,
        title: undefined,
        target: "436",
        dropped: [],
        kept: [],
        keptInFlight: [],
        remaining: [],
        parkedDropped: [],
      }),
    ) as unknown as DispatchDeps["runPrune"],
    runGraft: spy(
      Promise.resolve({ project: "demo", repo: undefined, titles: {}, ids: [], rejected: [], placement: [], remaining: [], applied: true }),
    ) as unknown as DispatchDeps["runGraft"],
    runReplan: spy(
      Promise.resolve({ started: 1, current: [["102"], ["103"]], next: [["102", "103"]], unchanged: false, applied: true }),
    ) as unknown as DispatchDeps["runReplan"],
    listParked: spy([]) as unknown as DispatchDeps["listParked"],
    hasParked: spy(true) as unknown as DispatchDeps["hasParked"],
    answerParked: spy(true) as unknown as DispatchDeps["answerParked"],
    enqueueOutbound: spy() as unknown as DispatchDeps["enqueueOutbound"],
    projectHasLiveCampaign: spy(false) as unknown as DispatchDeps["projectHasLiveCampaign"],
    readEventLog: spy([]) as unknown as DispatchDeps["readEventLog"],
    readGateHistory: spy([]) as unknown as DispatchDeps["readGateHistory"],
    archiveRun: spy({ archivedLog: null, clearedOutbound: 0 }) as unknown as DispatchDeps["archiveRun"],
    requireTelegram: spy({}) as unknown as DispatchDeps["requireTelegram"],
    tgTest: spy(Promise.resolve()) as unknown as DispatchDeps["tgTest"],
    ask: spy(Promise.resolve("")) as unknown as DispatchDeps["ask"],
    tgSend: spy(Promise.resolve(1)) as unknown as DispatchDeps["tgSend"],
    runTgConnect: spy(Promise.resolve({ ok: true, written: true })) as unknown as DispatchDeps["runTgConnect"],
    findMergeCommit: spy(undefined) as unknown as DispatchDeps["findMergeCommit"],
    liveCampaignPid: spy(undefined) as unknown as DispatchDeps["liveCampaignPid"],
    signalProcess: spy() as unknown as DispatchDeps["signalProcess"],
    readImageFreshness: spy({}) as unknown as DispatchDeps["readImageFreshness"],
    readMountParentOwners: spy(undefined) as unknown as DispatchDeps["readMountParentOwners"],
    credentialsExposureWarning: spy(undefined) as unknown as DispatchDeps["credentialsExposureWarning"],
    hostHasTimeout: spy(true) as unknown as DispatchDeps["hostHasTimeout"],
    ...overrides,
  };
  return { deps, logged, errored, exitCodes, cfg };
}

/** `parseArgs` for a project command — the commands `dispatch` routes after the config load. */
function parseProjectArgs(argv: string[]): ProjectCommand {
  const cmd = parseArgs(argv);
  assert.ok(!isHostCommand(cmd), `${argv.join(" ")} is a host command, routed by dispatchHost`);
  return cmd;
}

test("parseArgs maps `build` to a build command that baselines by default", () => {
  assert.deepEqual(parseArgs(["build"]), { kind: "build", baseline: true });
});

test("parseArgs maps `build --no-baseline` to a build command that skips the baseline", () => {
  assert.deepEqual(parseArgs(["build", "--no-baseline"]), {
    kind: "build",
    baseline: false,
  });
});

test("parseArgs maps the no-argument modes to their bare command", () => {
  assert.deepEqual(parseArgs(["baseline"]), { kind: "baseline" });
  assert.deepEqual(parseArgs(["parked"]), { kind: "parked" });
  assert.deepEqual(parseArgs(["clear"]), { kind: "clear" });
  assert.deepEqual(parseArgs(["tg-test"]), { kind: "tgTest" });
});

test("parseArgs maps a bare `tg-connect` to a collect command with default flags", () => {
  assert.deepEqual(parseArgs(["tg-connect"]), {
    kind: "tgConnect",
    token: undefined,
    chat: undefined,
    noVerify: false,
    force: false,
  });
});

test("parseArgs reads tg-connect's --token/--chat (both `--flag value` and `--flag=` forms) and --no-verify/--force", () => {
  assert.deepEqual(parseArgs(["tg-connect", "--token", "T", "--chat=C", "--no-verify", "--force"]), {
    kind: "tgConnect",
    token: "T",
    chat: "C",
    noVerify: true,
    force: true,
  });
  assert.deepEqual(parseArgs(["tg-connect", "--token=T2", "--chat", "C2"]), {
    kind: "tgConnect",
    token: "T2",
    chat: "C2",
    noVerify: false,
    force: false,
  });
});

test("parseArgs maps an unknown mode to usage, and no mode at all to usage marked missing", () => {
  assert.deepEqual(parseArgs(["wat"]), { kind: "usage" });
  assert.deepEqual(parseArgs([]), { kind: "usage", missing: true });
  assert.deepEqual(parseArgs([""]), { kind: "usage", missing: true });
});

test("parseArgs maps `changelog collect` to a collect with no title (the handler defaults it)", () => {
  assert.deepEqual(parseArgs(["changelog", "collect"]), { kind: "changelog", collect: true, title: undefined });
});

test('parseArgs keeps `changelog collect --title`\'s raw value, and "" for a trailing --title', () => {
  assert.deepEqual(parseArgs(["changelog", "collect", "--title", "Wave 3"]), { kind: "changelog", collect: true, title: "Wave 3" });
  assert.deepEqual(parseArgs(["changelog", "collect", "--title"]), { kind: "changelog", collect: true, title: "" });
});

test("parseArgs maps `changelog` without `collect` to a changelog command missing its subcommand", () => {
  assert.deepEqual(parseArgs(["changelog"]), { kind: "changelog", collect: false, title: undefined });
  assert.deepEqual(parseArgs(["changelog", "fold"]), { kind: "changelog", collect: false, title: undefined });
});

test("parseArgs maps `registry remove <name>` to a removal of that pointer", () => {
  assert.deepEqual(parseArgs(["registry", "remove", "vetinari"]), { kind: "registry", remove: true, name: "vetinari" });
});

test("parseArgs maps `registry remove` with no name, and `registry` without `remove`, to the registry kind", () => {
  assert.deepEqual(parseArgs(["registry", "remove"]), { kind: "registry", remove: true, name: undefined });
  assert.deepEqual(parseArgs(["registry"]), { kind: "registry", remove: false, name: undefined });
  assert.deepEqual(parseArgs(["registry", "list", "x"]), { kind: "registry", remove: false, name: "x" });
});

test("parseArgs maps a bare `host log` to a one-shot human read with no count (the handler defaults it)", () => {
  assert.deepEqual(parseArgs(["host", "log"]), { kind: "host", log: true, limit: undefined, follow: false, json: false });
});

test("parseArgs reads `host log`'s -n raw value, --tail/-f and --json", () => {
  assert.deepEqual(parseArgs(["host", "log", "-n", "5", "--tail", "--json"]), {
    kind: "host",
    log: true,
    limit: "5",
    follow: true,
    json: true,
  });
  assert.deepEqual(parseArgs(["host", "log", "-f", "-n", "x"]), { kind: "host", log: true, limit: "x", follow: true, json: false });
  assert.deepEqual(parseArgs(["host", "log", "-n"]), { kind: "host", log: true, limit: "", follow: false, json: false });
});

test("parseArgs maps `host` without `log` to a host command missing its subcommand", () => {
  assert.deepEqual(parseArgs(["host"]), { kind: "host", log: false, limit: undefined, follow: false, json: false });
  assert.deepEqual(parseArgs(["host", "tail"]), { kind: "host", log: false, limit: undefined, follow: false, json: false });
});

test("parseArgs reads tidy's --apply and --all, each off by default", () => {
  assert.deepEqual(parseArgs(["tidy"]), { kind: "tidy", apply: false, all: false });
  assert.deepEqual(parseArgs(["tidy", "--apply"]), { kind: "tidy", apply: true, all: false });
  assert.deepEqual(parseArgs(["tidy", "--all", "--apply"]), { kind: "tidy", apply: true, all: true });
});

test("parseArgs reads gateway's install [--dry-run] and service verbs, keeping the raw tokens", () => {
  assert.deepEqual(parseArgs(["gateway", "install"]), { kind: "gateway", sub: "install", dryRun: false, args: ["install"] });
  assert.deepEqual(parseArgs(["gateway", "install", "--dry-run"]), {
    kind: "gateway",
    sub: "install",
    dryRun: true,
    args: ["install", "--dry-run"],
  });
  for (const verb of ["start", "stop", "restart", "status"])
    assert.deepEqual(parseArgs(["gateway", verb]), { kind: "gateway", sub: verb, dryRun: false, args: [verb] });
});

test("parseArgs maps a bare gateway, or any other first token, to the daemon run", () => {
  assert.deepEqual(parseArgs(["gateway"]), { kind: "gateway", sub: "daemon", dryRun: false, args: [] });
  assert.deepEqual(parseArgs(["gateway", "serve", "x"]), { kind: "gateway", sub: "daemon", dryRun: false, args: ["serve", "x"] });
});

test("parseArgs reads status's raw --port and --host, leaving an absent flag out for the handler's default", () => {
  assert.deepEqual(parseArgs(["status"]), { kind: "status", port: undefined, host: undefined });
  assert.deepEqual(parseArgs(["status", "--port", "9000", "--host", "0.0.0.0"]), { kind: "status", port: "9000", host: "0.0.0.0" });
  assert.deepEqual(parseArgs(["status", "--host", "::1"]), { kind: "status", port: undefined, host: "::1" });
  // A flag given as the last token carries "", so the handler still refuses it.
  assert.deepEqual(parseArgs(["status", "--port"]), { kind: "status", port: "", host: undefined });
  assert.deepEqual(parseArgs(["status", "--host"]), { kind: "status", port: undefined, host: "" });
});

test("parseArgs maps init and migrate to their host kinds, reading --dry-run", () => {
  assert.deepEqual(parseArgs(["init"]), { kind: "init", dryRun: false });
  assert.deepEqual(parseArgs(["init", "--dry-run"]), { kind: "init", dryRun: true });
  assert.deepEqual(parseArgs(["migrate"]), { kind: "migrate", dryRun: false });
  assert.deepEqual(parseArgs(["migrate", "--dry-run"]), { kind: "migrate", dryRun: true });
});

test("parseArgs keeps install's raw args, so the handler refuses a bad --dir (it never throws here)", () => {
  assert.deepEqual(parseArgs(["install"]), { kind: "install", args: [] });
  assert.deepEqual(parseArgs(["install", "--dir", "/opt/bin", "--force", "--dry-run"]), {
    kind: "install",
    args: ["--dir", "/opt/bin", "--force", "--dry-run"],
  });
  // `--dir` with no value, or another flag as its value, parses: the refusal is the handler's.
  assert.deepEqual(parseArgs(["install", "--dir"]), { kind: "install", args: ["--dir"] });
  assert.deepEqual(parseArgs(["install", "--dir", "--dry-run"]), { kind: "install", args: ["--dir", "--dry-run"] });
});

test("parseArgs maps bare statusline to the renderer, keeping --base-b64 raw and ignoring a stray token", () => {
  assert.deepEqual(parseArgs(["statusline"]), { kind: "statusline", sub: "render", baseB64: undefined });
  assert.deepEqual(parseArgs(["statusline", "--base-b64", "ZWNobyBoaQ=="]), { kind: "statusline", sub: "render", baseB64: "ZWNobyBoaQ==" });
  // A trailing `--base-b64` carries "" (the handler reads it as no base command).
  assert.deepEqual(parseArgs(["statusline", "--base-b64"]), { kind: "statusline", sub: "render", baseB64: "" });
  // The subcommand is the first token only: `statusline foo install` runs the renderer.
  assert.deepEqual(parseArgs(["statusline", "foo", "install"]), { kind: "statusline", sub: "render", baseB64: undefined });
});

test("parseArgs maps statusline install and uninstall, reading --run-command raw and --dry-run", () => {
  assert.deepEqual(parseArgs(["statusline", "install"]), { kind: "statusline", sub: "install", runCommand: undefined, dryRun: false });
  assert.deepEqual(parseArgs(["statusline", "install", "--run-command", "npx vetinari statusline", "--dry-run"]), {
    kind: "statusline",
    sub: "install",
    runCommand: "npx vetinari statusline",
    dryRun: true,
  });
  // A trailing `--run-command` carries "" (the handler falls back to the default).
  assert.deepEqual(parseArgs(["statusline", "install", "--run-command"]), {
    kind: "statusline",
    sub: "install",
    runCommand: "",
    dryRun: false,
  });
  assert.deepEqual(parseArgs(["statusline", "uninstall"]), { kind: "statusline", sub: "uninstall", runCommand: undefined, dryRun: false });
  assert.deepEqual(parseArgs(["statusline", "uninstall", "--dry-run", "stray"]), {
    kind: "statusline",
    sub: "uninstall",
    runCommand: undefined,
    dryRun: true,
  });
});

test("every MODES signature parses to a command — none falls through to the unknown-mode usage", () => {
  for (const { signature } of MODES) {
    const words = signature.split(/\s+/);
    const end = words.findIndex((w) => /^[[<-]/.test(w));
    const argv = end < 0 ? words : words.slice(0, end);
    const cmd = parseArgs(argv);
    assert.ok(
      !(cmd.kind === "usage" && !cmd.missing),
      `MODES lists \`${signature}\` but parseArgs has no branch for \`${argv.join(" ")}\``,
    );
  }
});

test("parseArgs maps --help, -h and help to the help command", () => {
  assert.deepEqual(parseArgs(["--help"]), { kind: "help" });
  assert.deepEqual(parseArgs(["-h"]), { kind: "help" });
  assert.deepEqual(parseArgs(["help"]), { kind: "help" });
});

test("parseArgs pulls the agent override out of `run`, leaving the task id as the positional", () => {
  assert.deepEqual(parseArgs(["run", "436", "--agent", "codex", "--effort", "high"]), {
    kind: "run",
    agent: { provider: "codex", effort: "high" },
    args: ["436"],
    json: false,
  });
});

test("parseArgs maps `run` with no task id to a run command with empty args (dispatch throws the message)", () => {
  assert.deepEqual(parseArgs(["run"]), { kind: "run", agent: {}, args: [], json: false });
});

test("parseArgs reads `run --json` and keeps the task id as the surviving positional (#299)", () => {
  assert.deepEqual(parseArgs(["run", "436", "--json"]), {
    kind: "run",
    agent: {},
    args: ["436"],
    json: true,
  });
});

test("parseArgs splits `graft` ids on whitespace/commas and reads --dry-run", () => {
  assert.deepEqual(parseArgs(["graft", "436,611", "640", "--dry-run"]), {
    kind: "graft",
    project: undefined,
    ids: ["436", "611", "640"],
    dryRun: true,
    json: false,
  });
});

test("parseArgs reads a project qualifier on graft — a leading non-issue token", () => {
  assert.deepEqual(parseArgs(["graft", "vetinari", "436", "611", "--dry-run"]), {
    kind: "graft",
    project: "vetinari",
    ids: ["436", "611"],
    dryRun: true,
    json: false,
  });
});

test("parseArgs reads NO graft qualifier when the leading non-issue token is not followed by an issue token (a malformed batch)", () => {
  // `graft "875" "876" "877"` — every token is a malformed id, not a project. The
  // leading token being non-issue is not enough to read it as a qualifier (prune's
  // rule): the token after it must look like an issue. So all three stay ids and
  // reach validation, where each is rejected as malformed rather than one becoming a
  // bogus project qualifier.
  assert.deepEqual(parseArgs(["graft", '"875"', '"876"', '"877"']), {
    kind: "graft",
    project: undefined,
    ids: ['"875"', '"876"', '"877"'],
    dryRun: false,
    json: false,
  });
});

test("parseArgs reads graft --json and keeps it out of the ids", () => {
  assert.deepEqual(parseArgs(["graft", "436", "--dry-run", "--json"]), {
    kind: "graft",
    project: undefined,
    ids: ["436"],
    dryRun: true,
    json: true,
  });
});

test("parseArgs maps `answer` to its task id and the answer text tail", () => {
  assert.deepEqual(parseArgs(["answer", "436", "looks", "good"]), {
    kind: "answer",
    taskId: "436",
    text: ["looks", "good"],
  });
});

test("parseArgs maps a bare `prune <issue>` to a prune of that target", () => {
  assert.deepEqual(parseArgs(["prune", "436"]), {
    kind: "prune",
    project: undefined,
    target: "436",
    dryRun: false,
    purge: false,
    json: false,
  });
});

test("parseArgs reads a project qualifier on prune — a non-issue token before the issue", () => {
  assert.deepEqual(parseArgs(["prune", "vetinari", "436"]), {
    kind: "prune",
    project: "vetinari",
    target: "436",
    dryRun: false,
    purge: false,
    json: false,
  });
});

test("parseArgs reads prune --json and keeps it out of the target", () => {
  assert.deepEqual(parseArgs(["prune", "436", "--dry-run", "--json"]), {
    kind: "prune",
    project: undefined,
    target: "436",
    dryRun: true,
    purge: false,
    json: true,
  });
});

test("parseArgs reads `prune` flags and ignores a retired wave tail — only the issue is the target", () => {
  assert.deepEqual(parseArgs(["prune", "436", "611 640", "623", "--dry-run", "--purge"]), {
    kind: "prune",
    project: undefined,
    target: "436",
    dryRun: true,
    purge: true,
    json: false,
  });
});

test("parseArgs maps a plain `campaign <ids>` to its positional selection with default flags", () => {
  assert.deepEqual(parseArgs(["campaign", "436", "ready-for-agent"]), {
    kind: "campaign",
    agent: {},
    positional: ["436", "ready-for-agent"],
    name: undefined,
    autoPrune: false,
    resume: false,
    dryRun: false,
    override: false,
    supersede: false,
    includeMerged: false,
    onUnderspecified: undefined,
    json: false,
  });
});

test("parseArgs strips the agent and reads every `campaign` flag (both --flag value and --flag= forms)", () => {
  assert.deepEqual(
    parseArgs([
      "campaign",
      "--agent",
      "codex",
      "436",
      "--name=big run",
      "--auto-prune",
      "--dry-run",
      "--override",
      "--on-underspecified",
      "drop",
      "--json",
    ]),
    {
      kind: "campaign",
      agent: { provider: "codex" },
      positional: ["436"],
      name: "big run",
      autoPrune: true,
      resume: false,
      dryRun: true,
      override: true,
      supersede: false,
      includeMerged: false,
      onUnderspecified: "drop",
      json: true,
    },
  );
});

test("parseArgs reads campaign's --supersede and --include-merged flags (#405)", () => {
  const cmd = parseArgs(["campaign", "--supersede", "--include-merged", "436"]);
  assert.equal(cmd.kind, "campaign");
  if (cmd.kind !== "campaign") return;
  assert.equal(cmd.supersede, true);
  assert.equal(cmd.includeMerged, true);
  assert.deepEqual(cmd.positional, ["436"]);
});

test("parseArgs maps a bare `redrive` to a redrive command with default flags", () => {
  assert.deepEqual(parseArgs(["redrive"]), {
    kind: "redrive",
    agent: {},
    autoPrune: false,
    override: false,
    json: false,
  });
});

test("parseArgs strips the agent and reads redrive's --override/--auto-prune/--json flags", () => {
  assert.deepEqual(parseArgs(["redrive", "--agent", "codex", "--override", "--auto-prune", "--json"]), {
    kind: "redrive",
    agent: { provider: "codex" },
    autoPrune: true,
    override: true,
    json: true,
  });
});

test("parseArgs maps `campaign --resume` to a resume with no positional selection", () => {
  assert.deepEqual(parseArgs(["campaign", "--resume"]), {
    kind: "campaign",
    agent: {},
    positional: [],
    name: undefined,
    autoPrune: false,
    resume: true,
    dryRun: false,
    override: false,
    supersede: false,
    includeMerged: false,
    onUnderspecified: undefined,
    json: false,
  });
});

test("dispatch build routes to build with the parsed baseline flag and maps success to exit 0", async () => {
  const { deps, exitCodes } = makeDeps();
  await dispatch({ kind: "build", baseline: false }, deps);
  assert.deepEqual((deps.build as any).calls, [[deps.cfg, { baseline: false }]]);
  assert.deepEqual(exitCodes, [0]);
});

test("dispatch build maps a failed build to exit 1", async () => {
  const { deps, exitCodes } = makeDeps({
    build: spy(Promise.resolve(false)) as any,
  });
  await dispatch({ kind: "build", baseline: true }, deps);
  assert.deepEqual(exitCodes, [1]);
});

test("dispatch baseline routes to baseline and maps success to exit 0", async () => {
  const { deps, exitCodes } = makeDeps();
  await dispatch({ kind: "baseline" }, deps);
  assert.deepEqual((deps.baseline as any).calls, [[deps.cfg]]);
  assert.deepEqual(exitCodes, [0]);
});

test("dispatch parked lists parked records", async () => {
  const { deps } = makeDeps();
  await dispatch({ kind: "parked" }, deps);
  assert.deepEqual((deps.listParked as any).calls, [[deps.cfg]]);
});

// A campaign parked on a red merged base: its member merged (completed) and the wave holds red —
// no per-issue parked record is written (src/archive.ts), so listParked is empty while it sits parked.
const redBaseParkedCampaign = () => [
  { event: "campaign-start", waves: [["436"]] },
  { event: "wave-start", index: 0, tasks: ["436"] },
  { event: "green", taskId: "436" },
  { event: "merged", taskId: "436" },
  { event: "campaign-parked", index: 0, reason: "red-base", detail: "merged base gated red" },
];

test("dispatch parked names a redrive-only park and its recovery when no per-issue record exists (#391)", async () => {
  const { deps, logged } = makeDeps({
    listParked: spy([]) as unknown as DispatchDeps["listParked"],
    readEventLog: spy(redBaseParkedCampaign()) as any,
  });
  await dispatch({ kind: "parked" }, deps);
  const out = logged.join("\n");
  assert.doesNotMatch(out, /nothing parked/i, "a parked campaign is not idle");
  assert.match(out, /red-base/);
  assert.match(out, /Fix forward on the base, then `vetinari redrive`\./);
  assert.doesNotMatch(out, /reply/i, "a red-base park is not answered by a reply");
});

// The parity the `parked` listing and the gateway's `/status` keep (#685, #709): over one campaign on disk —
// its event log and parked records — both name the same hold, wave and move, or neither does. Each
// surface keeps `recoverySentence`'s backticks; the parity strips them before matching.
const holdParity = async (events: unknown[], records: { taskId: string; reason: ParkReason; answer?: string }[], alive = false) => {
  const dir = mkdtempSync(join(tmpdir(), "vetinari-hold-parity-"));
  const cfg = {
    project: "demo",
    stateDir: dir,
    parkedDir: join(dir, "parked"),
    logFile: join(dir, "logs", "orchestrator.jsonl"),
    log: { log: () => {} },
  } as unknown as DispatchDeps["cfg"];
  mkdirSync(join(dir, "logs"), { recursive: true });
  writeFileSync(cfg.logFile, events.map((e) => JSON.stringify(e)).join("\n") + "\n");
  for (const { taskId, reason, answer } of records) {
    writeParkedRecord(cfg, { taskId, reason, branch: `agent/${taskId}`, question: "?" });
    if (answer) answerParked(cfg, taskId, answer);
  }
  const { deps, logged } = makeDeps({
    cfg,
    readEventLog: (c) => readEventLog(c),
    listParked: (c) => listParked(c),
    projectHasLiveCampaign: () => alive,
  });
  await dispatch({ kind: "parked" }, deps);
  const cliText = logged.join("\n").replaceAll("`", "");
  const gatewayText = formatGatewayStatus([buildStatus(cfg, { liveness: alive ? "live" : "dead" })]).replaceAll("`", "");
  const cli = /^campaign parked \(([a-z-]+)\) at wave (\d+) — (.*)$/m.exec(cliText);
  const gateway = /^ {2}⏸ ([a-z-]+) at wave (\d+) — (.*)$/m.exec(gatewayText);
  const cliFailed = /^campaign failed at wave (\d+)$/m.exec(cliText);
  const gatewayFailed = /^ {2}✖ failed at wave (\d+)$/m.exec(gatewayText);
  return {
    cli: cli && cli.slice(1),
    gateway: gateway && gateway.slice(1),
    cliFailedWave: cliFailed && cliFailed[1],
    gatewayFailedWave: gatewayFailed && gatewayFailed[1],
    cliText,
    gatewayText,
  };
};

const RED_BASE_HOLD = ["red-base", "1", "Fix forward on the base, then vetinari redrive."];

test("`vetinari parked` and `/status` name the same hold for a red-base campaign (#685)", async () => {
  const { cli, gateway, cliText, gatewayText } = await holdParity(redBaseParkedCampaign(), []);
  assert.deepEqual(cli, RED_BASE_HOLD);
  assert.deepEqual(gateway, RED_BASE_HOLD);
  assert.match(cliText, /^merged base gated red$/m, "the stop marker's detail");
  assert.match(gatewayText, /^ {2}merged base gated red$/m);
});

test("`vetinari parked` and `/status` name the same hold for a crashed campaign (#685)", async () => {
  const crashed = [
    { event: "campaign-start", waves: [["436"]] },
    { event: "wave-start", index: 0, tasks: ["436"] },
    { event: "spawn", taskId: "436" },
  ];
  const { cli, gateway } = await holdParity(crashed, [], false);
  assert.deepEqual(cli, ["crash", "1", "vetinari redrive."]);
  assert.deepEqual(gateway, cli);
});

test("`vetinari parked` and `/status` name no hold once the parked wave is pruned (#685)", async () => {
  const pruned = [
    { event: "campaign-start", waves: [["436"], ["437"]] },
    { event: "wave-start", index: 0, tasks: ["436"] },
    { event: "green", taskId: "436" },
    { event: "merged", taskId: "436" },
    { event: "wave-done", index: 0, merged: ["436"] },
    { event: "wave-start", index: 1, tasks: ["437"] },
    { event: "parked", taskId: "437", reason: "crash" },
    { event: "prune", target: "437", removed: ["437"], dropped: ["437"] },
  ];
  const { cli, gateway } = await holdParity(pruned, []);
  assert.equal(cli, null);
  assert.equal(gateway, null);
});

// A campaign whose second wave held on a member park, with that member's record on disk.
const memberParkedCampaign = (reason: "question" | "conflict") => [
  { event: "campaign-start", waves: [["435"], ["436"]] },
  { event: "wave-start", index: 0, tasks: ["435"] },
  { event: "green", taskId: "435" },
  { event: "merged", taskId: "435" },
  { event: "wave-done", index: 0, merged: ["435"] },
  { event: "wave-start", index: 1, tasks: ["436"] },
  ...(reason === "conflict" ? [{ event: "green", taskId: "436" }] : []),
  { event: "parked", taskId: "436", reason },
  { event: "campaign-parked", index: 1, reason, detail: `436 parked (${reason})` },
];

for (const [reason, move] of [
  ["question", "Answer it."],
  ["conflict", "Resolve the conflict on the base, then vetinari redrive."],
] as const)
  test(`\`vetinari parked\` and \`/status\` name a dead \`${reason}\` stop, its holding issue and move beside its listed record (#709)`, async () => {
    const { cli, gateway, cliText, gatewayText } = await holdParity(memberParkedCampaign(reason), [{ taskId: "436", reason }]);
    assert.deepEqual(cli, [reason, "2", move]);
    assert.deepEqual(gateway, cli);
    assert.match(cliText, /^holding: #436$/m);
    assert.match(gatewayText, /^ {2}holding: #436$/m);
    assert.match(cliText, /=== 436 \(/, "the record is still listed");
  });

test("`vetinari parked` and `/status` name a dead `stopped` campaign at its next wave (#709)", async () => {
  const stopped = [
    { event: "campaign-start", waves: [["436"], ["437"]] },
    { event: "wave-start", index: 0, tasks: ["436"] },
    { event: "green", taskId: "436" },
    { event: "merged", taskId: "436" },
    { event: "wave-done", index: 0, merged: ["436"] },
    { event: "campaign-parked", index: 1, reason: "stopped", detail: "stopped by an operator" },
  ];
  const { cli, gateway } = await holdParity(stopped, []);
  assert.deepEqual(cli, ["stopped", "2", "vetinari redrive to resume it."]);
  assert.deepEqual(gateway, cli);
});

test("`vetinari parked` and `/status` name a dead `cleared` campaign at its next unrun wave (#709)", async () => {
  const cleared = [
    { event: "campaign-start", waves: [["436"], ["437"], ["438"]] },
    { event: "wave-start", index: 0, tasks: ["436"] },
    { event: "green", taskId: "436" },
    { event: "merged", taskId: "436" },
    { event: "wave-done", index: 0, merged: ["436"] },
    { event: "wave-start", index: 1, tasks: ["437"] },
    { event: "parked", taskId: "437", reason: "question" },
    { event: "campaign-parked", index: 1, reason: "question", detail: "437 parked" },
    { event: "prune", target: "437", removed: ["437"], dropped: ["437"] },
  ];
  const { cli, gateway } = await holdParity(cleared, []);
  assert.deepEqual(cli, ["cleared", "3", "vetinari redrive."]);
  assert.deepEqual(gateway, cli);
});

test("`vetinari parked` and `/status` name a campaign that died between waves as a `crash` at its next wave (#709)", async () => {
  const betweenWaves = [
    { event: "campaign-start", waves: [["436"], ["437"]] },
    { event: "wave-start", index: 0, tasks: ["436"] },
    { event: "green", taskId: "436" },
    { event: "merged", taskId: "436" },
    { event: "wave-done", index: 0, merged: ["436"] },
  ];
  const { cli, gateway } = await holdParity(betweenWaves, []);
  assert.deepEqual(cli, ["crash", "2", "vetinari redrive."]);
  assert.deepEqual(gateway, cli);
});

test("`vetinari parked` and `/status` name a failed `merge` campaign's issue, cause, error line and move (#709)", async () => {
  const failedMerge = [
    { event: "campaign-start", waves: [["436"]] },
    { event: "wave-start", index: 0, tasks: ["436"] },
    { event: "green", taskId: "436" },
    { event: "failed", taskId: "436", detail: "Updating 1a2b..3c4d\nerror: Your local changes…" },
    { event: "campaign-failed", index: 0, detail: "436 failed" },
  ];
  const { cliText, gatewayText } = await holdParity(failedMerge, []);
  const line = "#436 (merge): error: Your local changes… — Fix the checkout, then vetinari redrive.";
  const cliLines = cliText.split("\n");
  assert.ok(cliLines.includes(line), cliText);
  const header = cliLines.indexOf("campaign failed at wave 1");
  assert.ok(header !== -1 && header < cliLines.indexOf(line), `the failed header precedes the issue line:\n${cliText}`);
  assert.match(gatewayText, /^ {2}✖ failed at wave 1$/m);
  assert.ok(gatewayText.split("\n").includes(`  ${line}`), gatewayText);
  assert.doesNotMatch(cliText, /nothing parked/);
  assert.doesNotMatch(gatewayText, /nothing parked/i);
});

test("`vetinari parked` and `/status` name the same wave for a campaign that failed at its second wave (#719)", async () => {
  const failedSecond = [
    { event: "campaign-start", waves: [["435"], ["436"]] },
    { event: "wave-start", index: 0, tasks: ["435"] },
    { event: "green", taskId: "435" },
    { event: "merged", taskId: "435" },
    { event: "wave-done", index: 0, merged: ["435"] },
    { event: "wave-start", index: 1, tasks: ["436"] },
    { event: "green", taskId: "436" },
    { event: "failed", taskId: "436", detail: "error: Your local changes…" },
    { event: "campaign-failed", index: 1, detail: "436 failed" },
  ];
  const { cliFailedWave, gatewayFailedWave } = await holdParity(failedSecond, []);
  assert.equal(cliFailedWave, "2");
  assert.equal(gatewayFailedWave, cliFailedWave);
});

test("`vetinari parked` and `/status` number the held wave over the display waves, a pruned one included (#709)", async () => {
  const prunedFirst = [
    { event: "campaign-start", waves: [["436"], ["437"], ["438"]] },
    { event: "prune", target: "436", removed: ["436"], dropped: [] },
    { event: "wave-start", index: 0, tasks: ["437"] },
    { event: "green", taskId: "437" },
    { event: "merged", taskId: "437" },
    { event: "wave-done", index: 0, merged: ["437"] },
    { event: "campaign-parked", index: 1, reason: "stopped" },
  ];
  const { cli, gateway } = await holdParity(prunedFirst, []);
  assert.deepEqual(cli, ["stopped", "3", "vetinari redrive to resume it."]);
  assert.deepEqual(gateway, cli);
});

test("`vetinari parked` and `/status` give a live campaign no stopped answer (#709)", async () => {
  const { cli, gateway, cliText } = await holdParity(redBaseParkedCampaign(), [], true);
  assert.equal(cli, null);
  assert.equal(gateway, null);
  assert.equal(cliText, "nothing parked");
});

test("`vetinari parked` and `/status` both name a red-base hold beside an out-of-plan parked record (#685)", async () => {
  // A superseded campaign's leftover record is out of this plan, so it holds nothing here.
  const { cli, gateway } = await holdParity(redBaseParkedCampaign(), [{ taskId: "999", reason: "question" }]);
  assert.deepEqual(cli, RED_BASE_HOLD);
  assert.deepEqual(gateway, RED_BASE_HOLD);
});

test("dispatch parked reports nothing parked when no records and no campaign in flight (#391)", async () => {
  const { deps, logged } = makeDeps(); // listParked → [] and readEventLog → [] by default
  await dispatch({ kind: "parked" }, deps);
  assert.deepEqual(logged, ["nothing parked"]);
});

test("dispatch parked reports nothing parked for a campaign that reached campaign-done (#391)", async () => {
  const doneCampaign = () => [
    { event: "campaign-start", waves: [["436"]] },
    { event: "wave-start", index: 0, tasks: ["436"] },
    { event: "merged", taskId: "436" },
    { event: "wave-done", index: 0, merged: ["436"] },
    { event: "campaign-done", waves: 1 },
  ];
  const { deps, logged } = makeDeps({ readEventLog: spy(doneCampaign()) as any });
  await dispatch({ kind: "parked" }, deps);
  assert.deepEqual(logged, ["nothing parked"]);
});

// A parked record whose question is the XML shape agents emit (prompts/tdd.md): the run
// loop stores the inner <summary>/<detail>/<options><option> verbatim, no outer wrapper.
const xmlParked = {
  taskId: "640",
  parkedAt: "2026-08-22T00:00:00.000Z",
  reason: "question" as const,
  branch: "agent/640",
  question:
    "<summary>Which store?</summary><detail>Redis or Postgres.</detail><options><option>Redis</option><option>Postgres</option></options>",
};

test("dispatch parked renders a parsed summary/detail/options for the XML question form (#384)", async () => {
  const { deps, logged } = makeDeps({
    listParked: spy([xmlParked]) as unknown as DispatchDeps["listParked"],
  });
  await dispatch({ kind: "parked" }, deps);
  const out = logged.join("\n");
  assert.doesNotMatch(out, /<summary>|<detail>|<option>/, "no raw XML tags reach the terminal");
  assert.match(out, /Which store\?/, "summary is shown");
  assert.match(out, /Redis or Postgres\./, "detail is shown");
  assert.match(out, /Redis/, "each option is listed as plain text");
  assert.match(out, /Postgres/);
});

test("dispatch parked leaves the Markdown `options:` form parsed and a non-matching question as its trimmed text (#384)", async () => {
  const mdParked = { ...xmlParked, taskId: "641", question: "Pick a store.\noptions:\n- Redis\n- Postgres" };
  const plainParked = { ...xmlParked, taskId: "642", question: "  Just a plain question, no structure.  " };
  const { deps, logged } = makeDeps({
    listParked: spy([mdParked, plainParked]) as unknown as DispatchDeps["listParked"],
  });
  await dispatch({ kind: "parked" }, deps);
  const out = logged.join("\n");
  assert.match(out, /Pick a store\./);
  assert.match(out, /Redis/);
  assert.match(out, /Postgres/);
  assert.match(out, /Just a plain question, no structure\./, "a non-matching question falls back to its full trimmed text");
});

test("dispatch parked marks an answered record as awaiting re-admit, distinct from an unanswered one (#497)", async () => {
  const answered = { ...xmlParked, taskId: "643", answer: "Redis", answeredAt: "2026-08-22T01:00:00.000Z" };
  const { deps, logged } = makeDeps({
    listParked: spy([xmlParked, answered]) as unknown as DispatchDeps["listParked"],
  });
  await dispatch({ kind: "parked" }, deps);
  const [unanswered, ans] = logged;
  assert.doesNotMatch(unanswered, /answered/);
  assert.match(ans, /=== 643 \(question, 2026-08-22T00:00:00.000Z, answered 2026-08-22T01:00:00.000Z — awaiting re-admit\)/);
});

test("dispatch clear archives the run and reports the reset", async () => {
  const { deps, logged } = makeDeps();
  await dispatch({ kind: "clear" }, deps);
  assert.deepEqual((deps.archiveRun as any).calls, [[deps.cfg]]);
  // The reset is reported; parked records are kept (design §2.5), so the line says so.
  assert.ok(logged.some((l) => /reset/.test(l) && /parked records are kept/.test(l)));
});

test("dispatch clear names `tidy --apply` as the way to drop a merged issue's stale record, not `prune --purge`", async () => {
  const { deps, logged } = makeDeps();
  await dispatch({ kind: "clear" }, deps);
  const line = logged.find((l) => /parked records are kept/.test(l)) ?? "";
  assert.match(line, /vetinari tidy --apply/);
  assert.doesNotMatch(line, /prune --purge/);
});

test("dispatch tg-test resolves creds and proves the round-trip", async () => {
  const { deps } = makeDeps();
  await dispatch({ kind: "tgTest" }, deps);
  assert.equal((deps.requireTelegram as any).calls.length, 1);
  assert.equal((deps.tgTest as any).calls.length, 1);
});

test("dispatch tg-connect resolves the base location from cfg.stateDir and runs the collector with the parsed opts", async () => {
  const runTgConnect = spy(Promise.resolve({ ok: true, written: true }));
  const { deps, exitCodes } = makeDeps({ runTgConnect: runTgConnect as any });
  await dispatch({ kind: "tgConnect", token: "T", chat: "C", noVerify: false, force: true }, deps);
  assert.equal(runTgConnect.calls.length, 1);
  const [baseLocation, opts, collectorDeps] = runTgConnect.calls[0] as any[];
  // The base location is this project's stateDir resolved against cwd — the same path tg-test uses.
  assert.equal(baseLocation, join(process.cwd(), ".vetinari.local"));
  assert.deepEqual(opts, { token: "T", chat: "C", noVerify: false, force: true });
  // The collector's prompt + verification send + label are wired from dispatch deps.
  assert.equal(typeof collectorDeps.ask, "function");
  assert.equal(typeof collectorDeps.send, "function");
  assert.equal(collectorDeps.label, "demo");
  // A successful collect leaves the exit code at its default (0).
  assert.deepEqual(exitCodes, []);
});

test("dispatch tg-connect sets exit 4 (refused) when the collector returns not-ok", async () => {
  const { deps, exitCodes } = makeDeps({
    runTgConnect: spy(Promise.resolve({ ok: false, written: false })) as any,
  });
  await dispatch({ kind: "tgConnect", token: undefined, chat: undefined, noVerify: false, force: false }, deps);
  assert.deepEqual(exitCodes, [4]);
});

test("dispatch usage reports the usage on stderr and sets exit 4 (an unknown mode is refused)", async () => {
  const { deps, logged, errored, exitCodes } = makeDeps();
  await dispatch({ kind: "usage" }, deps);
  assert.ok(errored.length >= 1, "usage goes to stderr");
  assert.equal(logged.length, 0, "not on stdout");
  assert.deepEqual(exitCodes, [4]);
});

test("dispatch run selects the agent, archives the leftover, runs the loop, maps green to exit 0", async () => {
  const { deps, exitCodes } = makeDeps();
  await dispatch({ kind: "run", agent: { provider: "codex" }, args: ["436"], json: false }, deps);
  assert.deepEqual((deps.selectAgent as any).calls, [[deps.cfg, { provider: "codex" }]]);
  assert.equal((deps.archiveLeftoverRun as any).calls.length, 1);
  // The loop is handed the host budget so it holds one slot around the container (design §8), and
  // no resume entry for a fresh run (a fresh start → undefined).
  assert.deepEqual((deps.runLoop as any).calls, [[deps.cfg, "436", deps.host, undefined]]);
  assert.deepEqual(exitCodes, [0]);
});

test("dispatch run resumes a crashed session when spawned with one (design §7): the loop gets a resume entry", async () => {
  const { deps } = makeDeps({ childStart: { kind: "resume", session: "sess-436" } });
  await dispatch({ kind: "run", agent: {}, args: ["436"], json: false }, deps);
  const call = (deps.runLoop as any).calls[0];
  assert.deepEqual(call.slice(0, 3), [deps.cfg, "436", deps.host]);
  assert.equal(call[3].resumeSessionId, "sess-436", "the crashed session is resumed on the existing branch");
  assert.match(call[3].answerPrompt, /interrupted before it reported a result/);
});

test("dispatch run resumes the session with the campaign's conflict prompt in place of the crash prompt when spawned with one (#624)", async () => {
  const { deps } = makeDeps({ childStart: { kind: "reenter", prompt: "merge the base, resolve src/a.ts", session: "sess-436" } });
  await dispatch({ kind: "run", agent: {}, args: ["436"], json: false }, deps);
  const call = (deps.runLoop as any).calls[0];
  assert.deepEqual(call[3], { resumeSessionId: "sess-436", answerPrompt: "merge the base, resolve src/a.ts" });
});

test("dispatch run re-enters fresh with the conflict prompt on the issue text when spawned with a prompt and no session (#624)", async () => {
  const { deps } = makeDeps({ childStart: { kind: "reenter", prompt: "merge the base, resolve src/a.ts" } });
  await dispatch({ kind: "run", agent: {}, args: ["436"], json: false }, deps);
  const call = (deps.runLoop as any).calls[0];
  assert.equal(call[3].resumeSessionId, undefined, "no session to resume — a fresh run");
  assert.match(call[3].reentry, /merge the base, resolve src\/a\.ts/);
});

test("dispatch run refuses on stderr with one line naming the project and exits 4 (refused) when a campaign lease is live (§5 step 3, §8)", async () => {
  const { deps, logged, errored, exitCodes } = makeDeps({
    projectHasLiveCampaign: spy(true) as any,
  });
  await dispatch({ kind: "run", agent: {}, args: ["436"], json: false }, deps);
  // Nothing is mutated: no leftover archived, no container started, no slot consumed.
  assert.equal((deps.archiveLeftoverRun as any).calls.length, 0, "the live log is not archived");
  assert.equal((deps.runLoop as any).calls.length, 0, "no second process runs the issue");
  // One line naming the project, on stderr (a refusal), and exit 4.
  assert.equal(errored.length, 1, "exactly one refusal line, on stderr");
  assert.equal(logged.length, 0, "nothing on stdout");
  assert.ok(/demo/.test(errored[0]), "the refusal names the project");
  assert.deepEqual(exitCodes, [4]);
});

test("dispatch run exits 2 via deps.exit when the loop parks `stopped` — the process does not wait for the abandoned agent call", async () => {
  const { deps, exitCodes } = makeDeps({
    runLoop: spy(Promise.resolve("parked")) as any,
    listParked: spy([{ taskId: "436", reason: "stopped", branch: "agent/436", parkedAt: "t", question: "stopped" }]) as any,
  });
  await dispatch({ kind: "run", agent: {}, args: ["436"], json: false }, deps);
  assert.deepEqual(exitCodes, [2], "the exit code is set to 2 as today");
  assert.deepEqual((deps.exit as any).calls, [[2]], "a stopped park also force-exits 2");
});

test("dispatch run on a non-stopped park sets exit 2 but does NOT force-exit", async () => {
  const { deps, exitCodes } = makeDeps({
    runLoop: spy(Promise.resolve("parked")) as any,
    listParked: spy([{ taskId: "436", reason: "question", branch: "agent/436", parkedAt: "t", question: "?" }]) as any,
  });
  await dispatch({ kind: "run", agent: {}, args: ["436"], json: false }, deps);
  assert.deepEqual(exitCodes, [2], "exit code set to 2 as today");
  assert.deepEqual((deps.exit as any).calls, [], "a question park never force-exits");
});

test("dispatch answer refuses a path-escaping task id, naming it, before reading or writing any parked record (#566)", async () => {
  const { deps } = makeDeps();
  await assert.rejects(
    () => dispatch({ kind: "answer", taskId: "../../routing", text: ["x"] }, deps),
    (err: Error) => err instanceof Refusal && err.message.includes("../../routing"),
  );
  assert.equal((deps.hasParked as any).calls.length, 0, "the parked dir is not probed");
  assert.equal((deps.answerParked as any).calls.length, 0, "nothing is written");
});

test("dispatch answer refuses a `stopped` record — it cannot be answered, naming redrive and `vetinari run <id>`", async () => {
  const { deps } = makeDeps({
    hasParked: spy(true) as any,
    listParked: spy([{ taskId: "436", reason: "stopped", branch: "agent/436", parkedAt: "t", question: "stopped" }]) as any,
  });
  await assert.rejects(
    () => dispatch({ kind: "answer", taskId: "436", text: ["do", "it"] }, deps),
    (err: Error) => err instanceof Refusal && /vetinari redrive/.test(err.message) && /vetinari run 436/.test(err.message),
  );
  assert.equal((deps.answerParked as any).calls.length, 0, "nothing is delivered to a stopped record");
  assert.equal((deps.campaign as any).calls.length, 0, "no redrive is kicked off");
  assert.equal((deps.runLoop as any).calls.length, 0, "no run is kicked off");
});

test("dispatch answer refuses an `outdated-agent` record like a `stopped` one, naming `vetinari build` (#444)", async () => {
  const { deps } = makeDeps({
    hasParked: spy(true) as any,
    listParked: spy([{ taskId: "436", reason: "outdated-agent", branch: "agent/436", parkedAt: "t", question: "rebuild" }]) as any,
  });
  await assert.rejects(
    () => dispatch({ kind: "answer", taskId: "436", text: ["do", "it"] }, deps),
    (err: Error) => err instanceof Refusal && /vetinari build/.test(err.message) && /vetinari redrive/.test(err.message),
  );
  assert.equal((deps.answerParked as any).calls.length, 0);
  assert.equal((deps.runLoop as any).calls.length, 0);
});

for (const postComment of [undefined, async () => {}]) {
  test(`dispatch answer refuses a \`conflict\` record, naming resolve on the base then \`vetinari redrive\` (postComment ${postComment ? "set" : "unset"})`, async () => {
    const { deps } = makeDeps({
      hasParked: spy(true) as any,
      listParked: spy([{ taskId: "436", reason: "conflict", branch: "agent/436", parkedAt: "t", question: "conflict" }]) as any,
    });
    (deps.cfg as any).postComment = postComment;
    await assert.rejects(
      () => dispatch({ kind: "answer", taskId: "436", text: ["do", "it"] }, deps),
      (err: Error) =>
        err instanceof Refusal &&
        err.message === "`436` is parked (`conflict`) and can't be answered. Resolve the conflict on the base, then `vetinari redrive`.",
    );
    assert.equal((deps.answerParked as any).calls.length, 0, "nothing is delivered to a conflict record");
    assert.equal((deps.campaign as any).calls.length, 0);
    assert.equal((deps.runLoop as any).calls.length, 0);
  });
}

// One refusal for every redrive-only park (#685): the reason named, then its per-issue move as a sentence.
const UNANSWERABLE_REFUSALS = {
  stopped:
    "`42` is parked (`stopped`) and can't be answered. `vetinari redrive` to resume the campaign, or `vetinari run 42` for a standalone run.",
  "outdated-agent":
    "`42` is parked (`outdated-agent`) and can't be answered. Update the agent CLI in the project's sandbox (`vetinari build` for the default Docker image), then `vetinari redrive`.",
  conflict: "`42` is parked (`conflict`) and can't be answered. Resolve the conflict on the base, then `vetinari redrive`.",
};
for (const [reason, message] of Object.entries(UNANSWERABLE_REFUSALS)) {
  test(`dispatch answer on a \`${reason}\` record refuses with the one unanswerable-park wording and delivers nothing (#685)`, async () => {
    const { deps } = makeDeps({
      hasParked: spy(true) as any,
      listParked: spy([{ taskId: "42", reason, branch: "agent/42", parkedAt: "t", question: "?" }]) as any,
    });
    await assert.rejects(
      () => dispatch({ kind: "answer", taskId: "42", text: ["do", "it"] }, deps),
      (err: Error) => err instanceof Refusal && err.message === message,
    );
    assert.equal((deps.answerParked as any).calls.length, 0, "nothing is delivered");
    assert.equal((deps.campaign as any).calls.length, 0);
    assert.equal((deps.runLoop as any).calls.length, 0);
  });
}

test("dispatch answer refuses a session-less park when no postComment is configured — the answer could not be relayed (#496)", async () => {
  const { deps } = makeDeps({
    hasParked: spy(true) as any,
    listParked: spy([{ taskId: "436", reason: "stalled", branch: "agent/436", parkedAt: "t", question: "stalled" }]) as any,
  });
  (deps.cfg as any).postComment = undefined;
  await assert.rejects(
    () => dispatch({ kind: "answer", taskId: "436", text: ["do", "it"] }, deps),
    (err: Error) => err instanceof Refusal && /no session/.test(err.message) && /postComment/.test(err.message),
  );
  assert.equal((deps.answerParked as any).calls.length, 0, "nothing is delivered");
  assert.equal((deps.runLoop as any).calls.length, 0);
});

test("dispatch run rejects with a Refusal when the task id is missing (a required-argument refusal)", async () => {
  const { deps } = makeDeps();
  await assert.rejects(
    () => dispatch({ kind: "run", agent: {}, args: [], json: false }, deps),
    (err: Error) => err instanceof Refusal && /run needs a task id/.test(err.message),
  );
});

test("dispatch answer rejects with a Refusal when the task id/text is missing", async () => {
  const { deps } = makeDeps();
  await assert.rejects(
    () => dispatch({ kind: "answer", taskId: undefined, text: [] }, deps),
    (err: Error) => err instanceof Refusal && /answer needs a task id/.test(err.message),
  );
});

test("dispatch run consults the lease with the host config dir and the project", async () => {
  const lease = spy(false);
  const { deps } = makeDeps({
    host: { configDir: "/cfg" } as any,
    projectHasLiveCampaign: lease as any,
  });
  await dispatch({ kind: "run", agent: {}, args: ["436"], json: false }, deps);
  assert.deepEqual(lease.calls, [["/cfg", "demo"]]);
});

test("dispatch run is not refused by a standalone run's own lease — only a live campaign refuses (§5 step 3, §8)", async () => {
  // Wire the real lease probe against a real config dir: a standalone `run` for issue 436 is in
  // flight, holding a `kind: "run"` lease, and its pid is this test's own (alive). A second `run`
  // for a different issue must proceed — the run lease is not a live campaign.
  const configDir = mkdtempSync(join(tmpdir(), "vetinari-dispatch-slots-"));
  registerProject(configDir, "demo", 1, "run", 1, { pid: process.pid });
  assert.equal(projectHasLiveCampaign(configDir, "demo"), false, "a run lease is not a live campaign");
  const { deps } = makeDeps({
    host: { configDir } as any,
    projectHasLiveCampaign: projectHasLiveCampaign as any,
  });
  await dispatch({ kind: "run", agent: {}, args: ["611"], json: false }, deps);
  assert.equal((deps.runLoop as any).calls.length, 1, "the second standalone run is not refused by the first run's lease");

  // A campaign lease for the same project, by contrast, does refuse the run.
  registerProject(configDir, "demo", 1, "campaign", 1, { pid: process.pid });
  const { deps: deps2, errored } = makeDeps({
    host: { configDir } as any,
    projectHasLiveCampaign: projectHasLiveCampaign as any,
  });
  await dispatch({ kind: "run", agent: {}, args: ["611"], json: false }, deps2);
  assert.equal((deps2.runLoop as any).calls.length, 0, "a live campaign lease refuses the standalone run");
  assert.ok(
    errored.some((l) => /campaign is already running/.test(l)),
    "the refusal names a live campaign, on stderr",
  );
});

test("dispatch run for a campaign's own child (VETINARI_CHILD) runs even while the lease is live", async () => {
  const { deps, exitCodes } = makeDeps({
    isCampaignChild: true,
    projectHasLiveCampaign: spy(true) as any,
  });
  await dispatch({ kind: "run", agent: {}, args: ["436"], json: false }, deps);
  // The child is admitted: it archives (a no-op for a child) and runs the loop, mapping green to 0.
  assert.equal((deps.runLoop as any).calls.length, 1, "the child run is not refused");
  assert.deepEqual(exitCodes, [0]);
});

test("dispatch run maps a parked outcome to the queue's parked exit code 2", async () => {
  const { deps, exitCodes } = makeDeps({
    runLoop: spy(Promise.resolve("parked")) as any,
  });
  await dispatch({ kind: "run", agent: {}, args: ["436"], json: false }, deps);
  assert.deepEqual(exitCodes, [2]);
});

test("dispatch run maps a failed outcome to exit 1 (run distinguishes failed)", async () => {
  const { deps, exitCodes } = makeDeps({
    runLoop: spy(Promise.resolve("failed")) as any,
  });
  await dispatch({ kind: "run", agent: {}, args: ["436"], json: false }, deps);
  assert.deepEqual(exitCodes, [1]);
});

// The campaign/redrive exit codes follow the outcome the loop returns (design §5 step 6,
// §15): 0 only for `done`, 2 for `parked`, 1 for `failed` — no exit-code logic in modes.ts.
for (const [outcome, code] of [
  ["done", 0],
  ["parked", 2],
  ["failed", 1],
] as const) {
  test(`dispatch campaign exits ${code} on a ${outcome} campaign`, async () => {
    const { deps, exitCodes } = makeDeps({
      expandSelection: spy(Promise.resolve(["436"])) as any,
      runCampaignPlan: spy(Promise.resolve({ waves: [["436"]], waveArgs: '"436"', report: "the plan", suggestedName: "" })) as any,
      campaign: spy(Promise.resolve(outcome)) as any,
    });
    await dispatch(
      {
        kind: "campaign",
        agent: {},
        positional: ["436"],
        name: undefined,
        autoPrune: false,
        resume: false,
        dryRun: false,
        override: false,
        supersede: false,
        includeMerged: false,
        onUnderspecified: undefined,
        json: false,
      },
      deps,
    );
    assert.deepEqual(exitCodes, [code]);
  });

  test(`dispatch campaign --resume exits ${code} on a ${outcome} campaign`, async () => {
    const { deps, exitCodes } = makeDeps({
      campaign: spy(Promise.resolve(outcome)) as any,
    });
    await dispatch(
      {
        kind: "campaign",
        agent: {},
        positional: [],
        name: undefined,
        autoPrune: false,
        resume: true,
        dryRun: false,
        override: false,
        supersede: false,
        includeMerged: false,
        onUnderspecified: undefined,
        json: false,
      },
      deps,
    );
    assert.deepEqual(exitCodes, [code]);
  });

  test(`dispatch redrive exits ${code} on a ${outcome} campaign`, async () => {
    const { deps, exitCodes } = makeDeps({
      campaign: spy(Promise.resolve(outcome)) as any,
    });
    await dispatch({ kind: "redrive", agent: {}, autoPrune: false, override: false, json: false }, deps);
    assert.deepEqual(exitCodes, [code]);
  });

  test(`dispatch answer's implicit redrive exits ${code} on a ${outcome} campaign`, async () => {
    const { deps, exitCodes } = makeDeps({
      readEventLog: spy(pausedCampaignAfterGreen()) as any,
      campaign: spy(Promise.resolve(outcome)) as any,
    });
    await dispatch({ kind: "answer", taskId: "436", text: ["ok"] }, deps);
    assert.deepEqual(exitCodes, [code]);
  });
}

test("dispatch run with no task id throws the same message the old switch threw, after agent select", async () => {
  const { deps } = makeDeps();
  await assert.rejects(dispatch({ kind: "run", agent: {}, args: [], json: false }, deps), /run needs a task id/);
  assert.equal((deps.selectAgent as any).calls.length, 1);
  assert.equal((deps.runLoop as any).calls.length, 0);
});

test("dispatch campaign --resume runs a resume with no selection and never archives a leftover", async () => {
  const { deps } = makeDeps();
  await dispatch(
    {
      kind: "campaign",
      agent: {},
      positional: [],
      name: "r",
      autoPrune: true,
      resume: true,
      dryRun: false,
      override: false,
      supersede: false,
      includeMerged: false,
      onUnderspecified: undefined,
      json: false,
    },
    deps,
  );
  assert.deepEqual((deps.campaign as any).calls, [[deps.cfg, [], deps.host, "r", { autoPrune: true, resume: true, override: false }]]);
  assert.equal((deps.archiveLeftoverRun as any).calls.length, 0);
  assert.equal((deps.archiveIfIdle as any).calls.length, 1);
});

test("dispatch campaign --resume --override forwards the failed-member override to the redrive", async () => {
  const { deps } = makeDeps();
  await dispatch(
    {
      kind: "campaign",
      agent: {},
      positional: [],
      name: undefined,
      autoPrune: false,
      resume: true,
      dryRun: false,
      override: true,
      supersede: false,
      includeMerged: false,
      onUnderspecified: undefined,
      json: false,
    },
    deps,
  );
  assert.deepEqual((deps.campaign as any).calls[0][4], { autoPrune: false, resume: true, override: true });
});

test("dispatch redrive selects the agent, redrives the campaign from the log, and archives if idle", async () => {
  const { deps } = makeDeps();
  await dispatch({ kind: "redrive", agent: { provider: "codex" }, autoPrune: false, override: false, json: false }, deps);
  assert.deepEqual((deps.selectAgent as any).calls, [[deps.cfg, { provider: "codex" }]]);
  // Redrive takes no selection and continues the live log — no leftover archive, resume=true.
  assert.deepEqual((deps.campaign as any).calls, [
    [deps.cfg, [], deps.host, undefined, { autoPrune: false, resume: true, override: false }],
  ]);
  assert.equal((deps.archiveLeftoverRun as any).calls.length, 0);
  assert.equal((deps.archiveIfIdle as any).calls.length, 1);
});

test("dispatch redrive refuses with one line when a campaign lease for the project is live (§7)", async () => {
  const { deps, logged } = makeDeps({
    projectHasLiveCampaign: spy(true) as any,
  });
  await dispatch({ kind: "redrive", agent: {}, autoPrune: false, override: false, json: false }, deps);
  assert.equal((deps.campaign as any).calls.length, 0, "no second process redrives over a live campaign");
  assert.equal((deps.archiveIfIdle as any).calls.length, 0);
  assert.ok(
    logged.some((l) => /live|running|campaign/i.test(l)),
    "it says why it refused",
  );
});

// The campaign lease is the authoritative guard (#527): a campaign that started between the early
// `projectHasLiveCampaign` probe and this process's own lease makes `campaign()` throw at registration.
const losesLeaseRace = () =>
  (async () => {
    throw new LiveCampaignRefusal("demo");
  }) as unknown as DispatchDeps["campaign"];

test("dispatch redrive that loses the lease race to a live campaign refuses like the early check — no archive, no exit code (#527)", async () => {
  const { deps, logged, exitCodes } = makeDeps({ campaign: losesLeaseRace() });
  await dispatch({ kind: "redrive", agent: {}, autoPrune: false, override: false, json: false }, deps);
  assert.deepEqual(logged, ["a campaign is already running for demo — it will pick up the work; redrive refused."]);
  assert.equal((deps.archiveIfIdle as any).calls.length, 0, "the live campaign's log is not archived");
  assert.deepEqual(exitCodes, []);
});

test("dispatch redrive --override forwards the failed-member override", async () => {
  const { deps } = makeDeps();
  await dispatch({ kind: "redrive", agent: {}, autoPrune: false, override: true, json: false }, deps);
  assert.deepEqual((deps.campaign as any).calls[0][4], { autoPrune: false, resume: true, override: true });
});

test("dispatch campaign --resume still redrives but prints the one-release alias notice pointing at redrive", async () => {
  const { deps, logged } = makeDeps();
  await dispatch(
    {
      kind: "campaign",
      agent: {},
      positional: [],
      name: undefined,
      autoPrune: false,
      resume: true,
      dryRun: false,
      override: false,
      supersede: false,
      includeMerged: false,
      onUnderspecified: undefined,
      json: false,
    },
    deps,
  );
  assert.equal((deps.campaign as any).calls.length, 1);
  assert.ok(
    logged.some((l) => /campaign --resume/.test(l) && /redrive/.test(l)),
    "prints the alias notice",
  );
});

const campaignCmd = (overrides: Partial<Extract<Command, { kind: "campaign" }>> = {}): Extract<Command, { kind: "campaign" }> => ({
  kind: "campaign",
  agent: {},
  positional: ["101"],
  name: undefined,
  autoPrune: false,
  resume: false,
  dryRun: false,
  override: false,
  supersede: false,
  includeMerged: false,
  onUnderspecified: undefined,
  json: false,
  ...overrides,
});

test("dispatch campaign refuses a fresh launch while a campaign for the project is live (#424)", async () => {
  const { deps } = makeDeps({ projectHasLiveCampaign: spy(true) as any });
  await assert.rejects(
    () => dispatch(campaignCmd(), deps),
    (err: Error) => err instanceof Refusal && err.message === "a campaign is already running for demo — campaign refused.",
  );
  // Refused before any step: no agent selection, no leftover archive, no second campaign.
  assert.equal((deps.selectAgent as any).calls.length, 0, "no agent selection on a refused launch");
  assert.equal((deps.archiveLeftoverRun as any).calls.length, 0, "no leftover archive on a refused launch");
  assert.equal((deps.campaign as any).calls.length, 0, "no second campaign process");
});

test("dispatch campaign --dry-run is never refused by a live campaign — it only prints a plan (#424)", async () => {
  const { deps } = makeDeps({
    projectHasLiveCampaign: spy(true) as any,
    expandSelection: spy(Promise.resolve(["101"])) as any,
    runCampaignPlan: spy(Promise.resolve({ waves: [["101"]], waveArgs: '"101"', report: "the plan", suggestedName: "" })) as any,
  });
  // A --dry-run runs nothing but must not throw: it reaches the planner and returns.
  await dispatch(campaignCmd({ dryRun: true }), deps);
  assert.equal((deps.runCampaignPlan as any).calls.length, 1, "the dry-run planned rather than refusing");
  assert.equal((deps.campaign as any).calls.length, 0, "a dry-run still runs no campaign");
});

// `campaign --dry-run` is the triager's self-check (docs/ticket-contract.md): after the plan
// output it prints every selected ticket's resolved file-set and `confident` verdict, through
// the same resolver path the planner uses (#476).
const twoTicketVerdicts = [
  { id: "101", confident: true, files: ["src/a.ts", "docs/b.md"] },
  { id: "102", confident: false, files: [] },
];

test("dispatch campaign --dry-run logs each selected ticket's file-set verdict after the plan output (#476)", async () => {
  const { deps, logged } = makeDeps({
    expandSelection: spy(Promise.resolve(["101", "102"])) as any,
    runCampaignPlan: spy(
      Promise.resolve({ waves: [["101", "102"]], waveArgs: '"101 102"', report: "the plan", suggestedName: "gateway", alreadyMerged: [] }),
    ) as any,
    runFilesetCheck: spy(Promise.resolve(twoTicketVerdicts)) as any,
  });
  await dispatch(campaignCmd({ positional: ["101", "102"], dryRun: true }), deps);
  assert.deepEqual((deps.runFilesetCheck as any).calls, [[deps.cfg, ["101", "102"]]], "checks exactly the ids handed to the planner");
  assert.equal(logged[0], '"101 102"', "the wave args stay the first logged line");
  const out = logged.join("\n");
  const confident = out.indexOf("#101  confident — `src/a.ts`, `docs/b.md`");
  const notConfident = out.indexOf("#102  NOT confident — campaign would halt (planning)");
  assert.ok(confident > out.indexOf('suggested name: --name "gateway"'), "the confident line follows the plan output");
  assert.ok(notConfident > confident, "one line per id, in selection order");
});

test("dispatch campaign --dry-run over a single id still logs that ticket's file-set line, though the plan skips the check (#476)", async () => {
  const { deps, logged } = makeDeps({
    expandSelection: spy(Promise.resolve(["101"])) as any,
    runCampaignPlan: spy(Promise.resolve({ waves: [["101"]], waveArgs: '"101"', report: "the plan", alreadyMerged: [] })) as any,
    runFilesetCheck: spy(Promise.resolve([twoTicketVerdicts[0]])) as any,
  });
  await dispatch(campaignCmd({ positional: ["101"], dryRun: true }), deps);
  assert.deepEqual((deps.runFilesetCheck as any).calls, [[deps.cfg, ["101"]]]);
  assert.ok(logged.join("\n").includes("#101  confident — `src/a.ts`, `docs/b.md`"));
});

// `campaign --dry-run` reads its wave count as time (#615): the waves times the median past
// merged-base gate, read from the project's gate history (archives, then the live log).
const pastIntegration = (seconds: number[]) => [
  { ts: "2026-10-01T00:00:00Z", event: "merged", taskId: "1" },
  ...seconds.map((s) => ({ ts: "2026-10-01T00:00:01Z", event: "gate-result", cmd: "make test", exitCode: 0, seconds: s, outFile: "o" })),
  { ts: "2026-10-01T00:00:02Z", event: "base-gate", green: true },
];

test("dispatch campaign --dry-run estimates the plan's base-gate time from the median past merged-base gate, after the plan (#615)", async () => {
  const history = [
    ...pastIntegration([52, 20]),
    ...pastIntegration([60]),
    // a `vetinari baseline` run and a branch gate: never a merged-base gate
    { ts: "2026-10-01T00:01:00Z", event: "gate-result", cmd: "make test", exitCode: 0, seconds: 900, outFile: "o" },
    { ts: "2026-10-01T00:01:01Z", event: "gate-result", taskId: "2", cmd: "make test", exitCode: 0, seconds: 900, outFile: "o" },
    ...pastIntegration([80]),
  ];
  const { deps, logged } = makeDeps({
    expandSelection: spy(Promise.resolve(["101", "102", "103"])) as any,
    runCampaignPlan: spy(
      Promise.resolve({ waves: [["101"], ["102"], ["103"]], waveArgs: '"101" "102" "103"', report: "the plan", alreadyMerged: [] }),
    ) as any,
    readGateHistory: spy(history) as any,
  });
  await dispatch(campaignCmd({ positional: ["101", "102", "103"], dryRun: true }), deps);
  assert.deepEqual((deps.readGateHistory as any).calls, [[deps.cfg]]);
  const estimate = logged.indexOf("base gates: ~3 × 1m12s (median of 3 past base gates) ≈ 4m");
  assert.ok(estimate > logged.indexOf("the plan"), `the estimate follows the provenance report:\n${logged.join("\n")}`);
});

test("dispatch campaign --dry-run with no past merged-base gate says there is no history, and gives no number (#615)", async () => {
  const { deps, logged } = makeDeps({
    expandSelection: spy(Promise.resolve(["101"])) as any,
    runCampaignPlan: spy(Promise.resolve({ waves: [["101"]], waveArgs: '"101"', report: "the plan", alreadyMerged: [] })) as any,
  });
  await dispatch(campaignCmd({ positional: ["101"], dryRun: true }), deps);
  assert.ok(logged.includes("base gates: no estimate — no merged-base gate in this project's history yet"), logged.join("\n"));
});

test("dispatch campaign without --dry-run never resolves the file-set check, even when its plan refuses (#476)", async () => {
  const ran = makeDeps({
    expandSelection: spy(Promise.resolve(["101", "102"])) as any,
    runCampaignPlan: spy(Promise.resolve({ waves: [["101", "102"]], waveArgs: '"101 102"', report: "the plan", alreadyMerged: [] })) as any,
  });
  await dispatch(campaignCmd({ positional: ["101", "102"] }), ran.deps);
  assert.equal((ran.deps.campaign as any).calls.length, 1, "the campaign ran");
  assert.equal((ran.deps.runFilesetCheck as any).calls.length, 0);

  const refusal = new Refusal("campaign: #102 has no confident file-set.");
  const refused = makeDeps({
    expandSelection: spy(Promise.resolve(["101", "102"])) as any,
    runCampaignPlan: (() => Promise.reject(refusal)) as any,
  });
  await assert.rejects(dispatch(campaignCmd({ positional: ["101", "102"] }), refused.deps), (err) => err === refusal);
  assert.equal((refused.deps.runFilesetCheck as any).calls.length, 0);
});

test("dispatch campaign --dry-run whose plan refuses (no TTY, no flag) logs each file-set line, then rejects with that same Refusal (#476)", async () => {
  const refusal = new Refusal("campaign: #102 has no confident file-set. Add the file data to the issue(s) and re-run.");
  const { deps, logged } = makeDeps({
    isTTY: false,
    expandSelection: spy(Promise.resolve(["101", "102"])) as any,
    runCampaignPlan: (() => Promise.reject(refusal)) as any,
    runFilesetCheck: spy(Promise.resolve(twoTicketVerdicts)) as any,
  });
  await assert.rejects(dispatch(campaignCmd({ positional: ["101", "102"], dryRun: true }), deps), (err) => err === refusal);
  const out = logged.join("\n");
  assert.ok(out.includes("#101  confident — `src/a.ts`, `docs/b.md`"));
  assert.ok(out.includes("#102  NOT confident — campaign would halt (planning)"));
});

test("dispatch campaign --resume refuses like redrive while a campaign is live — one line, no campaign, no exit code (#424)", async () => {
  const { deps, logged, exitCodes } = makeDeps({ projectHasLiveCampaign: spy(true) as any });
  await dispatch(campaignCmd({ positional: [], resume: true }), deps);
  assert.equal((deps.selectAgent as any).calls.length, 0, "no agent selection on a refused resume");
  assert.equal((deps.campaign as any).calls.length, 0, "the live campaign owns the re-admit — no second process");
  assert.deepEqual(exitCodes, [], "an alias refusal sets no exit code, exactly as redrive");
  assert.ok(
    logged.some((l) => l === "a campaign is already running for demo — it will pick up the work; redrive refused."),
    "it logs redrive's existing refusal line",
  );
});

test("dispatch campaign --resume that loses the lease race to a live campaign refuses like redrive — no archive, no exit code (#527)", async () => {
  const { deps, logged, exitCodes } = makeDeps({ campaign: losesLeaseRace() });
  await dispatch(campaignCmd({ positional: [], resume: true }), deps);
  assert.equal(logged.at(-1), "a campaign is already running for demo — it will pick up the work; redrive refused.");
  assert.equal((deps.archiveIfIdle as any).calls.length, 0, "the live campaign's log is not archived");
  assert.deepEqual(exitCodes, []);
});

test("dispatch campaign that loses the lease race to a live campaign surfaces the Refusal (#527)", async () => {
  const { deps } = makeDeps({
    campaign: losesLeaseRace(),
    expandSelection: spy(Promise.resolve(["101"])) as any,
    runCampaignPlan: spy(Promise.resolve({ waves: [["101"]], waveArgs: '"101"', report: "the plan", suggestedName: "" })) as any,
  });
  await assert.rejects(
    () => dispatch(campaignCmd(), deps),
    (err: Error) => err instanceof Refusal && err.message === "a campaign is already running for demo — campaign refused.",
  );
  assert.equal((deps.archiveIfIdle as any).calls.length, 0);
});

test("dispatch campaign with an empty selection throws the needs-an-issue message", async () => {
  const { deps } = makeDeps();
  await assert.rejects(
    dispatch(
      {
        kind: "campaign",
        agent: {},
        positional: [],
        name: undefined,
        autoPrune: false,
        resume: false,
        dryRun: false,
        override: false,
        supersede: false,
        includeMerged: false,
        onUnderspecified: undefined,
        json: false,
      },
      deps,
    ),
    /campaign needs at least one issue id or label/,
  );
});

test("dispatch campaign --override runs each positional as a literal wave via expandSelection", async () => {
  const { deps } = makeDeps({
    expandSelection: spy(Promise.resolve(["436", "611"])) as any,
  });
  await dispatch(
    {
      kind: "campaign",
      agent: {},
      positional: ["436 611"],
      name: undefined,
      autoPrune: false,
      resume: false,
      dryRun: false,
      override: true,
      supersede: false,
      includeMerged: false,
      onUnderspecified: undefined,
      json: false,
    },
    deps,
  );
  assert.deepEqual((deps.campaign as any).calls, [[deps.cfg, [["436", "611"]], deps.host, undefined, { autoPrune: false }]]);
  assert.equal((deps.runCampaignPlan as any).calls.length, 0);
});

test("dispatch campaign default plans the selection then runs the planned waves", async () => {
  const { deps } = makeDeps({
    expandSelection: spy(Promise.resolve(["436"])) as any,
    runCampaignPlan: spy(Promise.resolve({ waves: [["436"]], waveArgs: '"436"', report: "the plan", suggestedName: "" })) as any,
  });
  await dispatch(
    {
      kind: "campaign",
      agent: {},
      positional: ["436"],
      name: "n",
      autoPrune: false,
      resume: false,
      dryRun: false,
      override: false,
      supersede: false,
      includeMerged: false,
      onUnderspecified: "drop",
      json: false,
    },
    deps,
  );
  assert.equal((deps.runCampaignPlan as any).calls.length, 1);
  assert.deepEqual((deps.campaign as any).calls, [[deps.cfg, [["436"]], deps.host, "n", { autoPrune: false }]]);
});

test("dispatch campaign passes the plan's waived summary on to campaign() to record on campaign-start", async () => {
  const { deps } = makeDeps({
    expandSelection: spy(Promise.resolve(["436", "611"])) as any,
    runCampaignPlan: spy(
      Promise.resolve({ waves: [["436", "611"]], waveArgs: '"436 611"', report: "the plan", waived: { "DESIGN.md": 2 } }),
    ) as any,
  });
  await dispatch(
    {
      kind: "campaign",
      agent: {},
      positional: ["436", "611"],
      name: undefined,
      autoPrune: false,
      resume: false,
      dryRun: false,
      override: false,
      supersede: false,
      includeMerged: false,
      onUnderspecified: undefined,
      json: false,
    },
    deps,
  );
  assert.deepEqual((deps.campaign as any).calls, [
    [deps.cfg, [["436", "611"]], deps.host, undefined, { autoPrune: false, waived: { "DESIGN.md": 2 } }],
  ]);
});

test("dispatch campaign passes the plan's resolved file keys on to campaign() to record on campaign-start (#658)", async () => {
  const { deps } = makeDeps({
    expandSelection: spy(Promise.resolve(["436", "611"])) as any,
    runCampaignPlan: spy(
      Promise.resolve({
        waves: [["436", "611"]],
        waveArgs: '"436 611"',
        report: "the plan",
        fileKeys: { "436": ["src/a.ts", "DESIGN.md"], "611": ["src/b.ts"] },
      }),
    ) as any,
  });
  await dispatch(
    {
      kind: "campaign",
      agent: {},
      positional: ["436", "611"],
      name: undefined,
      autoPrune: false,
      resume: false,
      dryRun: false,
      override: false,
      supersede: false,
      includeMerged: false,
      onUnderspecified: undefined,
      json: false,
    },
    deps,
  );
  assert.deepEqual((deps.campaign as any).calls, [
    [
      deps.cfg,
      [["436", "611"]],
      deps.host,
      undefined,
      { autoPrune: false, fileKeys: { "436": ["src/a.ts", "DESIGN.md"], "611": ["src/b.ts"] } },
    ],
  ]);
});

test("dispatch campaign --dry-run plans but runs nothing", async () => {
  const { deps } = makeDeps({
    expandSelection: spy(Promise.resolve(["436"])) as any,
    runCampaignPlan: spy(Promise.resolve({ waves: [["436"]], waveArgs: '"436"', report: "the plan", suggestedName: "big" })) as any,
  });
  await dispatch(
    {
      kind: "campaign",
      agent: {},
      positional: ["436"],
      name: undefined,
      autoPrune: false,
      resume: false,
      dryRun: true,
      override: false,
      supersede: false,
      includeMerged: false,
      onUnderspecified: undefined,
      json: false,
    },
    deps,
  );
  assert.equal((deps.runCampaignPlan as any).calls.length, 1);
  assert.equal((deps.campaign as any).calls.length, 0);
});

test("dispatch campaign default prints the plan provenance and streams no JSON without --json (#299)", async () => {
  const { deps, logged } = makeDeps({
    expandSelection: spy(Promise.resolve(["436"])) as any,
    runCampaignPlan: spy(Promise.resolve({ waves: [["436"]], waveArgs: '"436"', report: "the plan", suggestedName: "" })) as any,
  });
  const json = await withEnv({ VETINARI_JSON: undefined }, async () => {
    await dispatch(
      {
        kind: "campaign",
        agent: {},
        positional: ["436"],
        name: "n",
        autoPrune: false,
        resume: false,
        dryRun: false,
        override: false,
        supersede: false,
        includeMerged: false,
        onUnderspecified: undefined,
        json: false,
      },
      deps,
    );
    return process.env.VETINARI_JSON;
  });
  assert.ok(logged.includes("the plan"), "prints the plan provenance");
  assert.notEqual(json, "1", "does not switch on the JSON event stream");
});

test("dispatch campaign --json switches on the raw event stream and suppresses the plan provenance (#299)", async () => {
  const { deps, logged } = makeDeps({
    expandSelection: spy(Promise.resolve(["436"])) as any,
    runCampaignPlan: spy(Promise.resolve({ waves: [["436"]], waveArgs: '"436"', report: "the plan", suggestedName: "" })) as any,
  });
  const json = await withEnv({ VETINARI_JSON: undefined }, async () => {
    await dispatch(
      {
        kind: "campaign",
        agent: {},
        positional: ["436"],
        name: "n",
        autoPrune: false,
        resume: false,
        dryRun: false,
        override: false,
        supersede: false,
        includeMerged: false,
        onUnderspecified: undefined,
        json: true,
      },
      deps,
    );
    return process.env.VETINARI_JSON;
  });
  assert.equal(json, "1", "sets VETINARI_JSON so the run logger streams raw events to stdout");
  assert.ok(!logged.includes("the plan"), "the human plan provenance is suppressed under --json");
});

test("dispatch run --json switches on the raw event stream for the single loop (#299)", async () => {
  const { deps } = makeDeps();
  const json = await withEnv({ VETINARI_JSON: undefined }, async () => {
    await dispatch({ kind: "run", agent: {}, args: ["436"], json: true }, deps);
    return process.env.VETINARI_JSON;
  });
  assert.equal(json, "1");
});

test("dispatch prune routes to runPrune with the parsed target and flags", async () => {
  const { deps } = makeDeps();
  await dispatch({ kind: "prune", target: "436", dryRun: true, purge: false, json: false }, deps);
  assert.deepEqual((deps.runPrune as any).calls, [
    [deps.cfg, "436", { project: undefined, dryRun: true, purge: false, host: deps.host, liveCampaign: false }],
  ]);
});

test("dispatch prune tells runPrune whether a live campaign holds the project (#651)", async () => {
  const { deps } = makeDeps({ projectHasLiveCampaign: spy(true) as any });
  await dispatch({ kind: "prune", target: "436", dryRun: false, purge: false, json: false }, deps);
  assert.deepEqual((deps.projectHasLiveCampaign as any).calls, [[deps.host.configDir, deps.cfg.project]]);
  assert.equal((deps.runPrune as any).calls[0][2].liveCampaign, true);
});

test("dispatch prune names kept in-flight members as still running, never as banked (#651)", async () => {
  const result = {
    mode: "prune",
    project: "demo",
    target: "101",
    dropped: [],
    kept: ["99"],
    keptInFlight: ["101", "102"],
    inFlightWave: 0,
    remaining: [["101", "102"], ["103"]],
    parkedDropped: [],
  };
  const { deps, logged } = makeDeps({ runPrune: spy(Promise.resolve(result)) as any });
  await dispatch({ kind: "prune", target: "101", dryRun: false, purge: false, json: false }, deps);
  assert.ok(logged.includes("prune #101 → nothing to drop (keeping banked #99) (still running in wave 1: #101, #102)"), logged.join("\n"));
});

test("dispatch prune forwards a project qualifier to runPrune", async () => {
  const { deps } = makeDeps();
  await dispatch({ kind: "prune", project: "vetinari", target: "436", dryRun: false, purge: false, json: false }, deps);
  assert.deepEqual((deps.runPrune as any).calls, [
    [deps.cfg, "436", { project: "vetinari", dryRun: false, purge: false, host: deps.host, liveCampaign: false }],
  ]);
});

test("dispatch graft routes to runGraft with the parsed ids and flag", async () => {
  const { deps } = makeDeps();
  await dispatch({ kind: "graft", ids: ["436", "611"], dryRun: false, json: false }, deps);
  assert.deepEqual((deps.runGraft as any).calls, [[deps.cfg, ["436", "611"], { project: undefined, dryRun: false }]]);
});

test("parseArgs maps `replan` and reads --dry-run", () => {
  assert.deepEqual(parseArgs(["replan"]), { kind: "replan", dryRun: false });
  assert.deepEqual(parseArgs(["replan", "--dry-run"]), { kind: "replan", dryRun: true });
});

test("dispatch replan routes to runReplan and prints the report and that the event was appended", async () => {
  const { deps, logged } = makeDeps();
  await dispatch({ kind: "replan", dryRun: false }, deps);
  assert.deepEqual((deps.runReplan as any).calls, [[deps.cfg, { dryRun: false }]]);
  assert.ok(logged.includes("new: 1 wave remaining (wave 2)"), logged.join("\n"));
  assert.ok(
    logged.some((l) => l.startsWith("replan event appended")),
    logged.join("\n"),
  );
});

test("dispatch replan --dry-run prints the report and says nothing was logged", async () => {
  const { deps, logged } = makeDeps({
    runReplan: spy(
      Promise.resolve({ started: 1, current: [["102"], ["103"]], next: [["102", "103"]], unchanged: false, applied: false }),
    ) as unknown as DispatchDeps["runReplan"],
  });
  await dispatch({ kind: "replan", dryRun: true }, deps);
  assert.ok(logged.includes("current: 2 waves remaining (waves 2–3)"), logged.join("\n"));
  assert.ok(logged.includes("dry run — nothing logged"), logged.join("\n"));
  assert.ok(!logged.some((l) => l.startsWith("replan event appended")));
});

test("dispatch graft forwards a project qualifier to runGraft", async () => {
  const { deps } = makeDeps();
  await dispatch({ kind: "graft", project: "vetinari", ids: ["436"], dryRun: false, json: false }, deps);
  assert.deepEqual((deps.runGraft as any).calls, [[deps.cfg, ["436"], { project: "vetinari", dryRun: false }]]);
});

// No JSON reaches stdout without `--json` (design §11): a `--dry-run` closure emits its
// machine `prune-closure`/`graft-closure {json}` line only under `--json`; the dashboard
// preview shells pass it. The human prose stays either way.
test("dispatch prune --dry-run emits the machine closure line only under --json", async () => {
  const withClosure = {
    mode: "prune",
    project: "demo",
    repo: undefined,
    title: undefined,
    target: "436",
    dropped: [],
    kept: [],
    keptInFlight: [],
    remaining: [],
    parkedDropped: [],
    closure: { project: "demo", repo: undefined, target: "436", dropped: [], keptBanked: [], remaining: [] },
  };
  const noJson = makeDeps({ runPrune: spy(Promise.resolve(withClosure)) as any });
  await dispatch({ kind: "prune", target: "436", dryRun: true, purge: false, json: false }, noJson.deps);
  assert.ok(!noJson.logged.some((l) => l.startsWith("prune-closure")), "no closure JSON without --json");

  const withJson = makeDeps({ runPrune: spy(Promise.resolve(withClosure)) as any });
  await dispatch({ kind: "prune", target: "436", dryRun: true, purge: false, json: true }, withJson.deps);
  assert.ok(
    withJson.logged.some((l) => l.startsWith("prune-closure ")),
    "closure JSON under --json",
  );
});

test("dispatch graft --dry-run emits the machine closure line only under --json", async () => {
  const withClosure = {
    project: "demo",
    repo: undefined,
    titles: {},
    ids: ["436"],
    rejected: [],
    placement: [],
    remaining: [],
    applied: false,
    closure: { project: "demo", repo: undefined, ids: ["436"], placement: [], remaining: [], rejected: [] },
  };
  const noJson = makeDeps({ runGraft: spy(Promise.resolve(withClosure)) as any });
  await dispatch({ kind: "graft", ids: ["436"], dryRun: true, json: false }, noJson.deps);
  assert.ok(!noJson.logged.some((l) => l.startsWith("graft-closure")), "no closure JSON without --json");

  const withJson = makeDeps({ runGraft: spy(Promise.resolve(withClosure)) as any });
  await dispatch({ kind: "graft", ids: ["436"], dryRun: true, json: true }, withJson.deps);
  assert.ok(
    withJson.logged.some((l) => l.startsWith("graft-closure ")),
    "closure JSON under --json",
  );
});

test("dispatch graft on a real (non-dry-run) rejection prints the prose, emits the closure line only under --json, and exits non-zero", async () => {
  const closure = {
    project: "demo",
    repo: undefined,
    ids: ["202"],
    placement: [],
    remaining: [["101"], ["202"]],
    rejected: [{ id: "202", reason: "already-in-campaign" as const }],
  };
  const rejecting = (): Promise<never> =>
    Promise.reject(new GraftRejectedError("graft rejected — nothing added (already in the campaign: #202).", closure));

  // Without --json: the human prose prints, no JSON on stdout, exit non-zero.
  const noJson = makeDeps({ runGraft: (() => rejecting()) as unknown as DispatchDeps["runGraft"] });
  await dispatch({ kind: "graft", ids: ["202"], dryRun: false, json: false }, noJson.deps);
  assert.ok(
    noJson.logged.some((l) => /graft rejected — nothing added \(already in the campaign: #202\)/.test(l)),
    "prints the prose",
  );
  assert.ok(!noJson.logged.some((l) => l.startsWith("graft-closure")), "no closure JSON without --json");
  assert.deepEqual(noJson.exitCodes, [1], "a rejected graft exits non-zero");

  // With --json: the machine `graft-closure {json}` line is emitted too (design §11).
  const withJson = makeDeps({ runGraft: (() => rejecting()) as unknown as DispatchDeps["runGraft"] });
  await dispatch({ kind: "graft", ids: ["202"], dryRun: false, json: true }, withJson.deps);
  assert.ok(
    withJson.logged.some((l) => l === `graft-closure ${JSON.stringify(closure)}`),
    "closure JSON under --json",
  );
  assert.deepEqual(withJson.exitCodes, [1]);
});

test("dispatch graft on a Refusal (a precondition throw) reports the message on stderr and exits 4 — no stack-trace footer", async () => {
  // A precondition throw ("no campaign", "settled", bad config) is a Refusal, NOT a rejection —
  // it carries no closure. The operator (via the dashboard route lifting the child's last stderr
  // line, #367) needs runGraft's sentence, not a Node stack ending in "Node.js vX", so dispatchGraft
  // prints just the message to stderr and exits 4 (refused), like every other refusal.
  const refusing = (): Promise<never> =>
    Promise.reject(new Refusal("graft adds to an open campaign, but the latest one is settled — every member merged."));
  const { deps, logged, errored, exitCodes } = makeDeps({ runGraft: (() => refusing()) as unknown as DispatchDeps["runGraft"] });
  await dispatch({ kind: "graft", ids: ["640"], dryRun: false, json: false }, deps);
  assert.deepEqual(errored, ["graft adds to an open campaign, but the latest one is settled — every member merged."]);
  assert.ok(!logged.some((l) => l.startsWith("graft-closure")), "a refused graft prints no closure line");
  assert.deepEqual(exitCodes, [4]);
});

test("dispatch graft on an unexpected defect (a non-Refusal, non-rejection throw) keeps its clean-message exit-1 fallback", async () => {
  // Genuine defects keep today's graft behavior (message on stderr, exit 1) — this ticket only
  // moves refusals to exit 4; how defects are reported is unchanged.
  const broken = (): Promise<never> => Promise.reject(new Error("unexpected kaboom"));
  const { deps, errored, exitCodes } = makeDeps({ runGraft: (() => broken()) as unknown as DispatchDeps["runGraft"] });
  await dispatch({ kind: "graft", ids: ["640"], dryRun: false, json: false }, deps);
  assert.deepEqual(errored, ["unexpected kaboom"]);
  assert.deepEqual(exitCodes, [1]);
});

test("identityLine names project, repo and title, and degrades each end gracefully", () => {
  assert.equal(identityLine("vetinari", "jjforge/vetinari", "42", "Fix the thing"), 'vetinari · jjforge/vetinari#42 — "Fix the thing"');
  // No title → project · repo#id.
  assert.equal(identityLine("vetinari", "jjforge/vetinari", "42"), "vetinari · jjforge/vetinari#42");
  // No repo → project and id.
  assert.equal(identityLine("vetinari", undefined, "42", "Fix the thing"), 'vetinari #42 — "Fix the thing"');
  assert.equal(identityLine("vetinari", undefined, "42"), "vetinari #42");
});

test("dispatch prune leads with the project/repo/title identity line", async () => {
  const result = {
    mode: "prune",
    project: "vetinari",
    repo: "jjforge/vetinari",
    title: "Fix the thing",
    target: "42",
    dropped: ["42"],
    kept: [],
    keptInFlight: [],
    remaining: [["101"]],
    parkedDropped: [],
  };
  const { deps, logged } = makeDeps({ runPrune: spy(Promise.resolve(result)) as any });
  await dispatch({ kind: "prune", target: "42", dryRun: false, purge: false, json: false }, deps);
  assert.equal(logged[0], 'vetinari · jjforge/vetinari#42 — "Fix the thing"');
});

// A dry-run clears nothing, so its report must read as a preview, not a completed side-effect.
// The parked-record line branches on `cmd.dryRun` the way its --purge neighbour already does.
test("dispatch prune --dry-run reports the parked record in the future tense (would clear), not the past", async () => {
  const result = {
    mode: "prune",
    project: "demo",
    repo: undefined,
    title: undefined,
    target: "101",
    dropped: ["101"],
    kept: [],
    keptInFlight: [],
    remaining: [["102", "103"]],
    parkedDropped: ["101"],
    closure: { project: "demo", repo: undefined, target: "101", dropped: ["101"], keptBanked: [], remaining: [["102", "103"]] },
  };
  const { deps, logged } = makeDeps({ runPrune: spy(Promise.resolve(result)) as any });
  await dispatch({ kind: "prune", target: "101", dryRun: true, purge: false, json: false }, deps);
  const line = logged.find((l) => /parked record/.test(l))!;
  assert.match(
    line,
    /^would clear the parked record for #101 — branch\/worktree\/session kept, resumable \(--purge also drops the branch \+ worktree\)\.$/,
  );
});

test("dispatch prune --purge --dry-run reports the parked record in the future tense (would clear)", async () => {
  const result = {
    mode: "prune",
    project: "demo",
    repo: undefined,
    title: undefined,
    target: "101",
    dropped: ["101"],
    kept: [],
    keptInFlight: [],
    remaining: [["102", "103"]],
    parkedDropped: ["101"],
    closure: { project: "demo", repo: undefined, target: "101", dropped: ["101"], keptBanked: [], remaining: [["102", "103"]] },
  };
  const { deps, logged } = makeDeps({ runPrune: spy(Promise.resolve(result)) as any });
  await dispatch({ kind: "prune", target: "101", dryRun: true, purge: true, json: false }, deps);
  const line = logged.find((l) => /parked record/.test(l))!;
  assert.equal(line, "would clear the parked record for #101.");
});

// An applied prune still reports the completed side-effect in the past tense — unchanged by the fix.
test("dispatch prune (applied) reports the parked record as cleared, past tense", async () => {
  const result = {
    mode: "prune",
    project: "demo",
    repo: undefined,
    title: undefined,
    target: "101",
    dropped: ["101"],
    kept: [],
    keptInFlight: [],
    remaining: [["102", "103"]],
    parkedDropped: ["101"],
  };
  const { deps, logged } = makeDeps({ runPrune: spy(Promise.resolve(result)) as any });
  await dispatch({ kind: "prune", target: "101", dryRun: false, purge: false, json: false }, deps);
  const line = logged.find((l) => /parked record/.test(l))!;
  assert.equal(
    line,
    "cleared parked record for #101 — branch/worktree/session kept, resumable (--purge also drops the branch + worktree).",
  );
});

test("dispatch graft leads with an identity line per grafted id", async () => {
  const result = {
    project: "vetinari",
    repo: "jjforge/vetinari",
    titles: { "301": "First", "302": "Second" },
    ids: ["301", "302"],
    rejected: [],
    placement: [
      { id: "301", wave: 2 },
      { id: "302", wave: 2 },
    ],
    remaining: [["101"], ["301", "302"]],
    applied: true,
  };
  const { deps, logged } = makeDeps({ runGraft: spy(Promise.resolve(result)) as any });
  await dispatch({ kind: "graft", ids: ["301", "302"], dryRun: false, json: false }, deps);
  assert.equal(logged[0], 'vetinari · jjforge/vetinari#301 — "First"');
  assert.equal(logged[1], 'vetinari · jjforge/vetinari#302 — "Second"');
});

// A paused campaign's event log where issue 436 (its only member) parked — the wave never
// closed, so a redrive still has work to land once the answer re-admits it.
const pausedCampaignAfterGreen = () => [
  { event: "campaign-start", waves: [["436"]] },
  { event: "wave-start", index: 0, tasks: ["436"] },
  { event: "parked", taskId: "436", reason: "question" },
  { event: "campaign-parked", index: 0, reason: "question", detail: "parked: 436" },
];

test("dispatch answer on an unparked issue reports it and exits 0 — never runs or redrives (§7)", async () => {
  const { deps, logged, exitCodes } = makeDeps({
    hasParked: spy(false) as any,
  });
  await dispatch({ kind: "answer", taskId: "436", text: ["ok"] }, deps);
  assert.equal((deps.answerParked as any).calls.length, 0, "nothing to deliver to");
  assert.equal((deps.runLoop as any).calls.length, 0, "an unparked issue never runs");
  assert.equal((deps.campaign as any).calls.length, 0, "an unparked issue never redrives");
  assert.ok(
    logged.some((l) => /not parked/i.test(l)),
    "the report names it not parked",
  );
  assert.deepEqual(exitCodes, []); // exit stays 0
});

test("dispatch answer delivers to the record and, with a live campaign lease, stops there — no run, no redrive (§5 step 3, §8)", async () => {
  const { deps } = makeDeps({
    projectHasLiveCampaign: spy(true) as any,
    readEventLog: spy(pausedCampaignAfterGreen()) as any,
  });
  await dispatch({ kind: "answer", taskId: "436", text: ["ok"] }, deps);
  assert.deepEqual((deps.answerParked as any).calls, [[deps.cfg, "436", "ok"]], "the answer is written into the record");
  assert.equal((deps.runLoop as any).calls.length, 0, "the live campaign re-admits — the answer never runs the loop itself");
  assert.equal((deps.campaign as any).calls.length, 0, "no second process redrives over a live campaign");
});

// The `answered` rows a dispatch wrote through `cfg.log.log`.
const answeredRows = (cfg: DispatchDeps["cfg"]) => ((cfg.log.log as any).calls as unknown[][]).filter(([event]) => event === "answered");

test("dispatch answer appends one `answered` event with its task id and source once delivered (defaults to cli)", async () => {
  const { deps, cfg } = makeDeps({ projectHasLiveCampaign: spy(true) as any });
  await withEnv({ VETINARI_ANSWER_SOURCE: undefined }, async () => {
    await dispatch({ kind: "answer", taskId: "436", text: ["ok"] }, deps);
  });
  assert.deepEqual(answeredRows(cfg), [["answered", { taskId: "436", source: "cli" }]]);
});

for (const source of ["ui", "telegram"] as const) {
  test(`dispatch answer's \`answered\` event takes its source from VETINARI_ANSWER_SOURCE (${source})`, async () => {
    const { deps, cfg } = makeDeps({ projectHasLiveCampaign: spy(true) as any });
    await withEnv({ VETINARI_ANSWER_SOURCE: source }, async () => {
      await dispatch({ kind: "answer", taskId: "436", text: ["ok"] }, deps);
    });
    assert.deepEqual(answeredRows(cfg), [["answered", { taskId: "436", source }]]);
  });
}

test("dispatch answer appends no `answered` event for a not-parked no-op or a refused answer", async () => {
  const notParked = makeDeps({ hasParked: spy(false) as any });
  await dispatch({ kind: "answer", taskId: "436", text: ["ok"] }, notParked.deps);
  assert.deepEqual(answeredRows(notParked.cfg), []);
  for (const reason of ["stopped", "outdated-agent", "conflict"]) {
    const refused = makeDeps({
      listParked: spy([{ taskId: "436", reason, branch: "agent/436", parkedAt: "t", question: "?" }]) as any,
    });
    await assert.rejects(() => dispatch({ kind: "answer", taskId: "436", text: ["ok"] }, refused.deps));
    assert.deepEqual(answeredRows(refused.cfg), [], `a refused ${reason} answer logs nothing`);
  }
  const sessionless = makeDeps({
    listParked: spy([{ taskId: "436", reason: "stalled", branch: "agent/436", parkedAt: "t", question: "?" }]) as any,
  });
  (sessionless.cfg as any).postComment = undefined;
  await assert.rejects(() => dispatch({ kind: "answer", taskId: "436", text: ["ok"] }, sessionless.deps));
  assert.deepEqual(answeredRows(sessionless.cfg), [], "a refused session-less answer logs nothing");
});

test("dispatch answer whose delivery finds the record gone reports it not parked — no `answered`, no ack, no re-admit (#570)", async () => {
  // The record passed `hasParked`, then was cleared before `answerParked` took the parked lock.
  const { deps, cfg, logged } = makeDeps({
    answerParked: spy(false) as any,
    listParked: spy([
      { taskId: "436", reason: "question", branch: "agent/436", parkedAt: "t", question: "?", sessionId: "s", tgMessageId: 12 },
    ]) as any,
    readEventLog: spy(pausedCampaignAfterGreen()) as any,
  });
  await withEnv({ VETINARI_ANSWER_SOURCE: "telegram" }, async () => {
    await dispatch({ kind: "answer", taskId: "436", text: ["ok"] }, deps);
  });
  assert.ok(logged.includes("436 is not parked — nothing to answer."), "the not-parked line is logged");
  assert.deepEqual(answeredRows(cfg), [], "no `answered` row for an answer that delivered nothing");
  assert.equal((deps.runLoop as any).calls.length, 0, "nothing runs");
  assert.equal((deps.campaign as any).calls.length, 0, "nothing redrives");
  assert.equal((deps.enqueueOutbound as any).calls.length, 0, "no answer-ack is enqueued");
});

// Run `fn` with VETINARI_ANSWER_SOURCE set to `source` (unset when undefined), restoring it after.
function withAnswerSource(source: string | undefined, fn: () => Promise<unknown>) {
  return withEnv({ VETINARI_ANSWER_SOURCE: source }, fn);
}

// A parked question for 436 the gateway announced as Telegram message 42.
const announcedQuestion = {
  taskId: "436",
  reason: "question",
  sessionId: "s",
  branch: "agent/436",
  parkedAt: "t",
  question: "?",
  tgMessageId: 42,
};

// The `answer-ack` records a dispatch enqueued.
const answerAcks = (deps: DispatchDeps) =>
  ((deps.enqueueOutbound as any).calls as unknown[][]).map(([, msg]) => msg as any).filter((m) => m.event === "answer-ack");

test("dispatch answer from Telegram acknowledges a delivered answer as a reply to the question's message (live campaign)", async () => {
  const { deps } = makeDeps({
    listParked: spy([announcedQuestion]) as any,
    projectHasLiveCampaign: spy(true) as any,
  });
  await withAnswerSource("telegram", () => dispatch({ kind: "answer", taskId: "436", text: ["ok"] }, deps));
  assert.deepEqual(answerAcks(deps), [{ category: "progress", event: "answer-ack", replyTo: 42, text: "answered — #436 will resume" }]);
  assert.equal((deps.enqueueOutbound as any).calls[0][0], deps.cfg);
});

test("dispatch answer from Telegram acknowledges before the redrive it starts itself", async () => {
  let acksAtRedrive = -1;
  const { deps } = makeDeps({
    listParked: spy([announcedQuestion]) as any,
    readEventLog: spy(pausedCampaignAfterGreen()) as any,
    campaign: (async () => {
      acksAtRedrive = answerAcks(deps).length;
      return "done";
    }) as any,
  });
  await withAnswerSource("telegram", () => dispatch({ kind: "answer", taskId: "436", text: ["ok"] }, deps));
  assert.equal(acksAtRedrive, 1, "the acknowledgement is enqueued before the redrive starts");
  assert.deepEqual(
    answerAcks(deps).map((m) => m.text),
    ["answered — #436 will resume"],
  );
});

test("dispatch answer from Telegram on a failed member acknowledges with the `redrive --override` move", async () => {
  const failedAfterAnswer = [...pausedCampaignAfterGreen(), { event: "failed", taskId: "436" }];
  const { deps } = makeDeps({ listParked: spy([announcedQuestion]) as any, readEventLog: spy(failedAfterAnswer) as any });
  await withAnswerSource("telegram", () => dispatch({ kind: "answer", taskId: "436", text: ["ok"] }, deps));
  assert.deepEqual(answerAcks(deps), [
    {
      category: "progress",
      event: "answer-ack",
      replyTo: 42,
      text: "answered — #436 failed earlier; run `vetinari redrive --override` to resume it",
    },
  ]);
});

test("dispatch answer enqueues no acknowledgement for a cli/ui source, an unannounced record, a not-parked no-op or a refused answer", async () => {
  for (const source of [undefined, "cli", "ui"]) {
    const { deps } = makeDeps({ listParked: spy([announcedQuestion]) as any, projectHasLiveCampaign: spy(true) as any });
    await withAnswerSource(source, () => dispatch({ kind: "answer", taskId: "436", text: ["ok"] }, deps));
    assert.deepEqual(answerAcks(deps), [], `no acknowledgement for source ${source}`);
  }
  const { tgMessageId: _, ...unannounced } = announcedQuestion;
  const noMessage = makeDeps({ listParked: spy([unannounced]) as any, projectHasLiveCampaign: spy(true) as any });
  await withAnswerSource("telegram", () => dispatch({ kind: "answer", taskId: "436", text: ["ok"] }, noMessage.deps));
  assert.deepEqual(answerAcks(noMessage.deps), [], "no acknowledgement for a record with no tgMessageId");

  const notParked = makeDeps({ hasParked: spy(false) as any, listParked: spy([announcedQuestion]) as any });
  await withAnswerSource("telegram", () => dispatch({ kind: "answer", taskId: "436", text: ["ok"] }, notParked.deps));
  assert.deepEqual(answerAcks(notParked.deps), [], "no acknowledgement for a not-parked no-op");

  for (const reason of ["stopped", "outdated-agent", "conflict"]) {
    const refused = makeDeps({ listParked: spy([{ ...announcedQuestion, reason }]) as any });
    await withAnswerSource("telegram", () => assert.rejects(() => dispatch({ kind: "answer", taskId: "436", text: ["ok"] }, refused.deps)));
    assert.deepEqual(answerAcks(refused.deps), [], `no acknowledgement for a refused ${reason} answer`);
  }
  const { sessionId: __, ...sessionlessRec } = announcedQuestion;
  const sessionless = makeDeps({ listParked: spy([sessionlessRec]) as any });
  (sessionless.cfg as any).postComment = undefined;
  await withAnswerSource("telegram", () =>
    assert.rejects(() => dispatch({ kind: "answer", taskId: "436", text: ["ok"] }, sessionless.deps)),
  );
  assert.deepEqual(answerAcks(sessionless.deps), [], "no acknowledgement for a refused session-less answer");
});

test("dispatch answer delivers then redrives the paused campaign when no campaign is live (§5 step 3, §7)", async () => {
  const { deps } = makeDeps({
    readEventLog: spy(pausedCampaignAfterGreen()) as any,
  });
  await dispatch({ kind: "answer", taskId: "436", text: ["ok"] }, deps);
  assert.deepEqual((deps.answerParked as any).calls, [[deps.cfg, "436", "ok"]], "the answer is delivered first");
  // No live campaign: a resume redrive re-admits the answered member (which consumes the answer).
  assert.equal((deps.runLoop as any).calls.length, 0, "the answer delivers — the redrive runs the member");
  assert.equal((deps.campaign as any).calls.length, 1);
  assert.deepEqual((deps.campaign as any).calls[0][4], { resume: true });
  assert.equal((deps.archiveIfIdle as any).calls.length, 1, "the answer→redrive path archives once idle");
});

test("dispatch answer whose redrive loses the lease race to a live campaign leaves the re-admit to it — no archive, no exit code (#527)", async () => {
  const { deps, logged, exitCodes } = makeDeps({
    readEventLog: spy(pausedCampaignAfterGreen()) as any,
    campaign: losesLeaseRace(),
  });
  await dispatch({ kind: "answer", taskId: "436", text: ["ok"] }, deps);
  assert.deepEqual((deps.answerParked as any).calls, [[deps.cfg, "436", "ok"]], "the answer is already delivered");
  assert.equal(logged.at(-1), "436 answered — the live campaign will re-admit it.");
  assert.equal((deps.archiveIfIdle as any).calls.length, 0, "the live campaign's log is not archived");
  assert.deepEqual(exitCodes, []);
});

test("dispatch answer on a member whose last outcome is `failed` delivers, skips the redrive and names `vetinari redrive --override`", async () => {
  // The re-admit of the answered park threw and logged `failed`: a plain redrive refuses to re-run
  // a failed member, and `--override` is campaign-wide, so the answer only delivers and hints.
  const failedAfterAnswer = [...pausedCampaignAfterGreen(), { event: "failed", taskId: "436" }];
  const { deps, logged, exitCodes } = makeDeps({ readEventLog: spy(failedAfterAnswer) as any });
  await dispatch({ kind: "answer", taskId: "436", text: ["ok"] }, deps);
  assert.deepEqual((deps.answerParked as any).calls, [[deps.cfg, "436", "ok"]], "the answer is on the record for the override to consume");
  assert.equal((deps.campaign as any).calls.length, 0, "no redrive starts — it would fail the campaign again at once");
  assert.equal((deps.runLoop as any).calls.length, 0);
  assert.ok(
    logged.some((l) => l.includes("vetinari redrive --override")),
    "the hint names the override",
  );
  assert.deepEqual(exitCodes, [], "exit stays 0");
});

test("dispatch answer redrive refuses to start while a campaign lease is live (§7)", async () => {
  const { deps } = makeDeps({
    projectHasLiveCampaign: spy(true) as any,
    readEventLog: spy(pausedCampaignAfterGreen()) as any,
  });
  await dispatch({ kind: "answer", taskId: "436", text: ["ok"] }, deps);
  assert.equal((deps.campaign as any).calls.length, 0, "the live lease blocks the answer's redrive");
});

test("dispatch answer for a standalone park (no campaign) delivers then runs the loop, exiting on its verdict", async () => {
  const { deps, exitCodes } = makeDeps(); // default readEventLog → [] (no campaign started)
  await dispatch({ kind: "answer", taskId: "436", text: ["ok"] }, deps);
  assert.deepEqual((deps.answerParked as any).calls, [[deps.cfg, "436", "ok"]]);
  assert.equal((deps.campaign as any).calls.length, 0, "a standalone park never redrives");
  assert.deepEqual(
    (deps.runLoop as any).calls,
    [[deps.cfg, "436", deps.host]],
    "the run consumes the answered record and takes a host slot",
  );
  assert.deepEqual(exitCodes, [0]); // the standalone green answer exits 0
});

// Both of answer's starts run the pre-launch checks `redrive` and `run` run (#690): a `~/go/pkg/mod`
// mount over an image with no agent-owned `~/go/pkg` is refused after the answer is delivered.
for (const [start, events] of [
  ["redrive of the paused campaign", pausedCampaignAfterGreen()],
  ["standalone run", []],
] as const) {
  test(`dispatch answer refuses unwritable mount parents before its ${start} starts — the answer is still delivered first (#690)`, async () => {
    const { deps } = makeDeps({
      readEventLog: spy(events) as any,
      readMountParentOwners: spy(new Map([["/home/agent/go", process.getuid!()]])) as any,
    });
    const d: DispatchDeps = {
      ...deps,
      cfg: { ...deps.cfg, image: "img", mounts: [{ hostPath: "/cache/go", sandboxPath: "~/go/pkg/mod" }] },
    };
    await assert.rejects(
      dispatch({ kind: "answer", taskId: "436", text: ["ok"] }, d),
      (err: Error) => err instanceof Refusal && /RUN mkdir -p \/home\/agent\/go\/pkg\b/.test(err.message),
    );
    assert.deepEqual((d.answerParked as any).calls, [[d.cfg, "436", "ok"]], "the answer is delivered first");
    assert.equal((d.campaign as any).calls.length, 0, "no campaign starts");
    assert.equal((d.runLoop as any).calls.length, 0, "no run starts");
  });
}

test("dispatch answer runs the same credential preflight as run before delivering (design §3 step 1, §15)", async () => {
  const { deps } = makeDeps();
  await dispatch({ kind: "answer", taskId: "436", text: ["ok"] }, deps);
  // answer carries no --agent flags, so it preflights the project/inherited selection.
  assert.deepEqual((deps.selectAgent as any).calls, [[deps.cfg, {}]], "the provider and its credentials are checked up front");
});

test("dispatch answer preflight refuses before delivering when the agent selection is bad", async () => {
  const { deps } = makeDeps({
    selectAgent: (() => {
      throw new Error('agent provider "codex" has no credentials');
    }) as any,
  });
  await assert.rejects(dispatch({ kind: "answer", taskId: "436", text: ["ok"] }, deps), /no credentials/);
  assert.equal((deps.answerParked as any).calls.length, 0, "a failed preflight delivers nothing");
});

test("dispatch answer with no text throws the needs-a-task-id-and-text message", async () => {
  const { deps } = makeDeps();
  await assert.rejects(dispatch({ kind: "answer", taskId: "436", text: [] }, deps), /answer needs a task id and text/);
});

// A fresh campaign over a leftover parked on a red merged base must not archive it — that would
// strand the park so `redrive` can no longer find it. It refuses and names the redrive (#405).
test("dispatch campaign refuses a fresh planned launch over a red-base park, naming redrive (#405)", async () => {
  const { deps } = makeDeps({
    readEventLog: spy(redBaseParkedCampaign()) as any,
    expandSelection: spy(Promise.resolve(["437"])) as any,
  });
  await assert.rejects(
    () => dispatch(campaignCmd({ positional: ["437"] }), deps),
    (err: Error) => err instanceof Refusal && /wave 1/.test(err.message) && /red/.test(err.message) && /vetinari redrive/.test(err.message),
  );
  assert.equal((deps.archiveLeftoverRun as any).calls.length, 0, "the red-base park is not archived");
  assert.equal((deps.runCampaignPlan as any).calls.length, 0, "refused before planning");
  assert.equal((deps.campaign as any).calls.length, 0);
});

test("dispatch campaign still refuses a fresh launch over a red-base park whose wave also holds a conflict record (#685)", async () => {
  // The guard asks the hold over no records, so a record listed in the same wave never masks the red base.
  const redBaseWithConflict = [
    { event: "campaign-start", waves: [["436", "438"]] },
    { event: "wave-start", index: 0, tasks: ["436", "438"] },
    { event: "green", taskId: "436" },
    { event: "merged", taskId: "436" },
    { event: "green", taskId: "438" },
    { event: "parked", taskId: "438", reason: "conflict" },
    { event: "campaign-parked", index: 0, reason: "red-base", detail: "merged base gated red" },
  ];
  const { deps } = makeDeps({
    readEventLog: spy(redBaseWithConflict) as any,
    listParked: spy([{ taskId: "438", reason: "conflict", branch: "agent/438", parkedAt: "t", question: "conflict" }]) as any,
    expandSelection: spy(Promise.resolve(["437"])) as any,
  });
  await assert.rejects(
    () => dispatch(campaignCmd({ positional: ["437"] }), deps),
    (err: Error) => err instanceof Refusal && /red merged base at wave 1/.test(err.message) && /vetinari redrive/.test(err.message),
  );
  assert.equal((deps.archiveLeftoverRun as any).calls.length, 0, "the red-base park is not archived");
  assert.equal((deps.campaign as any).calls.length, 0);
});

test("dispatch campaign --override also refuses over a red-base park (#405)", async () => {
  const { deps } = makeDeps({
    readEventLog: spy(redBaseParkedCampaign()) as any,
    expandSelection: spy(Promise.resolve(["437"])) as any,
  });
  await assert.rejects(() => dispatch(campaignCmd({ positional: ["437"], override: true }), deps), Refusal);
  assert.equal((deps.archiveLeftoverRun as any).calls.length, 0);
  assert.equal((deps.campaign as any).calls.length, 0);
});

test("dispatch campaign --supersede archives a red-base park and runs fresh (#405)", async () => {
  const { deps } = makeDeps({
    readEventLog: spy(redBaseParkedCampaign()) as any,
    expandSelection: spy(Promise.resolve(["437"])) as any,
    runCampaignPlan: spy(Promise.resolve({ waves: [["437"]], waveArgs: '"437"', report: "the plan", alreadyMerged: [] })) as any,
  });
  await dispatch(campaignCmd({ positional: ["437"], supersede: true }), deps);
  assert.equal((deps.archiveLeftoverRun as any).calls.length, 1);
  assert.equal((deps.campaign as any).calls.length, 1);
});

test("dispatch campaign --dry-run over a red-base park neither refuses nor archives (#405)", async () => {
  const { deps } = makeDeps({
    readEventLog: spy(redBaseParkedCampaign()) as any,
    expandSelection: spy(Promise.resolve(["437"])) as any,
    runCampaignPlan: spy(Promise.resolve({ waves: [["437"]], waveArgs: '"437"', report: "the plan", alreadyMerged: [] })) as any,
  });
  await dispatch(campaignCmd({ positional: ["437"], dryRun: true }), deps);
  assert.equal((deps.archiveLeftoverRun as any).calls.length, 0);
  assert.equal((deps.runCampaignPlan as any).calls.length, 1);
});

for (const [kind, log] of [
  [
    "failed",
    [
      { event: "campaign-start", waves: [["436"]] },
      { event: "wave-start", index: 0, tasks: ["436"] },
      { event: "failed", taskId: "436" },
      { event: "campaign-failed", detail: "436 failed" },
    ],
  ],
  [
    "question-parked",
    [
      { event: "campaign-start", waves: [["436"]] },
      { event: "wave-start", index: 0, tasks: ["436"] },
      { event: "parked", taskId: "436", reason: "question" },
      { event: "campaign-parked", index: 0, reason: "question", detail: "parked: 436" },
    ],
  ],
] as const) {
  test(`dispatch campaign supersedes a ${kind} leftover as before — no refusal (#405)`, async () => {
    const { deps } = makeDeps({
      readEventLog: spy(log) as any,
      expandSelection: spy(Promise.resolve(["437"])) as any,
      runCampaignPlan: spy(Promise.resolve({ waves: [["437"]], waveArgs: '"437"', report: "the plan", alreadyMerged: [] })) as any,
    });
    await dispatch(campaignCmd({ positional: ["437"] }), deps);
    assert.equal((deps.archiveLeftoverRun as any).calls.length, 1);
    assert.equal((deps.campaign as any).calls.length, 1);
  });
}

test("dispatch campaign hands the planner a merge-commit lookup over findMergeCommit and the --include-merged flag (#405)", async () => {
  const { deps } = makeDeps({
    expandSelection: spy(Promise.resolve(["611", "640"])) as any,
    findMergeCommit: spy("abc1234") as any,
    runCampaignPlan: spy(Promise.resolve({ waves: [["640"]], waveArgs: '"640"', report: "the plan", alreadyMerged: [] })) as any,
  });
  await dispatch(campaignCmd({ positional: ["611", "640"], includeMerged: true }), deps);
  const [, , opts, runDeps] = (deps.runCampaignPlan as any).calls[0];
  assert.equal(opts.includeMerged, true);
  assert.equal(runDeps.mergeCommitOf("611"), "abc1234");
  assert.deepEqual((deps.findMergeCommit as any).calls, [[deps.cfg, "611"]]);
});

test("dispatch campaign with nothing left after the already-merged skip blames no unreachable ticket (#405)", async () => {
  const { deps, logged } = makeDeps({
    expandSelection: spy(Promise.resolve(["611"])) as any,
    runCampaignPlan: spy(
      Promise.resolve({ waves: [], waveArgs: "", report: "#611 looks already merged", alreadyMerged: [{ id: "611", sha: "abc" }] }),
    ) as any,
  });
  await dispatch(campaignCmd({ positional: ["611"] }), deps);
  await dispatch(campaignCmd({ positional: ["611"], dryRun: true }), deps);
  assert.ok(!logged.some((l) => /unreachable/.test(l)), logged.join("\n"));
  assert.ok(logged.includes("#611 looks already merged"));
  assert.equal((deps.campaign as any).calls.length, 0);
});

test("parseArgs maps `stop` to a graceful stop and `stop --now` to an immediate one (#403)", () => {
  assert.deepEqual(parseArgs(["stop"]), { kind: "stop", now: false });
  assert.deepEqual(parseArgs(["stop", "--now"]), { kind: "stop", now: true });
});

test("dispatch stop refuses when no campaign is running for the project (#403)", async () => {
  const { deps } = makeDeps({ liveCampaignPid: spy(undefined) as any });
  await assert.rejects(
    dispatch({ kind: "stop", now: false }, deps),
    (err: Error) => err instanceof Refusal && err.message === "no campaign running for demo",
  );
  assert.equal((deps.signalProcess as any).calls.length, 0);
});

test("dispatch stop sends SIGINT to the live campaign; --now sends SIGTERM (#403)", async () => {
  const graceful = makeDeps({ liveCampaignPid: spy(4242) as any });
  await dispatch({ kind: "stop", now: false }, graceful.deps);
  assert.deepEqual((graceful.deps.signalProcess as any).calls, [[4242, "SIGINT"]]);
  assert.match(graceful.logged.join("\n"), /after the wave in flight/);
  assert.match(graceful.logged.join("\n"), /vetinari stop --now/);

  const now = makeDeps({ liveCampaignPid: spy(4242) as any });
  await dispatch({ kind: "stop", now: true }, now.deps);
  assert.deepEqual((now.deps.signalProcess as any).calls, [[4242, "SIGTERM"]]);
  assert.match(now.logged.join("\n"), /stopping now/i);
});

// A campaign with a graceful stop already requested: `stop-requested` after the latest
// `campaign-start`, and no stop marker after it.
const stopPendingLog = () => [
  { event: "campaign-start", waves: [["436"], ["437"]] },
  { event: "wave-start", index: 0, tasks: ["436"] },
  { event: "stop-requested", index: 0 },
];

test("dispatch stop with a stop already pending signals nothing; --now still sends SIGTERM (#403)", async () => {
  const graceful = makeDeps({ liveCampaignPid: spy(4242) as any, readEventLog: spy(stopPendingLog()) as any });
  await dispatch({ kind: "stop", now: false }, graceful.deps);
  assert.equal((graceful.deps.signalProcess as any).calls.length, 0);
  assert.deepEqual(graceful.logged, ["a stop is already pending for demo — `vetinari stop --now` to stop immediately"]);

  const now = makeDeps({ liveCampaignPid: spy(4242) as any, readEventLog: spy(stopPendingLog()) as any });
  await dispatch({ kind: "stop", now: true }, now.deps);
  assert.deepEqual((now.deps.signalProcess as any).calls, [[4242, "SIGTERM"]]);
});

test("dispatch stop ignores a stop-requested that an earlier campaign's stop marker already settled (#403)", async () => {
  const log = [
    { event: "campaign-start", waves: [["436"], ["437"]] },
    { event: "stop-requested", index: 0 },
    { event: "campaign-parked", index: 1, reason: "stopped" },
    // a redrive of the same campaign is running again — no new stop pending
    { event: "wave-start", index: 1, tasks: ["437"] },
  ];
  const { deps } = makeDeps({ liveCampaignPid: spy(4242) as any, readEventLog: spy(log) as any });
  await dispatch({ kind: "stop", now: false }, deps);
  assert.deepEqual((deps.signalProcess as any).calls, [[4242, "SIGINT"]]);
});

test("dispatch parked over a campaign stopped between waves names `vetinari redrive`, not `vetinari run` (#403)", async () => {
  const stopped = [
    { event: "campaign-start", waves: [["436"], ["437"]] },
    { event: "wave-start", index: 0, tasks: ["436"] },
    { event: "green", taskId: "436" },
    { event: "merged", taskId: "436" },
    { event: "wave-done", index: 0, merged: ["436"] },
    { event: "stop-requested", index: 0 },
    { event: "campaign-parked", index: 1, reason: "stopped", detail: "stopped by an operator" },
  ];
  const { deps, logged } = makeDeps({ readEventLog: spy(stopped) as any });
  await dispatch({ kind: "parked" }, deps);
  const out = logged.join("\n");
  assert.match(out, /campaign parked \(stopped\)/);
  assert.match(out, /vetinari redrive/);
  assert.doesNotMatch(out, /vetinari run/);
});

// An image built Aug 21, a Dockerfile edited (mtime) Oct 3 and committed Oct 4 — the image is stale (#444).
const STALE_IMAGE = {
  imageCreated: new Date("2026-08-21T10:00:00Z"),
  dockerfileModified: new Date("2026-10-03T09:00:00Z"),
  dockerfileCommitted: new Date("2026-10-04T12:00:00Z"),
};

const startCommands: [string, ProjectCommand][] = [
  ["campaign", parseProjectArgs(["campaign", "101", "--override"])],
  ["redrive", parseProjectArgs(["redrive"])],
  ["run", parseProjectArgs(["run", "101"])],
  ["baseline", parseProjectArgs(["baseline"])],
];

for (const [name, cmd] of startCommands) {
  test(`dispatch ${name} warns when the image is older than its Dockerfile, naming both times and \`vetinari build\` (#444)`, async () => {
    const { deps, errored, exitCodes } = makeDeps({
      readImageFreshness: spy(STALE_IMAGE) as unknown as DispatchDeps["readImageFreshness"],
      expandSelection: spy(Promise.resolve(["101"])) as unknown as DispatchDeps["expandSelection"],
    });
    await dispatch(cmd, deps);
    const warnings = errored.filter((e) => /vetinari build/.test(e));
    assert.equal(warnings.length, 1, errored.join("\n"));
    // Both times are named — the image's Created, and the newer of the Dockerfile's mtime and commit.
    assert.match(warnings[0], /2026-08-21T10:00:00/);
    assert.match(warnings[0], /2026-10-04T12:00:00/);
    assert.ok(!exitCodes.some((c) => c !== 0), `exit codes: ${exitCodes}`);
  });

  test(`dispatch ${name} prints no stale-image warning when the image is newer than its Dockerfile (#444)`, async () => {
    const { deps, errored } = makeDeps({
      readImageFreshness: spy({
        ...STALE_IMAGE,
        imageCreated: new Date("2026-10-05T00:00:00Z"),
      }) as unknown as DispatchDeps["readImageFreshness"],
      expandSelection: spy(Promise.resolve(["101"])) as unknown as DispatchDeps["expandSelection"],
    });
    await dispatch(cmd, deps);
    assert.ok(!errored.some((e) => /vetinari build/.test(e)), errored.join("\n"));
  });
}

test("the stale-image warning compares against the newer of the Dockerfile's mtime and last commit (#444)", async () => {
  // Image built between the commit and a later uncommitted edit: the edit (mtime) is the newer change.
  const { deps, errored } = makeDeps({
    readImageFreshness: spy({
      imageCreated: new Date("2026-10-04T13:00:00Z"),
      dockerfileCommitted: new Date("2026-10-04T12:00:00Z"),
      dockerfileModified: new Date("2026-10-04T14:00:00Z"),
    }) as unknown as DispatchDeps["readImageFreshness"],
  });
  await dispatch(parseProjectArgs(["baseline"]), deps);
  assert.ok(
    errored.some((e) => /vetinari build/.test(e) && /2026-10-04T14:00:00/.test(e)),
    errored.join("\n"),
  );
});

test("a missing image or a failed inspect prints no stale-image warning (#444)", async () => {
  const { deps, errored } = makeDeps({
    readImageFreshness: spy({ ...STALE_IMAGE, imageCreated: undefined }) as unknown as DispatchDeps["readImageFreshness"],
  });
  await dispatch(parseProjectArgs(["baseline"]), deps);
  assert.ok(!errored.some((e) => /vetinari build/.test(e)));
});

test("a campaign child `run` never prints the stale-image warning — the campaign printed it once (#444)", async () => {
  const freshness = spy(STALE_IMAGE) as unknown as DispatchDeps["readImageFreshness"];
  const { deps, errored } = makeDeps({ isCampaignChild: true, readImageFreshness: freshness });
  await dispatch(parseProjectArgs(["run", "101"]), deps);
  assert.ok(!errored.some((e) => /vetinari build/.test(e)), errored.join("\n"));
});

const EXPOSED = "⚠ credentials readable by group or others: /p/.vetinari.local/.env (mode 644) — chmod 600 them";

for (const [name, cmd] of startCommands) {
  test(`dispatch ${name} warns once that .env/host.env is group- or world-readable, checking this project's base location, and keeps its exit code (#563)`, async () => {
    const exposure = spy(EXPOSED);
    const { deps, errored, exitCodes } = makeDeps({
      credentialsExposureWarning: exposure as unknown as DispatchDeps["credentialsExposureWarning"],
      expandSelection: spy(Promise.resolve(["101"])) as unknown as DispatchDeps["expandSelection"],
    });
    await dispatch(cmd, deps);
    assert.deepEqual(
      errored.filter((e) => e === EXPOSED),
      [EXPOSED],
    );
    assert.deepEqual(exposure.calls, [[[resolve(process.cwd(), ".vetinari.local")]]]);
    assert.ok(!exitCodes.some((c) => c !== 0), `exit codes: ${exitCodes}`);
  });
}

test("a campaign child `run` and `campaign --dry-run` never check credentials exposure (#563)", async () => {
  for (const [cmd, child] of [
    [parseProjectArgs(["run", "101"]), true],
    [parseProjectArgs(["campaign", "101", "--override", "--dry-run"]), false],
  ] as const) {
    const exposure = spy(EXPOSED);
    const { deps, errored } = makeDeps({
      isCampaignChild: child,
      credentialsExposureWarning: exposure as unknown as DispatchDeps["credentialsExposureWarning"],
      expandSelection: spy(Promise.resolve(["101"])) as unknown as DispatchDeps["expandSelection"],
    });
    await dispatch(cmd, deps);
    assert.equal(exposure.calls.length, 0);
    assert.ok(!errored.includes(EXPOSED));
  }
});

test("no credentials warning prints when no file is exposed (#563)", async () => {
  const { deps, errored } = makeDeps();
  await dispatch(parseProjectArgs(["baseline"]), deps);
  assert.deepEqual(errored, []);
});

// A mount's parent dirs must exist in the image, agent-owned — docker creates a missing one as
// root and the agent cannot write beside the mount (#512). Probed once at command start.
const UID = process.getuid!();
const goModMount = { hostPath: "/cache/go", sandboxPath: "~/go/pkg/mod" };
const withMounts = (deps: DispatchDeps, mounts: DispatchDeps["cfg"]["mounts"]): DispatchDeps => ({
  ...deps,
  cfg: { ...deps.cfg, image: "img", mounts },
});

for (const [name, cmd] of startCommands) {
  test(`dispatch ${name} refuses when a mount's parent is not agent-owned in the image, naming the \`RUN mkdir -p\` fix (#512)`, async () => {
    const { deps } = makeDeps({
      readMountParentOwners: spy(new Map([["/home/agent/go", UID]])) as unknown as DispatchDeps["readMountParentOwners"],
      expandSelection: spy(Promise.resolve(["101"])) as unknown as DispatchDeps["expandSelection"],
    });
    const d = withMounts(deps, [goModMount]);
    await assert.rejects(dispatch(cmd, d), (err: Error) => {
      assert.ok(err instanceof Refusal);
      assert.match(err.message, /~\/go\/pkg\/mod/);
      assert.match(err.message, /RUN mkdir -p \/home\/agent\/go\/pkg\b/);
      assert.match(err.message, /vetinari build/);
      return true;
    });
    assert.equal((d.runLoop as unknown as { calls: unknown[] }).calls.length, 0);
    assert.equal((d.campaign as unknown as { calls: unknown[] }).calls.length, 0);
    assert.equal((d.baseline as unknown as { calls: unknown[] }).calls.length, 0);
  });
}

for (const [name, cmd] of startCommands) {
  test(`dispatch ${name} with a non-Docker sandbox skips the stale-image and mount-parent checks — no docker inspect, no stat container`, async () => {
    const freshness = spy(STALE_IMAGE);
    const probe = spy(new Map([["/home/agent/go", UID]]));
    const sandbox = () => ({ name: "fake", env: {} });
    const { deps, errored } = makeDeps({
      cfg: { ...makeDeps().deps.cfg, sandbox, mounts: [goModMount] } as unknown as DispatchDeps["cfg"],
      readImageFreshness: freshness as unknown as DispatchDeps["readImageFreshness"],
      readMountParentOwners: probe as unknown as DispatchDeps["readMountParentOwners"],
      expandSelection: spy(Promise.resolve(["101"])) as unknown as DispatchDeps["expandSelection"],
    });
    await dispatch(cmd, deps);
    assert.deepEqual(freshness.calls, []);
    assert.deepEqual(probe.calls, []);
    assert.ok(!errored.some((e) => /vetinari build/.test(e)), errored.join("\n"));
  });
}

for (const [name, cmd] of startCommands) {
  test(`dispatch ${name} with hostSandbox() says once that it runs unsandboxed, citing ADR 0028; Docker says nothing (#492)`, async () => {
    const opts = { expandSelection: spy(Promise.resolve(["101"])) as unknown as DispatchDeps["expandSelection"] };
    const host = makeDeps({ ...opts, cfg: { ...makeDeps().deps.cfg, sandbox: hostSandbox() } as unknown as DispatchDeps["cfg"] });
    await dispatch(cmd, host.deps);
    const warnings = host.errored.filter((e) => /unsandboxed/.test(e));
    assert.equal(warnings.length, 1, host.errored.join("\n"));
    assert.match(warnings[0], /ADR 0028/);
    const dockerRun = makeDeps(opts);
    await dispatch(cmd, dockerRun.deps);
    assert.ok(!dockerRun.errored.some((e) => /unsandboxed/.test(e)), dockerRun.errored.join("\n"));
  });
}

for (const [name, cmd] of startCommands) {
  test(`dispatch ${name} with hostSandbox() refuses when the host has no GNU timeout, naming coreutils; Docker never checks (#492)`, async () => {
    const opts = { expandSelection: spy(Promise.resolve(["101"])) as unknown as DispatchDeps["expandSelection"] };
    const noTimeout = spy(false);
    const host = makeDeps({
      ...opts,
      hostHasTimeout: noTimeout as unknown as DispatchDeps["hostHasTimeout"],
      cfg: { ...makeDeps().deps.cfg, sandbox: hostSandbox() } as unknown as DispatchDeps["cfg"],
    });
    await assert.rejects(
      dispatch(cmd, host.deps),
      (err: Error) => err instanceof Refusal && /timeout/.test(err.message) && /coreutils/.test(err.message),
    );
    assert.equal((host.deps.runLoop as unknown as { calls: unknown[] }).calls.length, 0);
    assert.equal((host.deps.campaign as unknown as { calls: unknown[] }).calls.length, 0);
    assert.equal((host.deps.baseline as unknown as { calls: unknown[] }).calls.length, 0);
    const dockerProbe = spy(false);
    await dispatch(cmd, makeDeps({ ...opts, hostHasTimeout: dockerProbe as unknown as DispatchDeps["hostHasTimeout"] }).deps);
    assert.deepEqual(dockerProbe.calls, []);
  });
}

test("the unsandboxed line names the host sandbox's parallelism — one at a time by default, up to n with parallel (#742)", async () => {
  const line = async (sandbox: unknown) => {
    const { deps, errored } = makeDeps({ cfg: { ...makeDeps().deps.cfg, sandbox } as unknown as DispatchDeps["cfg"] });
    await dispatch(parseProjectArgs(["run", "101"]), deps);
    return errored.find((e) => /unsandboxed/.test(e)) ?? "";
  };
  assert.match(await line(hostSandbox()), /one issue at a time/);
  assert.match(await line(hostSandbox({ parallel: 2 })), /up to 2 issues at a time/);
});

test("a campaign child `run` on hostSandbox() never repeats the unsandboxed warning — the campaign printed it once (#492)", async () => {
  const { deps, errored } = makeDeps({
    isCampaignChild: true,
    cfg: { ...makeDeps().deps.cfg, sandbox: hostSandbox() } as unknown as DispatchDeps["cfg"],
  });
  await dispatch(parseProjectArgs(["run", "101"]), deps);
  assert.ok(!errored.some((e) => /unsandboxed/.test(e)), errored.join("\n"));
});

test("dispatch run proceeds silently when every mount parent is agent-owned in the image, probing each once (#512)", async () => {
  const probe = spy(
    new Map([
      ["/home/agent/go", UID],
      ["/home/agent/go/pkg", UID],
    ]),
  );
  const { deps, errored } = makeDeps({ readMountParentOwners: probe as unknown as DispatchDeps["readMountParentOwners"] });
  const d = withMounts(deps, [goModMount, { hostPath: "/cache/sum", sandboxPath: "/home/agent/go/pkg/sumdb" }]);
  await dispatch(parseProjectArgs(["run", "101"]), d);
  assert.deepEqual(probe.calls, [["img", ["/home/agent/go", "/home/agent/go/pkg"]]]);
  assert.equal((d.runLoop as unknown as { calls: unknown[] }).calls.length, 1);
  assert.deepEqual(errored, []);
});

test("dispatch run proceeds when the mount-parent probe could not run — a failed probe never refuses (#512)", async () => {
  const { deps, errored } = makeDeps({ readMountParentOwners: spy(undefined) as unknown as DispatchDeps["readMountParentOwners"] });
  const d = withMounts(deps, [goModMount]);
  await dispatch(parseProjectArgs(["run", "101"]), d);
  assert.equal((d.runLoop as unknown as { calls: unknown[] }).calls.length, 1);
  assert.deepEqual(errored, []);
});

test("dispatch run never probes the image when no mount sits under /home/agent (#512)", async () => {
  const probe = spy(new Map());
  const { deps } = makeDeps({ readMountParentOwners: probe as unknown as DispatchDeps["readMountParentOwners"] });
  await dispatch(parseProjectArgs(["run", "101"]), withMounts(deps, [{ hostPath: "/c", sandboxPath: "/opt/cache" }]));
  await dispatch(parseProjectArgs(["run", "101"]), withMounts(deps, undefined));
  assert.deepEqual(probe.calls, []);
});
