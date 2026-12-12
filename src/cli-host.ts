/**
 * The host commands — the modes that run BEFORE the strict config load, because they
 * act on cwd's files or the host itself rather than on a loaded project. `parseArgs`
 * (`src/cli-dispatch.ts`) parses them into the same `Command` union as the project
 * commands; `dispatchHost` routes one to its handler through injected `HostDeps`, the
 * shape `dispatch`/`DispatchDeps` already has, so a host command is testable without
 * spawning the CLI. A handler prints through `deps.log`/`deps.error`, sets its exit code
 * through `deps.setExitCode` and never calls `process.exit`; a refusal stays a thrown
 * `Refusal` that `handleCliError` (`src/refusal.ts`) turns into exit 4.
 */
import { mkdirSync, watch } from "node:fs";
import { createInterface } from "node:readline/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { Command } from "./cli-dispatch.ts";
import { applyCollect, describeFragmentNearMisses, formatMilestoneDate, FRAGMENT_DIR } from "./changelog.ts";
import { loadConfig, repoForProject, resolveConfigPath, type ResolvedConfig } from "./config.ts";
import { gh } from "./github.ts";
import { applyInit, computeInit, describeInit, LOCAL_DIR, offerGithubLabels, scanInit } from "./init.ts";
import { tgSend } from "./telegram.ts";
import { runTgConnect } from "./tg-connect.ts";
import { renderUsage } from "./help.ts";
import { hostLogTarget, readHostLog, readHostLogLines, renderHostEvent } from "./log.ts";
import { applyTidy, computeTidy, describeRegistryDedup, describeTidy, scanTidy, tidyIsEmpty, type TidyTarget } from "./merge.ts";
import { Refusal } from "./refusal.ts";
import { computeRegistryDedup, gatewayConfigDir, listProjects, removePointer } from "./registry.ts";
import { listDockerBridgeSubnets } from "./docker-peers.ts";
import { gateway } from "./gateway.ts";
import { defaultGatewayServiceIO, hostServiceManager, runGatewayService } from "./gateway-service.ts";
import {
  applyLayoutMigration,
  computeLayoutMigration,
  describeMigration,
  launchAgentPath,
  resolvedGatewayLaunchAgent,
  resolvedGatewayUnit,
  scanLayout,
  systemdUnitPath,
  writeGatewayUnit,
} from "./migrate.ts";
import { serveAllStatus } from "./status.ts";
import {
  applyPathInstall,
  describePathInstall,
  parsePathInstallArgs,
  planPathInstall,
  readExistingWrapper,
  resolvedWrapper,
} from "./path-install.ts";
import { runStatusLine } from "./statusline.ts";
import {
  computeInstall,
  computeUninstall,
  DEFAULT_RUN_COMMAND,
  describeInstall,
  describeUninstall,
  localStatusLineShadows,
  readInheritedStatusLine,
  readSettings,
  SETTINGS_REL,
  writeSettings,
} from "./statusline-install.ts";

/** The `Command` kinds `dispatchHost` owns; every other kind is a project command for `dispatch`. */
export type HostCommand =
  | Extract<
      Command,
      { kind: "changelog" | "registry" | "host" | "tidy" | "gateway" | "status" | "init" | "migrate" | "install" | "statusline" | "help" }
    >
  | { kind: "usage"; missing: true };

/** Does `cmd` run before the config load, through `dispatchHost`? */
export function isHostCommand(cmd: Command): cmd is HostCommand {
  switch (cmd.kind) {
    case "changelog":
    case "registry":
    case "host":
    case "tidy":
    case "gateway":
    case "status":
    case "init":
    case "migrate":
    case "install":
    case "statusline":
    case "help":
      return true;
    case "usage":
      return cmd.missing === true;
    default:
      return false;
  }
}

/**
 * Everything a host command reaches the outside world through: the console and exit
 * code, the values a handler fills its defaults from (cwd, today's date, the gateway
 * config directory), and each command's effects.
 */
export interface HostDeps {
  log: (m: string) => void;
  error: (m: string) => void;
  setExitCode: (code: number) => void;
  cwd: () => string;
  now: () => Date;
  /** The host registry's directory (`gatewayConfigDir()`), resolved once by `defaultHostDeps`. */
  gatewayConfigDir: string;
  applyCollect: typeof applyCollect;
  removePointer: typeof removePointer;
  readHostLog: typeof readHostLog;
  readHostLogLines: typeof readHostLogLines;
  /**
   * Call `onChange` whenever the host log may have changed, for `host log --tail`. The
   * real watcher never resolves (it follows until the operator interrupts it); a test's
   * resolves once it has delivered its changes.
   */
  watchHostLog: (onChange: () => void) => Promise<void>;
  listProjects: typeof listProjects;
  computeRegistryDedup: typeof computeRegistryDedup;
  resolveConfigPath: typeof resolveConfigPath;
  loadConfig: typeof loadConfig;
  scanTidy: typeof scanTidy;
  computeTidy: typeof computeTidy;
  applyTidy: typeof applyTidy;
  env: NodeJS.ProcessEnv;
  platform: NodeJS.Platform;
  /** The foreground gateway daemon; resolves when it stops (a SIGTERM is a clean stop). */
  gateway: () => Promise<void>;
  runGatewayService: typeof runGatewayService;
  defaultGatewayServiceIO: typeof defaultGatewayServiceIO;
  hostServiceManager: typeof hostServiceManager;
  launchAgentPath: typeof launchAgentPath;
  resolvedGatewayLaunchAgent: typeof resolvedGatewayLaunchAgent;
  systemdUnitPath: typeof systemdUnitPath;
  resolvedGatewayUnit: typeof resolvedGatewayUnit;
  writeGatewayUnit: typeof writeGatewayUnit;
  serveAllStatus: typeof serveAllStatus;
  listDockerBridgeSubnets: () => Promise<string[]>;
  /** Park a server that must stay up: never resolves for real; a test's resolves. */
  waitForever: () => Promise<void>;
  scanLayout: typeof scanLayout;
  applyLayoutMigration: typeof applyLayoutMigration;
  /** The operator's home directory — `install`'s default `--dir` sits under it. */
  homedir: () => string;
  /** The wrapper script `install` writes, resolved from how this CLI was launched. */
  resolvedWrapper: () => string;
  readExistingWrapper: typeof readExistingWrapper;
  applyPathInstall: typeof applyPathInstall;
  /** Whether stdin is a terminal — gates `init`'s label prompt and its Telegram offer. */
  isTTY: boolean;
  /** A one-shot terminal prompt (`ask`). */
  ask: (question: string) => Promise<string>;
  scanInit: typeof scanInit;
  applyInit: typeof applyInit;
  repoForProject: typeof repoForProject;
  offerGithubLabels: typeof offerGithubLabels;
  gh: typeof gh;
  runTgConnect: typeof runTgConnect;
  tgSend: typeof tgSend;
  /** The status bar renderer, with the pre-mode `--config` path already bound in. */
  runStatusLine: (opts: { baseCommand?: string }) => Promise<void>;
  readSettings: typeof readSettings;
  writeSettings: typeof writeSettings;
  readInheritedStatusLine: typeof readInheritedStatusLine;
  localStatusLineShadows: typeof localStatusLineShadows;
}

/**
 * A one-shot readline prompt — the injected `ask` seam the bot-connection collector
 * (`tg-connect`, and `init`'s offer) reads its token/chat/replace answers through, so
 * that logic stays testable without a terminal. Opens and closes readline per question,
 * matching `askUnderspecified`'s shape.
 */
export async function ask(question: string): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

/**
 * The real effects `src/cli.mts` runs a host command with. `cfgPath` is the pre-mode
 * `--config <path>` (`parseArgs` never sees it), bound into the status line renderer.
 */
export function defaultHostDeps(cfgPath?: string): HostDeps {
  return {
    log: (m) => console.log(m),
    error: (m) => console.error(m),
    setExitCode: (code) => {
      process.exitCode = code;
    },
    cwd: () => process.cwd(),
    now: () => new Date(),
    gatewayConfigDir: gatewayConfigDir(),
    applyCollect,
    removePointer,
    readHostLog,
    readHostLogLines,
    // Watch the logs *directory* (created if absent) so a not-yet-written host.jsonl still
    // arms the watcher — the same pattern the dashboard SSE uses — and follow forever: the
    // process stays up until the operator interrupts it.
    watchHostLog: (onChange) => {
      const logsDir = dirname(hostLogTarget());
      mkdirSync(logsDir, { recursive: true });
      watch(logsDir, onChange);
      return new Promise<never>(() => {});
    },
    listProjects,
    computeRegistryDedup,
    resolveConfigPath,
    loadConfig,
    scanTidy,
    computeTidy,
    applyTidy,
    env: process.env,
    platform: process.platform,
    gateway: () => gateway(),
    runGatewayService,
    defaultGatewayServiceIO,
    hostServiceManager,
    launchAgentPath,
    resolvedGatewayLaunchAgent,
    systemdUnitPath,
    resolvedGatewayUnit,
    writeGatewayUnit,
    serveAllStatus,
    listDockerBridgeSubnets: () => listDockerBridgeSubnets(),
    waitForever: () => new Promise<never>(() => {}),
    scanLayout,
    applyLayoutMigration,
    homedir,
    resolvedWrapper: () => resolvedWrapper(),
    readExistingWrapper,
    applyPathInstall,
    isTTY: Boolean(process.stdin.isTTY),
    ask,
    scanInit,
    applyInit,
    repoForProject,
    offerGithubLabels,
    gh,
    runTgConnect,
    tgSend,
    runStatusLine: (opts) => runStatusLine(cfgPath, opts),
    readSettings,
    writeSettings,
    readInheritedStatusLine,
    localStatusLineShadows,
  };
}

/** Route a host command to its handler through `deps`. */
export async function dispatchHost(cmd: HostCommand, deps: HostDeps): Promise<void> {
  switch (cmd.kind) {
    case "changelog":
      return changelogCollect(cmd, deps);
    case "registry":
      return registryRemove(cmd, deps);
    case "host":
      return hostLog(cmd, deps);
    case "tidy":
      return tidy(cmd, deps);
    case "gateway":
      return gatewayCommand(cmd, deps);
    case "status":
      return statusCommand(cmd, deps);
    case "init":
      return init(cmd, deps);
    case "migrate":
      return migrate(cmd, deps);
    case "install":
      return install(cmd, deps);
    case "statusline":
      return statusline(cmd, deps);
    case "help":
      // Help is not a refusal (ADR: CLI exit codes): usage on stdout, no exit code set.
      deps.log(renderUsage());
      return;
    case "usage":
      // A bare `vetinari` (no mode) is a usage refusal: usage on stderr, exit 4.
      deps.error(renderUsage());
      deps.setExitCode(4);
      return;
  }
}

/**
 * `changelog collect` folds this repo's `changelog.d/` fragments into CHANGELOG.md. It
 * acts on cwd's files and needs no project config; the orchestrator calls the same edge
 * (`applyCollect`) directly per wave — this is the human-facing entry point.
 */
function changelogCollect(cmd: Extract<Command, { kind: "changelog" }>, deps: HostDeps): void {
  if (!cmd.collect) {
    deps.error('changelog needs a subcommand: `vetinari changelog collect [--title "…"]`');
    deps.setExitCode(4);
    return;
  }
  const dir = deps.cwd();
  const { collected, skipped, nearMisses } = deps.applyCollect({
    fragmentsDir: join(dir, FRAGMENT_DIR),
    changelogPath: join(dir, "CHANGELOG.md"),
    today: formatMilestoneDate(deps.now()),
    title: cmd.title || "Collected changes",
  });
  deps.log(
    skipped === "no-changelog"
      ? `no CHANGELOG.md here — leaving ${FRAGMENT_DIR}/ fragments in place.`
      : collected.length
        ? `collected ${collected.length} fragment(s) into CHANGELOG.md: ${collected.join(", ")}`
        : `nothing to collect — ${FRAGMENT_DIR}/ has no fragments.`,
  );
  if (nearMisses.length) deps.log(describeFragmentNearMisses(nearMisses));
}

/**
 * `registry remove <name>` deletes one project's pointer from the host registry — the
 * explicit counterpart to the auto-register every run performs. It acts on the host
 * registry, not this project's slots (that is lease's `deregisterProject`), so no project
 * config in cwd is needed to prune a stale pointer.
 */
function registryRemove(cmd: Extract<Command, { kind: "registry" }>, deps: HostDeps): void {
  if (!cmd.remove || !cmd.name) {
    deps.error("registry needs a subcommand: `vetinari registry remove <name>`");
    deps.setExitCode(4);
    return;
  }
  const removed = deps.removePointer(deps.gatewayConfigDir, cmd.name);
  deps.log(
    removed
      ? `removed registry pointer for "${cmd.name}" — the dashboard will stop listing it.`
      : `no registry pointer named "${cmd.name}" — nothing to remove.`,
  );
}

/**
 * `host log` is the reader surface for the persistent host log (`host.jsonl`), where
 * `hostLogger` writes the host/gateway diagnostics. It reads the file directly off disk
 * and needs no running daemon — the point is to reach for it when a host daemon is the
 * thing that's broken.
 */
async function hostLog(cmd: Extract<Command, { kind: "host" }>, deps: HostDeps): Promise<void> {
  if (!cmd.log) {
    deps.error("host needs a subcommand: `vetinari host log [-n <count>] [--tail] [--json]`");
    deps.setExitCode(4);
    return;
  }
  // A trailing `-n` (raw value "") is a missing count, refused like a bad one.
  const limit = cmd.limit === undefined ? 50 : cmd.limit === "" ? NaN : Number(cmd.limit);
  if (!Number.isInteger(limit) || limit < 0) throw new Refusal("host log -n needs a non-negative integer count");

  // Render raw JSONL lines: `--json` passes them through untouched (byte-faithful for
  // jq/grep); otherwise each parses to a row and renders as one human line, a junk line
  // skipped the way `readEventLog` skips it.
  const emitLines = (lines: string[]): void => {
    for (const line of lines) {
      if (cmd.json) {
        deps.log(line);
        continue;
      }
      let row: unknown;
      try {
        row = JSON.parse(line);
      } catch {
        continue;
      }
      if (!row || typeof (row as { event?: unknown }).event !== "string") continue;
      deps.log(renderHostEvent(row as { ts: string; event: string }));
    }
  };

  if (!cmd.follow) {
    // A one-shot dump: newest-first for the human render (the most recent event leads,
    // matching the dashboard feeds); `--json` stays in on-disk (chronological) order,
    // untouched. A missing/empty host log reads clean.
    if (cmd.json) {
      emitLines(deps.readHostLogLines(limit));
    } else {
      const rows = deps.readHostLog(limit);
      if (!rows.length) deps.log("no host log yet");
      else for (const row of rows) deps.log(renderHostEvent(row));
    }
    return;
  }

  // `--tail` follows live like `tail -f`: print the recent window in chronological order,
  // then append each newly-written event as it lands. Tracking the count of raw lines
  // already emitted keeps append detection independent of parse skips; a shorter file (a
  // rotation across a restart) rebaselines rather than re-emitting.
  const backlog = deps.readHostLogLines();
  let seen = backlog.length;
  emitLines(limit === 0 ? [] : backlog.slice(-limit));
  await deps.watchHostLog(() => {
    const lines = deps.readHostLogLines();
    if (lines.length < seen) seen = 0; // rotated/truncated — rebaseline
    if (lines.length <= seen) return;
    const fresh = lines.slice(seen);
    seen = lines.length;
    emitLines(fresh);
  });
}

/**
 * `tidy` reconciles drift a human-in-the-loop resolution leaks (ADR 0013). It reads each
 * project's git + parked records + event log and, by default, only PRINTS the plan.
 * `--all` sweeps the whole host registry, so it needs no project config in cwd.
 */
async function tidy(cmd: Extract<Command, { kind: "tidy" }>, deps: HostDeps): Promise<void> {
  // A TidyTarget carries the absolute paths git + the fragment/parked scans read,
  // resolved against the project's own root (cwd for one project, the registered
  // root under --all) so a config's relative stateDir lands in the right place.
  const targetFor = (c: ResolvedConfig, root: string): TidyTarget => ({
    project: c.project,
    root,
    baseBranch: c.baseBranch,
    branchPrefix: c.branchPrefix,
    parkedDir: resolve(root, c.parkedDir),
    stateDir: resolve(root, c.stateDir),
    logFile: resolve(root, c.logFile),
    fragmentsDir: resolve(root, FRAGMENT_DIR),
    changelogPath: resolve(root, "CHANGELOG.md"),
  });

  const targets: TidyTarget[] = [];
  if (cmd.all) {
    const pointers = deps.listProjects(deps.gatewayConfigDir);
    // Registry dedup is a whole-host-registry concern: drop provably-dead duplicate-
    // `projectRoot` pointers, then don't also per-project-tidy a pointer we're
    // deregistering as a duplicate (its canonical twin covers that same repo).
    const registryDrops = deps.computeRegistryDedup(pointers);
    if (registryDrops.length) {
      deps.log(describeRegistryDedup(registryDrops));
      if (cmd.apply) for (const d of registryDrops) deps.removePointer(deps.gatewayConfigDir, d.drop);
    }
    const dropped = new Set(registryDrops.map((d) => d.drop));
    for (const p of pointers) {
      if (dropped.has(p.project)) continue;
      const resolved = deps.resolveConfigPath(p.projectRoot);
      if (!resolved) {
        deps.error(`tidy --all: skipping ${p.project} — no vetinari config under ${p.projectRoot}`);
        continue;
      }
      targets.push(targetFor(await deps.loadConfig(resolved.path), p.projectRoot));
    }
    if (!targets.length && !registryDrops.length) {
      deps.log("tidy --all: no registered projects to reconcile.");
      return;
    }
  } else {
    const cwd = deps.cwd();
    const resolved = deps.resolveConfigPath(cwd);
    if (!resolved)
      throw new Refusal(
        "tidy needs a vetinari project — run it from a project root, or use `tidy --all` to sweep every registered project.",
      );
    targets.push(targetFor(await deps.loadConfig(resolved.path), cwd));
  }

  for (const target of targets) {
    const plan = deps.computeTidy(deps.scanTidy(target));
    deps.log(describeTidy(target.project, plan));
    if (cmd.apply && !tidyIsEmpty(plan)) {
      const nearMisses = deps.applyTidy(target, plan);
      deps.log(plan.fold.length ? "  → applied — review the CHANGELOG.md fold and commit it." : "  → applied.");
      if (nearMisses.length) deps.log(`  ${describeFragmentNearMisses(nearMisses)}`);
    }
  }
  if (!cmd.apply) deps.log("\n(dry run — nothing changed; pass --apply to act)");
}

/**
 * The gateway is a HOST-level daemon fronting every registered project, not a
 * per-project mode — it reads each project's config and secrets live from the registry,
 * so it runs before the strict cwd config load (which its own directory need not satisfy).
 */
async function gatewayCommand(cmd: Extract<Command, { kind: "gateway" }>, deps: HostDeps): Promise<void> {
  // `gateway install` writes THIS host's resolved service — on macOS a launchd
  // LaunchAgent plist, carrying this shell's PATH and gateway settings (launchd starts
  // agents with a bare system PATH); elsewhere the systemd unit below.
  if (cmd.sub === "install" && deps.platform === "darwin") {
    const path = deps.launchAgentPath();
    const content = deps.resolvedGatewayLaunchAgent();
    deps.log(`vetinari gateway install → ${path}\n\n${content}`);
    if (cmd.dryRun) {
      deps.log("(dry run — nothing was written)");
    } else {
      deps.writeGatewayUnit(path, content);
      deps.log(
        `Wrote ${path}. It starts at every login; start it now with:\n` +
          `  vetinari gateway start\n` +
          `If it was already running, load the new file with \`vetinari gateway stop && vetinari gateway start\` —\n` +
          `\`restart\` reruns the plist launchd already loaded. Re-run \`vetinari gateway install\` after a node or tsx\n` +
          `upgrade, or to pick up a changed PATH or VETINARI_STATUS_ALLOWED_HOSTS — the agent pins the values this shell had.`,
      );
    }
    return;
  }
  // `gateway install` writes THIS host's resolved unit — a fully absolute node +
  // tsx-loader + cli invocation — to systemdUnitPath(). The unit can't be a static
  // committed file: the per-host absolute launch chain (and the crash-loop it fixes,
  // #133) is what a static `bash -lc 'exec vetinari …'` unit could never carry.
  if (cmd.sub === "install") {
    const path = deps.systemdUnitPath();
    const content = deps.resolvedGatewayUnit();
    deps.log(`vetinari gateway install → ${path}\n\n${content}`);
    if (cmd.dryRun) {
      deps.log("(dry run — nothing was written)");
    } else {
      deps.writeGatewayUnit(path, content);
      deps.log(
        `Wrote ${path}. Reload and start it:\n` +
          `  systemctl --user daemon-reload\n` +
          `  systemctl --user enable --now vetinari-gateway   # start now + at every login\n` +
          `  loginctl enable-linger "$USER"                       # and at boot\n` +
          `Re-run \`vetinari gateway install\` after a node or tsx upgrade — the unit pins their absolute paths.`,
      );
    }
    return;
  }
  // Service lifecycle: `status|start|stop|restart` wrap `systemctl --user <verb>
  // vetinari-gateway` (the user unit `gateway install` writes), or launchctl against the
  // LaunchAgent on macOS, propagating its exit code so scripts can rely on it. Any other first token — including none — runs the
  // daemon in the FOREGROUND, which is what the systemd unit's ExecStart invokes.
  if (cmd.sub !== "daemon") {
    const manager = deps.hostServiceManager(deps.platform);
    deps.setExitCode(await deps.runGatewayService(cmd.sub, deps.defaultGatewayServiceIO(manager), manager));
    return;
  }
  await deps.gateway();
}

/**
 * `status` is one dashboard over the host registry, not a per-project mode (ADR 0006):
 * auto-register always populates the registry, so `serveAllStatus` fronts every
 * registered project — a single, no-gateway project is just a one-entry dropdown. Like
 * the gateway, it reads the host registry live and runs before the strict cwd config
 * load (no project config in cwd is fine).
 */
async function statusCommand(cmd: Extract<Command, { kind: "status" }>, deps: HostDeps): Promise<void> {
  // A trailing `--port` (raw value "") is a missing port, refused like a bad one; an
  // environment-supplied empty port keeps its old reading (port 0).
  const port = cmd.port === undefined ? Number(deps.env.VETINARI_STATUS_PORT ?? 8765) : cmd.port === "" ? NaN : Number(cmd.port);
  const host = cmd.host ?? deps.env.VETINARI_STATUS_HOST ?? "127.0.0.1";
  if (!Number.isInteger(port) || port < 0) throw new Refusal("status --port needs a non-negative integer");
  if (!host) throw new Refusal("status --host needs a host, e.g. 127.0.0.1 or 0.0.0.0");
  await deps.serveAllStatus(deps.gatewayConfigDir, { port, host, dockerPeerSubnets: () => deps.listDockerBridgeSubnets() });
  // serveAllStatus resolves once it is listening; the server must then stay up, so park
  // here instead of returning (the CLI exits once this resolves, killing the server).
  await deps.waitForever();
}

/**
 * `init` scaffolds a project's layout onto cwd. It runs before the config load, since a
 * greenfield project has no config yet (init is what lays the config down).
 */
async function init(cmd: Extract<Command, { kind: "init" }>, deps: HostDeps): Promise<void> {
  const dir = deps.cwd();
  const plan = computeInit(deps.scanInit(dir));
  deps.log(describeInit(plan));
  // The githubTracker() config relies on GitHub labels a fresh repo lacks: on a terminal,
  // offer to create the missing ones; off one (or with --dry-run) just print the commands,
  // making no gh call. Run after the scaffold is laid down; --dry-run lays nothing down.
  const labelStep = () =>
    deps.offerGithubLabels(plan, deps.repoForProject(dir), {
      isTTY: deps.isTTY,
      dryRun: cmd.dryRun,
      ask: deps.ask,
      run: deps.gh,
      log: deps.log,
    });
  if (cmd.dryRun) {
    await labelStep();
    deps.log("\n(dry run — nothing was written)");
    return;
  }
  const result = deps.applyInit(dir, plan);
  const did: string[] = [];
  if (result.created.length) did.push(`created ${result.created.length} file(s)`);
  if (result.dirsCreated.length) did.push(`created ${result.dirsCreated.length} dir(s)`);
  if (result.gitignoreUpdated) did.push("updated .gitignore");
  if (did.length) deps.log(`\nDone: ${did.join(", ")}.`);
  await labelStep();

  // On a terminal, offer to wire this project's Telegram bot connection right after the
  // scaffold (only when the committed scaffold was actually laid down — a re-run on an
  // existing config that filled in stray pieces, even a new tsconfig, skips it). Declining
  // is not an error: the printed next step above still points at `tg-connect`. A
  // non-interactive init never reaches this — it prompts and sends nothing, by design
  // (ADR 0002; init requires no network today).
  if (deps.isTTY && !plan.refused) {
    const answer = (await deps.ask("\nWire this project's Telegram bot connection now? [y/N] ")).trim().toLowerCase();
    if (answer === "y" || answer === "yes") {
      await deps.runTgConnect(
        resolve(dir, LOCAL_DIR),
        { noVerify: false, force: false },
        { isTTY: true, ask: deps.ask, send: deps.tgSend, log: deps.log },
      );
    }
  }
}

/**
 * `migrate` moves cwd's files from a deprecated layout onto `vetinari/` +
 * `.vetinari.local/`. It runs before the config load because a not-yet-migrated
 * project's config lives in a deprecated location (or is what it is about to move).
 */
function migrate(cmd: Extract<Command, { kind: "migrate" }>, deps: HostDeps): void {
  const dir = deps.cwd();
  const plan = computeLayoutMigration(deps.scanLayout(dir));
  deps.log(describeMigration(plan));
  // Conflicts refuse the migration: its plan is printed above (conflicts included), then
  // exit 4 (refused). The plan stays on stdout — the operator asked for it.
  if (plan.conflicts.length) {
    deps.setExitCode(4);
    return;
  }
  if (cmd.dryRun) {
    deps.log("\n(dry run — nothing was changed)");
    return;
  }
  const result = deps.applyLayoutMigration(dir, plan);
  const did: string[] = [];
  if (result.moved.length) did.push(`moved ${result.moved.length} path(s)`);
  if (result.gitignoreUpdated) did.push("updated .gitignore");
  if (did.length) deps.log(`\nMigrated: ${did.join(", ")}.`);
}

/**
 * `install` puts this CLI on PATH for every project on the host: a `vetinari` wrapper
 * script in --dir (default ~/.local/bin) execing PATH's node with this checkout's tsx
 * loader + cli — gateway install's launch resolution, minus the pinned node. Host-level,
 * so it works in any directory.
 */
function install(cmd: Extract<Command, { kind: "install" }>, deps: HostDeps): void {
  const args = parsePathInstallArgs(cmd.args, deps.homedir());
  if ("refusal" in args) throw new Refusal(args.refusal);
  const { dir, force, dryRun } = args;
  const plan = planPathInstall({
    dir,
    content: deps.resolvedWrapper(),
    existing: deps.readExistingWrapper(dir),
    force,
    env: { PATH: deps.env.PATH, SHELL: deps.env.SHELL },
  });
  // A foreign file refuses even on a dry run, as migrate's conflicts do.
  if (plan.refusal) throw new Refusal(plan.refusal);
  if (!dryRun) deps.applyPathInstall(plan);
  deps.log(describePathInstall(plan, { dryRun }));
}

/**
 * `statusline` is what the Claude Code status bar runs on every refresh, in any
 * directory, and it blanks the line on a non-zero exit — so it stays lenient (no config
 * is fine; it loads none) and always exits 0 once it has rendered.
 */
async function statusline(cmd: Extract<Command, { kind: "statusline" }>, deps: HostDeps): Promise<void> {
  // `statusline install|uninstall` edits the project's committed .claude/settings.json,
  // wrapping (never replacing) any status line already configured there. Pure planner
  // + edge IO, like init/migrate; a project need not be a Vetinari project yet to wire
  // the bar.
  if (cmd.sub !== "render") {
    const dir = deps.cwd();
    const settings = deps.readSettings(dir);
    // The line the project inherits from ~/.claude/settings.json — wrapped as line 1
    // when the project has none of its own, so installing does not shadow (and blank
    // the colours of) the user's configured status line.
    const inheritedBase = deps.readInheritedStatusLine();
    // A statusLine in the higher-precedence .claude/settings.local.json owns the
    // rendered block, so writing here would be inert — the planner turns that into
    // a warning-and-skip rather than a shadowed write (see docs/operations.md).
    const shadowedByLocal = deps.localStatusLineShadows(dir);
    if (cmd.sub === "install") {
      const plan = computeInstall(settings, { runCommand: cmd.runCommand || DEFAULT_RUN_COMMAND, inheritedBase, shadowedByLocal });
      deps.log(describeInstall(plan, SETTINGS_REL));
      if (cmd.dryRun) deps.log("\n(dry run — nothing was written)");
      else if (!plan.alreadyInstalled && !plan.shadowedByLocal) deps.writeSettings(dir, plan.settings);
    } else {
      const plan = computeUninstall(settings, { inheritedBase, shadowedByLocal });
      deps.log(describeUninstall(plan, SETTINGS_REL));
      if (cmd.dryRun) deps.log("\n(dry run — nothing was written)");
      else if (plan.wasInstalled) deps.writeSettings(dir, plan.settings);
    }
    deps.setExitCode(0);
    return;
  }

  // The status bar renderer.
  // An optional `--base-b64` carries the wrapped base command (a status line that was
  // already configured when we installed), which install encodes into the command
  // string; we run it for line 1.
  const baseCommand = cmd.baseB64 ? Buffer.from(cmd.baseB64, "base64").toString("utf8") : undefined;
  await deps.runStatusLine({ baseCommand });
  deps.setExitCode(0);
}
