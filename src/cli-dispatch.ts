/**
 * The pure parse + injected-dispatch seam in front of `cli.mts`'s config-dependent
 * command family (build/baseline/run/campaign/redrive/prune/graft/answer/
 * parked/stop/clear/tg-test). `cli.mts` was a 965-line `switch (mode)` welded to
 * `console`, `process.exit` and real spawns, so command routing could only be
 * reached by launching the process. Splitting it in two — `parseArgs` (argv →
 * a discriminated `Command`, no IO) and `dispatch` (a `Command` → its handler
 * through injected `DispatchDeps`) — makes both testable in-process, the same
 * shape `gateway-service.ts` already uses (`gatewayServiceArgv` + a `runGatewayService`
 * over an injected `IO`).
 *
 * `parseArgs` also parses the host commands that must run BEFORE the strict config
 * load (changelog, registry, host, tidy, gateway, status, init, migrate, install,
 * statusline, help and a bare `vetinari`); `dispatchHost` (`cli-host.ts`) runs those,
 * and `dispatch` owns only the post-config `switch`.
 */
import { resolve } from "node:path";
import type { ResolvedConfig } from "./config.ts";
import { ANSWER_SOURCE_ENV_VAR, parseAgentFlags, parseAnswerSource } from "./config.ts";
import { renderUsage } from "./help.ts";
import type { HostCommand } from "./cli-host.ts";
import { isGatewayServiceVerb, type GatewayServiceVerb } from "./gateway-service.ts";
import type { HostCeiling, liveCampaignPid, projectHasLiveCampaign } from "./lease.ts";
import { DOCKERFILE, staleImageWarning } from "./modes.ts";
import type { build, baseline, campaign, tgTest, requireTelegram, readImageFreshness } from "./modes.ts";
import type { runTgConnect } from "./tg-connect.ts";
import type { tgSend } from "./telegram.ts";
import { childRunEntry, type runLoop } from "./loop.ts";
import { enableJsonOutput, type ChildStart } from "./child-run.ts";
import { isPathEscapingTaskId, type answerParked, type enqueueOutbound, type hasParked, type listParked } from "./state.ts";
import type { archiveRun } from "./archive.ts";
import type { CampaignPlanReport, Exclusion, UnderspecifiedPrompt } from "./plan.ts";
import type { expandSelection, runCampaignPlan, runFilesetCheck } from "./plan.ts";
import { describeFilesetCheck } from "./plan.ts";
import type { findMergeCommit } from "./merge.ts";
import { resumeIndex, stillRunningInWave, type runPrune } from "./prune.ts";
import { hash, isIssueToken, normalize } from "./issue-id.ts";
import type { runGraft } from "./graft.ts";
import { GraftRejectedError, describeGraftRejections } from "./graft.ts";
import { describeReplan, type runReplan } from "./replan.ts";
import type { OrchestratorEvent, readEventLog } from "./event-log.ts";
import { campaignStarted, issueLifecycle, reduceCampaign, waveState, type ReducedCampaign } from "./campaign-fold.ts";
import { livenessFromProbe, readCampaign, type CampaignLiveness, type CampaignRead } from "./campaign-read.ts";
import { extractParkedDetails } from "./dashboard-event-text.ts";
import { stopPending } from "./dashboard-status.ts";
import { formatBaseGateEstimate, makeReporter } from "./report.ts";
import { pastBaseGates } from "./slow-gates.ts";
import { Refusal } from "./refusal.ts";
import { PARK_REASON_FACTS, campaignHold, campaignHoldLines, recoverySentence, type CampaignHoldInput } from "./park-reasons.ts";
import { hostParallel, mountParentPaths, mountParentProblems, type readMountParentOwners } from "./sandbox.ts";
import type { credentialsExposureWarning } from "./registry.ts";
import { launch, reactToLiveCampaign } from "./launch.ts";

const USAGE = renderUsage();

/**
 * The line `prune`/`graft` lead with so a human recognizes what they are acting on:
 * `vetinari · jjforge/vetinari#42 — "…"`. A repo that could not be derived degrades to
 * project and id (`vetinari #42`); a title that could not be fetched drops the `— "…"`
 * tail. The title is what a human recognizes as belonging to the wrong repo.
 */
export const identityLine = (project: string, repo: string | undefined, id: string, title?: string): string => {
  const base = repo ? `${project} · ${repo}#${id}` : `${project} #${id}`;
  return title ? `${base} — "${title}"` : base;
};

/**
 * Turn on `--json` for the raw-event stream (`enableJsonOutput`): the run logger keys its stdout
 * echo on it (`log.ts`) — and child wave `run`s inherit it — so `campaign`/`run`/`redrive`
 * stream JSONL to stdout for tooling. Left unset, no JSON reaches stdout: the terminal view is the
 * `report.ts` human lines alone (design §11, #299).
 */
const enableJson = (on: boolean): void => {
  if (on) enableJsonOutput();
};

/** A partial `--agent`/`--model`/`--effort` override, as `parseAgentFlags` yields it. */
export type AgentOverride = { provider?: string; model?: string; effort?: string };

/**
 * The campaign as {@link campaignHold} reads it, built from the campaign read the CLI already holds:
 * the display waves (`layout`, a wave a prune emptied flagged `pruned`) with each wave's own hold
 * (`red-base`, `stopped`, `cleared`, `crash`) and member lifecycles, read the way `buildStatus` reads
 * them for `/status` — so both name the same wave.
 */
const campaignHoldInputOf = (
  read: ReducedCampaign & Pick<CampaignRead, "lifecycle"> & Partial<Pick<CampaignRead, "stopDetail" | "failedDetails">>,
  liveness: CampaignLiveness,
): CampaignHoldInput => ({
  waves: read.layout.map((wave) => {
    const issues = wave.map((id) => {
      const { state, reason, cause } = read.lifecycle(id);
      return { id, status: state, reason, cause, failedDetail: read.failedDetails?.get(id) };
    });
    const holds = (set: Set<string>) => wave.some((id) => set.has(id));
    const [redBase, stopped, cleared, crashed] = [read.redBase, read.stopped, read.cleared, read.crashed].map(holds);
    const membership = (id: string) => (read.pruned.has(id) ? "pruned" : "member");
    return {
      status: waveState(
        issues.map(({ id, status }) => ({ status, membership: membership(id) })),
        { redBase, stopped, cleared, crashed },
      ),
      reason: redBase ? "red-base" : stopped ? "stopped" : cleared ? "cleared" : crashed ? "crash" : undefined,
      pruned: wave.length > 0 && wave.every((id) => read.pruned.has(id)),
      issues,
    };
  }),
  liveness,
  stopDetail: read.stopDetail,
});

/**
 * One command form, discriminated on `kind`. `parseArgs` maps each subcommand of the
 * post-config family, and each host command `dispatchHost` runs, to exactly one of
 * these; anything else (an unknown or garbage mode) becomes `usage`.
 */
export type Command =
  | { kind: "build"; baseline: boolean }
  | { kind: "baseline" }
  | { kind: "run"; agent: AgentOverride; args: string[]; json: boolean }
  | {
      kind: "campaign";
      agent: AgentOverride;
      positional: string[];
      name?: string;
      autoPrune: boolean;
      resume: boolean;
      dryRun: boolean;
      override: boolean;
      /** `--supersede`: archive a leftover red-base park and start fresh instead of refusing. */
      supersede: boolean;
      /** `--include-merged`: plan selected issues whose merge commit is already on the base. */
      includeMerged: boolean;
      onUnderspecified?: string;
      json: boolean;
    }
  | { kind: "redrive"; agent: AgentOverride; autoPrune: boolean; override: boolean; json: boolean }
  | { kind: "prune"; project?: string; target?: string; dryRun: boolean; purge: boolean; json: boolean }
  | { kind: "graft"; project?: string; ids: string[]; dryRun: boolean; json: boolean }
  | { kind: "replan"; dryRun: boolean }
  | { kind: "answer"; taskId?: string; text: string[] }
  | { kind: "parked" }
  | { kind: "stop"; now: boolean }
  | { kind: "clear" }
  | { kind: "tgTest" }
  | { kind: "tgConnect"; token?: string; chat?: string; noVerify: boolean; force: boolean }
  | { kind: "changelog"; collect: boolean; title?: string }
  | { kind: "registry"; remove: boolean; name?: string }
  | { kind: "host"; log: boolean; limit?: string; follow: boolean; json: boolean }
  | { kind: "tidy"; apply: boolean; all: boolean }
  // `args` keeps gateway's raw argv tail; any first token
  // that is not `install` or a service verb (or none) is the foreground daemon run.
  | { kind: "gateway"; sub: "install" | GatewayServiceVerb | "daemon"; dryRun: boolean; args: string[] }
  | { kind: "status"; port?: string; host?: string }
  | { kind: "init"; dryRun: boolean }
  | { kind: "migrate"; dryRun: boolean }
  // `args` keeps install's raw argv tail: the handler parses it (`parsePathInstallArgs`
  // needs the injected home directory) and refuses a bad `--dir`.
  | { kind: "install"; args: string[] }
  // `statusline`'s subcommand is its first token only (`statusline foo install` renders);
  // `baseB64`/`runCommand` stay raw, the handler decoding one and defaulting the other.
  | { kind: "statusline"; sub: "render"; baseB64?: string }
  | { kind: "statusline"; sub: "install" | "uninstall"; runCommand?: string; dryRun: boolean }
  | { kind: "help" }
  // `missing` marks a bare `vetinari` (no mode), which `dispatchHost` refuses before the
  // config load; an unknown mode carries no marker and reaches `dispatch` after it.
  | { kind: "usage"; missing?: true };

/** The commands `dispatch` routes after the config load: every `Command` that is not a host command. */
export type ProjectCommand = Exclude<Command, HostCommand>;

/**
 * A flag's raw value for a host command (the host-command seam rule): the token after
 * a present flag, or `""` when the flag is the last token; `undefined` only when it is
 * absent. The handler fills the default and refuses a bad value, so `parseArgs` stays
 * pure and never throws.
 */
const rawHostFlag = (args: string[], flag: string): string | undefined => {
  const i = args.indexOf(flag);
  return i < 0 ? undefined : (args[i + 1] ?? "");
};

/**
 * Parse the argv (`[mode, ...rest]`, already stripped of the global `--config`
 * option) into a `Command`. Pure: no IO, no `process`, no throw — an unknown mode maps
 * to `usage` and an empty one to `usage` marked `missing`, and a required-positional
 * check that the old switch threw on is deferred to the handler so its exact message is
 * preserved.
 */
export function parseArgs(argv: string[]): Command {
  const [mode, ...rest] = argv;
  if (!mode) return { kind: "usage", missing: true };
  switch (mode) {
    case "--help":
    case "-h":
    case "help":
      // Help is not a refusal (the handler): it prints usage on stdout and exits 0.
      return { kind: "help" };
    case "changelog":
      return { kind: "changelog", collect: rest[0] === "collect", title: rawHostFlag(rest, "--title") };
    case "registry":
      return { kind: "registry", remove: rest[0] === "remove", name: rest[1] };
    case "host": {
      const opts = rest.slice(1);
      return {
        kind: "host",
        log: rest[0] === "log",
        limit: rawHostFlag(opts, "-n"),
        follow: opts.includes("--tail") || opts.includes("-f"),
        json: opts.includes("--json"),
      };
    }
    case "tidy":
      return { kind: "tidy", apply: rest.includes("--apply"), all: rest.includes("--all") };
    case "gateway":
      return {
        kind: "gateway",
        sub: rest[0] === "install" || isGatewayServiceVerb(rest[0] ?? "") ? (rest[0] as "install" | GatewayServiceVerb) : "daemon",
        dryRun: rest.includes("--dry-run"),
        args: rest,
      };
    case "status":
      return { kind: "status", port: rawHostFlag(rest, "--port"), host: rawHostFlag(rest, "--host") };
    case "init":
      return { kind: "init", dryRun: rest.includes("--dry-run") };
    case "migrate":
      return { kind: "migrate", dryRun: rest.includes("--dry-run") };
    case "install":
      return { kind: "install", args: rest };
    case "statusline":
      return rest[0] === "install" || rest[0] === "uninstall"
        ? { kind: "statusline", sub: rest[0], runCommand: rawHostFlag(rest, "--run-command"), dryRun: rest.includes("--dry-run") }
        : { kind: "statusline", sub: "render", baseB64: rawHostFlag(rest, "--base-b64") };
    case "build":
      return { kind: "build", baseline: !rest.includes("--no-baseline") };
    case "baseline":
      return { kind: "baseline" };
    case "parked":
      return { kind: "parked" };
    case "clear":
      return { kind: "clear" };
    case "stop":
      return { kind: "stop", now: rest.includes("--now") };
    case "tg-test":
      return { kind: "tgTest" };
    case "tg-connect": {
      // Collect a project's bot connection into its host.env. `--token`/`--chat` supply the
      // two values a scripted run needs (both `--flag value` and `--flag=` forms); `--no-verify`
      // skips the verification send and `--force` replaces an already-configured connection.
      let token: string | undefined;
      let chat: string | undefined;
      for (let i = 0; i < rest.length; i++) {
        const a = rest[i];
        if (a === "--token") token = rest[++i];
        else if (a.startsWith("--token=")) token = a.slice("--token=".length);
        else if (a === "--chat") chat = rest[++i];
        else if (a.startsWith("--chat=")) chat = a.slice("--chat=".length);
      }
      return {
        kind: "tgConnect",
        token,
        chat,
        noVerify: rest.includes("--no-verify"),
        force: rest.includes("--force"),
      };
    }
    case "run": {
      // Strip the agent selection first, exactly as the old `applyAgentSelection`
      // did, so the task id is the surviving positional (ADR 0016). `--json` streams
      // the raw event log to stdout for tooling; strip it too so the task id survives.
      const { override, rest: args } = parseAgentFlags(rest);
      return {
        kind: "run",
        agent: override,
        args: args.filter((a) => a !== "--json"),
        json: args.includes("--json"),
      };
    }
    case "graft": {
      const tokens = rest
        .filter((a) => a !== "--dry-run" && a !== "--json")
        .flatMap((a) => a.split(/[\s,]+/))
        .filter(Boolean);
      // `graft <project> <ids…>`: a leading non-issue token FOLLOWED BY an issue token
      // is the project qualifier — the spelling the gateway accepts, and prune's rule
      // verbatim (`:246`), so the two sibling commands parse alike. Demanding the issue
      // token after it stops a malformed id (`"875"`) in lead position being read as a
      // bogus qualifier; every token then reaches validation as an id.
      const qualified = tokens.length >= 2 && !isIssueToken(tokens[0]) && isIssueToken(tokens[1]);
      return {
        kind: "graft",
        project: qualified ? tokens[0] : undefined,
        ids: qualified ? tokens.slice(1) : tokens,
        dryRun: rest.includes("--dry-run"),
        // `--json` gates the machine `graft-closure {json}` line so no JSON reaches stdout
        // without it; the dashboard's preview shell passes it (design §11).
        json: rest.includes("--json"),
      };
    }
    case "replan":
      return { kind: "replan", dryRun: rest.includes("--dry-run") };
    case "redrive": {
      // Redrive picks an unfinished campaign back up (design §7) — the umbrella verb
      // (ADR 0020). It takes no issue selection; strip the agent, then read only its
      // two forwarded flags. `--override` re-runs a failed member; stray tokens are ignored.
      const { override: agent, rest: redriveArgs } = parseAgentFlags(rest);
      return {
        kind: "redrive",
        agent,
        autoPrune: redriveArgs.includes("--auto-prune"),
        override: redriveArgs.includes("--override"),
        json: redriveArgs.includes("--json"),
      };
    }
    case "answer": {
      const [taskId, ...text] = rest;
      return { kind: "answer", taskId, text };
    }
    case "campaign": {
      // Strip the agent selection before the campaign's own flags, exactly as the
      // old `applyAgentSelection` did (ADR 0016); the remainder is parsed below.
      const { override: agent, rest: campaignArgs } = parseAgentFlags(rest);
      let name: string | undefined;
      let autoPrune = false;
      let resume = false;
      let dryRun = false;
      let override = false;
      let supersede = false;
      let includeMerged = false;
      let json = false;
      let onUnderspecified: string | undefined;
      const positional: string[] = [];
      for (let i = 0; i < campaignArgs.length; i++) {
        const a = campaignArgs[i];
        if (a.startsWith("--name=")) name = a.slice("--name=".length);
        else if (a === "--name") name = campaignArgs[++i];
        else if (a === "--auto-prune") autoPrune = true;
        else if (a === "--resume") resume = true;
        else if (a === "--dry-run") dryRun = true;
        else if (a === "--override") override = true;
        else if (a === "--supersede") supersede = true;
        else if (a === "--include-merged") includeMerged = true;
        else if (a === "--json") json = true;
        else if (a.startsWith("--on-underspecified=")) onUnderspecified = a.slice("--on-underspecified=".length);
        else if (a === "--on-underspecified") onUnderspecified = campaignArgs[++i];
        else positional.push(a);
      }
      return {
        kind: "campaign",
        agent,
        positional,
        name,
        autoPrune,
        resume,
        dryRun,
        override,
        supersede,
        includeMerged,
        onUnderspecified,
        json,
      };
    }
    case "prune": {
      // `prune <issue>` prunes the RUNNING campaign at the next wave boundary; the
      // fresh-reduced-launch wave form is retired (design §12). `prune <project> <issue>`
      // — a leading non-issue token followed by an issue — carries a project qualifier, the
      // spelling the gateway accepts; a leading issue token is the bare form and any tail is
      // ignored (the retired wave args).
      const positional = rest.filter((a) => a !== "--dry-run" && a !== "--purge" && a !== "--json");
      const qualified = positional.length >= 2 && !isIssueToken(positional[0]) && isIssueToken(positional[1]);
      return {
        kind: "prune",
        project: qualified ? positional[0] : undefined,
        target: qualified ? positional[1] : positional[0],
        dryRun: rest.includes("--dry-run"),
        purge: rest.includes("--purge"),
        // `--json` gates the machine `prune-closure {json}` line so no JSON reaches stdout
        // without it; the dashboard's preview shell passes it (design §11).
        json: rest.includes("--json"),
      };
    }
    default:
      return { kind: "usage" };
  }
}

/**
 * Everything `dispatch` reaches the outside world through. The spawning/IO handlers
 * (`build`, `runLoop`, `campaign`, `runPrune`, …) are injected so a test can assert
 * routing on captured calls with no real container, and `log`/`error`/`setExitCode`
 * replace the direct `console`/`process.exitCode` writes the old switch made. Handler
 * deps are typed by the real function so a signature drift is a compile error, not a
 * silent skew. Context the closures need — the loaded `cfg`, the `host` budget, whether
 * stdin is a TTY, and the run-archive closures — is passed in the same object.
 */
export interface DispatchDeps {
  cfg: ResolvedConfig;
  host: HostCeiling;
  isTTY: boolean;
  log: (msg: string) => void;
  /** Write a line to stderr — the operator-language failure a command surfaces without a
   *  stack-trace footer (e.g. a broken `graft`, whose last stderr line the dashboard lifts). */
  error: (msg: string) => void;
  setExitCode: (code: number) => void;
  /**
   * Force the process to exit NOW with `code` (wired to `process.exit`). A stopped `run` uses this
   * so the process does not wait for the abandoned agent call to release its handles (this issue);
   * every other path sets `setExitCode` and returns, letting the process end on its own.
   */
  exit: (code: number) => void;
  /**
   * Validate + preflight + stamp the agent selection (the effectful half of the old
   * `applyAgentSelection`; the flag-strip half now lives in `parseArgs`). Throws on a
   * bad provider/effort or missing credentials, before any container (ADR 0016).
   */
  selectAgent: (cfg: ResolvedConfig, override: AgentOverride) => void;
  /**
   * Was this process spawned as a campaign/queue child `run` (VETINARI_CHILD)? A child is
   * exempt from `run`'s live-campaign refusal: its parent campaign holds the project lease
   * FOR it, so it must run rather than refuse against its own parent (design §5 step 3, §8).
   */
  isCampaignChild: boolean;
  /**
   * How a campaign spawned this child `run` to start (`decodeChildStart`, design §6, §7): resume a
   * crashed session on the existing branch, re-enter with a merge-conflict retry's prompt, or —
   * for a fresh run, an answered re-admit, or a `run` no campaign spawned — `fresh`.
   */
  childStart: ChildStart;
  /** Archive a prior run still sitting in the live log before a fresh run appends. */
  archiveLeftoverRun: () => void;
  /** Reset live state once a run is truly over (skipped while anything is parked). */
  archiveIfIdle: () => void;
  /** The planner's not-confident halt prompt (interactive on a TTY). */
  askUnderspecified: UnderspecifiedPrompt;
  build: typeof build;
  baseline: typeof baseline;
  runLoop: typeof runLoop;
  campaign: typeof campaign;
  expandSelection: typeof expandSelection;
  runCampaignPlan: typeof runCampaignPlan;
  /** Resolve each selected ticket's file-set through the planner's own resolver path — what
   *  `campaign --dry-run` prints per ticket as the triager's self-check (#476). */
  runFilesetCheck: typeof runFilesetCheck;
  /** The sha of an issue's campaign merge commit on the base — what lets the planner skip a
   *  selected issue that already merged though its label has not caught up (design §4). */
  findMergeCommit: typeof findMergeCommit;
  runPrune: typeof runPrune;
  runGraft: typeof runGraft;
  runReplan: typeof runReplan;
  listParked: typeof listParked;
  /** Is the issue parked (a record on disk)? An `answer` delivers to it; an unparked
   *  issue is reported and ignored (design §7). */
  hasParked: typeof hasParked;
  /** Deliver a human's answer into the parked record — the answer is delivered, not run
   *  (design §5 step 3). */
  answerParked: typeof answerParked;
  /** Drop a record into the project's outbox for the gateway to send — how a Telegram answer is
   *  acknowledged as a reply to its question's message (ADR 0002: the gateway is the sole sender). */
  enqueueOutbound: typeof enqueueOutbound;
  /** Does a live campaign process hold this project's lease (design §8)? When it does, an
   *  `answer` only delivers and a `redrive` refuses — the live campaign owns the re-admit,
   *  so no second process runs the member beside it. */
  projectHasLiveCampaign: typeof projectHasLiveCampaign;
  /** The pid of this project's live campaign, from the same lease `projectHasLiveCampaign` reads —
   *  the process `stop` signals. */
  liveCampaignPid: typeof liveCampaignPid;
  /** Send a signal to a process (wired to `process.kill`): `stop` sends SIGINT for a graceful stop,
   *  SIGTERM for `--now`. */
  signalProcess: (pid: number, signal: "SIGINT" | "SIGTERM") => void;
  /** Read this project's event log — the source a green `answer` checks to decide
   *  whether the issue belongs to a paused campaign it should redrive (design §7). */
  readEventLog: typeof readEventLog;
  /** Read the project's whole gate history — every archived log oldest-first, then the live log, as
   *  slow-gate detection reads it — the past merged-base gates `campaign --dry-run` estimates from (#615). */
  readGateHistory: (cfg: ResolvedConfig) => OrchestratorEvent[];
  archiveRun: typeof archiveRun;
  requireTelegram: typeof requireTelegram;
  tgTest: typeof tgTest;
  /** Collect a project's Telegram bot connection into its host.env (the `tg-connect` mode). */
  runTgConnect: typeof runTgConnect;
  /** A readline prompt, TTY-gated by the collector — the same seam `askUnderspecified` uses. */
  ask: (question: string) => Promise<string>;
  /** One `sendMessage`, the collector's verification of a bot connection before it writes. */
  tgSend: typeof tgSend;
  /** The image's `Created` and the Dockerfile's mtime and last commit — what the stale-image
   *  warning at `campaign`/`redrive`/`run`/`answer`/`baseline` start compares (#444). */
  readImageFreshness: typeof readImageFreshness;
  /** Who owns each path inside the image, from one `stat` container — what the mount-parent
   *  refusal at `campaign`/`redrive`/`run`/`answer`/`baseline` start checks (#512). Undefined: no probe. */
  readMountParentOwners: typeof readMountParentOwners;
  /** The one-line warning naming a group/world-readable `.env` or `host.env` under the given base
   *  locations — what `campaign`/`redrive`/`run`/`answer`/`baseline` start prints (#563). */
  credentialsExposureWarning: typeof credentialsExposureWarning;
  /** Is GNU `timeout` on this host's PATH? Every gate runs under it; the host sandbox's start checks (#492). */
  hostHasTimeout: () => boolean;
}

/**
 * The pre-launch checks every command that starts agents runs before its start: the stale-image and
 * exposed-credentials warnings, then the mount-parent refusal.
 */
function checkBeforeLaunch(deps: DispatchDeps): void {
  warnIfUnsandboxed(deps);
  warnIfImageStale(deps);
  warnIfCredentialsExposed(deps);
  refuseIfMountParentsUnwritable(deps);
}

/**
 * Say (stderr) that a host-sandbox project runs its agent and gates with no container (ADR 0028), and
 * refuse when the host lacks the GNU `timeout` every gate runs under — macOS ships none, and without
 * it every gate exits 127.
 */
function warnIfUnsandboxed(deps: DispatchDeps): void {
  const parallel = hostParallel(deps.cfg);
  if (!parallel) return;
  const atOnce = parallel === 1 ? "one issue at a time" : `up to ${parallel} issues at a time`;
  deps.error(
    `⚠ unsandboxed: the agent and gates run directly on this host, as your user, with your permissions and credentials, ${atOnce} (ADR 0028)`,
  );
  if (!deps.hostHasTimeout())
    throw new Refusal(
      "no `timeout` on PATH — every gate runs under GNU timeout, which macOS does not ship. Install GNU coreutils with `timeout` on PATH (nix: coreutils; Homebrew: `brew install coreutils` and add its gnubin dir to PATH)",
    );
}

/**
 * Warn (stderr, never refusing) when `cfg.image` is older than its Dockerfile (#444). A configured
 * `sandbox` provider has no image, so there is nothing to inspect.
 */
function warnIfImageStale(deps: DispatchDeps): void {
  if (deps.cfg.sandbox) return;
  // loadConfig refuses a missing image when no `sandbox` is configured.
  const image = deps.cfg.image!;
  const warning = staleImageWarning(image, DOCKERFILE, deps.readImageFreshness(image, DOCKERFILE));
  if (warning) deps.error(warning);
}

/** Warn (stderr, never refusing) when this project's `.env` or `host.env` is group/world-readable (#563). */
function warnIfCredentialsExposed(deps: DispatchDeps): void {
  const warning = deps.credentialsExposureWarning([resolve(process.cwd(), deps.cfg.stateDir)]);
  if (warning) deps.error(warning);
}

/**
 * Refuse when a `/home/agent` mount's parent is missing from `cfg.image` or not owned there by the
 * uid sandcastle runs the container as (#512): docker creates a missing parent as root, and the
 * agent then cannot write beside the mount. A probe that could not run never refuses. Docker-only:
 * a configured `sandbox` provider skips it — there is no image to start a `stat` container on.
 */
function refuseIfMountParentsUnwritable(deps: DispatchDeps): void {
  if (deps.cfg.sandbox) return;
  const { mounts = [] } = deps.cfg;
  // loadConfig refuses a missing image when no `sandbox` is configured.
  const image = deps.cfg.image!;
  const uid = process.getuid?.();
  const paths = [...new Set(mounts.flatMap((m) => mountParentPaths(m.sandboxPath)))];
  if (uid === undefined || !paths.length) return;
  const owners = deps.readMountParentOwners(image, paths);
  const problems = owners ? mountParentProblems(mounts, owners, uid) : [];
  if (!problems.length) return;
  throw new Refusal(
    [
      `image ${image} lacks an agent-owned parent for a mount — docker creates a missing one as root, and the agent cannot write beside the mount:`,
      ...problems.map((p) => `  ${p.mount}: ${p.parent}`),
      "Add this line after your Dockerfile's USER line, then run `vetinari build`:",
      `  RUN mkdir -p ${[...new Set(problems.map((p) => p.parent))].join(" ")}`,
    ].join("\n"),
  );
}

/**
 * Route a parsed `Command` to its handler through injected `deps`. The pure `parseArgs`
 * did the argv work; this owns the effects the old `switch (mode)` welded inline —
 * spawns, archives, exit codes and console output — now all reachable through `deps`.
 */
export async function dispatch(cmd: ProjectCommand, deps: DispatchDeps): Promise<void> {
  const { cfg } = deps;
  switch (cmd.kind) {
    case "build": {
      // Default builds AND baselines; --no-baseline builds only. False (a build or
      // baseline failure) maps to a non-zero exit; sandcastle's output was inherited.
      deps.setExitCode((await deps.build(cfg, { baseline: cmd.baseline })) ? 0 : 1);
      return;
    }
    case "baseline": {
      checkBeforeLaunch(deps);
      deps.setExitCode((await deps.baseline(cfg)) ? 0 : 1);
      return;
    }
    case "run": {
      // Lock in the agent selection first (ADR 0016): validates it and preflights
      // its credentials before the container, and stamps VETINARI_AGENT.
      deps.selectAgent(cfg, cmd.agent);
      if (!cmd.args[0]) throw new Refusal("run needs a task id");
      // A standalone `run` refuses while a campaign process for the project is live
      // (design §5 step 3, §8): that campaign owns the issue and its worktree, so a second
      // process must not run it — it would archive the campaign's live log out from under it
      // and start a second sandbox on the same issue. Refuse BEFORE any destructive step —
      // before the leftover-archive and the container — with one line and a non-zero exit,
      // so a later reordering that archives first is caught by the test rather than shipping.
      // A campaign's OWN child `run` (VETINARI_CHILD) is exempt: its parent holds the lease
      // FOR it, so it must run (the archive-leftover step already skips children too).
      if (!deps.isCampaignChild && deps.projectHasLiveCampaign(deps.host.configDir, cfg.project)) {
        reactToLiveCampaign({ command: "run" }, deps);
        return;
      }
      enableJson(cmd.json);
      // A campaign child skips the checks: its campaign checked once at start, not once per member.
      if (!deps.isCampaignChild) checkBeforeLaunch(deps);
      // A crash redrive spawned this child to resume a crashed session on the existing branch
      // (design §7): re-enter the loop on that session with a continue-where-you-left-off prompt
      // rather than a fresh fetch. A merge-conflict retry (design §6) carries its own prompt in
      // place of that one, or re-enters fresh with it when there is no session. Else a fresh run.
      // Exit code is the queue's slot signal (design §3): 0 green, 2 parked, 1 failed.
      await launch({ path: "run", taskId: cmd.args[0], entry: childRunEntry(deps.childStart) }, deps);
      return;
    }
    case "campaign": {
      await dispatchCampaign(cmd, deps);
      return;
    }
    case "redrive": {
      // A redrive refuses while a campaign process for the project is live (design §7): that
      // process owns the re-admit, so a second one must not run over it. Report one line and stop.
      if (deps.projectHasLiveCampaign(deps.host.configDir, cfg.project)) {
        reactToLiveCampaign({ command: "redrive" }, deps);
        return;
      }
      // The umbrella verb (ADR 0020, design §7): reconstruct the plan from the log and
      // re-enter the first unclosed wave. Lock in the agent first (ADR 0016); take no
      // selection and continue the live log, so — like `campaign --resume` — never archive
      // the leftover it would reconstruct from, only archive once idle.
      deps.selectAgent(cfg, cmd.agent);
      enableJson(cmd.json);
      checkBeforeLaunch(deps);
      // Exit with the campaign's verdict (design §5 step 6): 0 done, 2 parked, 1 failed.
      await launch({ path: "redrive", name: undefined, autoPrune: cmd.autoPrune, override: cmd.override }, deps);
      return;
    }
    case "prune": {
      await dispatchPrune(cmd, deps);
      return;
    }
    case "graft": {
      await dispatchGraft(cmd, deps);
      return;
    }
    case "replan": {
      // Re-plan the unstarted remainder (ADR 0022); a refusal bubbles to the CLI's one handler.
      const result = await deps.runReplan(cfg, { dryRun: cmd.dryRun });
      for (const line of describeReplan(result)) deps.log(line);
      if (result.applied)
        deps.log("replan event appended — the campaign runs the new waves from its next wave boundary (or its next `redrive`).");
      else if (!result.unchanged) deps.log("dry run — nothing logged");
      return;
    }
    case "answer": {
      await dispatchAnswer(cmd, deps);
      return;
    }
    case "parked": {
      const recs = deps.listParked(cfg);
      // A red-base/crash park writes no per-issue record (src/archive.ts), and a record outside the
      // current plan holds nothing, so reading records alone would misreport a parked campaign as
      // idle. Ask the campaign read, over the records still held in its plan — the set `/status`
      // reads — so both name the same hold (#685). The lease probe's mode lets a crashed run's
      // in-flight members reconcile to parked{crash} (design §7).
      const liveness = livenessFromProbe(() => deps.projectHasLiveCampaign(deps.host.configDir, cfg.project));
      const read = readCampaign(deps.readEventLog(cfg), recs, liveness);
      const hold = campaignHold(campaignHoldInputOf(read, liveness));
      if (hold?.state === "parked") deps.log(`campaign parked (${hold.reason}) at wave ${hold.wave} — ${hold.move}`);
      if (hold?.state === "failed") deps.log(`campaign failed at wave ${hold.wave}`);
      for (const line of hold ? campaignHoldLines(hold) : []) deps.log(line);
      if (!hold && !recs.length) deps.log("nothing parked");
      for (const r of recs) {
        // Parse the agent's structured question (#384) so no raw <summary>/<detail>/<option>
        // tags reach the terminal, reusing #370's shared parser; a terminal reader has no
        // clickable option, so list the parsed choices as plain text below the description.
        const { description, options } = extractParkedDetails(r.question);
        const optionLines = options.length ? `\n${options.map((o) => `  - ${o}`).join("\n")}` : "";
        // An answered record is delivered but not yet consumed by a re-admitted run (#497).
        const answered = r.answeredAt ? `, answered ${r.answeredAt} — awaiting re-admit` : "";
        deps.log(`\n=== ${r.taskId} (${r.reason}, ${r.parkedAt}${answered}) branch ${r.branch}\n${description}${optionLines}\n`);
      }
      return;
    }
    case "stop": {
      // Stop the project's running campaign (design §5): signal its process and let it stop itself —
      // SIGINT for a graceful stop (the wave in flight finishes, then it parks `stopped`), SIGTERM
      // for `--now` (its runs stop at once). The campaign owns the stop; this only delivers it.
      const pid = deps.liveCampaignPid(deps.host.configDir, cfg.project);
      if (pid === undefined) throw new Refusal(`no campaign running for ${cfg.project}`);
      if (cmd.now) {
        deps.signalProcess(pid, "SIGTERM");
        deps.log(`stopping now — the ${cfg.project} campaign's runs stop and keep their work; \`vetinari redrive\` resumes it`);
        return;
      }
      if (stopPending(deps.readEventLog(cfg))) {
        deps.log(`a stop is already pending for ${cfg.project} — \`vetinari stop --now\` to stop immediately`);
        return;
      }
      deps.signalProcess(pid, "SIGINT");
      deps.log(`the ${cfg.project} campaign will stop after the wave in flight — \`vetinari stop --now\` to stop immediately`);
      return;
    }
    case "clear": {
      // Force a reset of the live log now, even mid-run — the manual escape hatch,
      // unlike the automatic archive that waits for an idle queue. Parked records are
      // left intact (design §2.5): a surviving record keeps its card parked until the
      // issue is answered/redriven, or — once its issue has merged — cleared by `tidy --apply`.
      const r = deps.archiveRun(cfg);
      cfg.log.log("archived", {
        archivedLog: r.archivedLog ?? null,
        clearedOutbound: r.clearedOutbound,
      });
      deps.log(r.archivedLog ? `archived run log → ${r.archivedLog}` : "no run log to archive");
      deps.log(
        "live log reset — any parked records are kept (answer/redrive to resume, or `vetinari tidy --apply` to drop records whose issue already merged)",
      );
      return;
    }
    case "tgTest": {
      // Resolve creds from this project's host.env the way the gateway does, so a
      // green tg-test guarantees the gateway can send (issue #117).
      const conn = deps.requireTelegram("tg-test", resolve(process.cwd(), cfg.stateDir));
      await deps.tgTest(cfg, conn);
      return;
    }
    case "tgConnect": {
      // Collect this project's bot connection into its own host.env — the same base
      // location tg-test resolves from cfg.stateDir (ADR 0002). The pure planner/apply and
      // the collect loop live in tg-connect.ts; the prompt and the verification send are
      // wired from deps here, TTY-gated inside the collector. `ok` false → non-zero exit.
      const baseLocation = resolve(process.cwd(), cfg.stateDir);
      const result = await deps.runTgConnect(
        baseLocation,
        { token: cmd.token, chat: cmd.chat, noVerify: cmd.noVerify, force: cmd.force },
        { isTTY: deps.isTTY, ask: deps.ask, send: deps.tgSend, log: deps.log, label: cfg.project },
      );
      if (!result.ok) deps.setExitCode(4);
      return;
    }
    case "usage": {
      // An unknown mode is a usage refusal: usage on stderr, exit 4.
      deps.error(USAGE);
      deps.setExitCode(4);
      return;
    }
  }
}

/**
 * The campaign command: resume, override (literal waves) and the default plan-then-run,
 * each with a `--dry-run` that prints and runs nothing. Human lines route through a
 * `report.ts` reporter that falls silent under `--json` (where the run logger streams the
 * raw events instead); the `--dry-run` previews stay on `deps.log`, as they run nothing.
 */
async function dispatchCampaign(cmd: Extract<Command, { kind: "campaign" }>, deps: DispatchDeps): Promise<void> {
  const { cfg, host } = deps;
  // Refuse a second launch while a campaign for the project is live (design §8, #424): the
  // campaign now holds its lease start to finish — through integration and gating, not just a
  // draining wave — so a fresh `campaign` or the `--resume` alias must not start a second process
  // over it. Checked FIRST, before agent selection, the alias note, the usage refusal and any
  // archive step, so no destructive step runs on a refusal. A `--dry-run` only prints a plan, so
  // it is never refused.
  if (!cmd.dryRun && deps.projectHasLiveCampaign(host.configDir, cfg.project)) {
    // `campaign --resume` is the retained alias for `redrive`, so it reacts the way `redrive` does.
    reactToLiveCampaign({ command: cmd.resume ? "redrive" : "campaign" }, deps);
    return;
  }
  // Lock in the agent selection first (ADR 0016): validates it and preflights its
  // credentials before any container, and stamps VETINARI_AGENT so every child wave
  // `run` drives the chosen provider, not a silent claude.
  deps.selectAgent(cfg, cmd.agent);
  // A dry run starts nothing, so it is not warned.
  if (!cmd.dryRun) checkBeforeLaunch(deps);

  // `--json` streams raw events to stdout (below, via the run logger) and — through this
  // reporter — silences every human line, so tooling reads clean JSONL. Without it the
  // pre-run plan lines print and no JSON reaches stdout (design §11, #299).
  enableJson(cmd.json);
  const reporter = makeReporter({ json: cmd.json, out: deps.log });

  // Resume reconstructs the plan from the log and takes no issues — no selection,
  // planning, or override applies. It continues the live log, so (unlike a fresh run)
  // it must NOT archive the leftover it would otherwise reconstruct from.
  if (cmd.resume) {
    // `campaign --resume` is the retained one-release alias for `redrive` (ADR 0020, design
    // §7): still honoured, but point the operator at the verb the docs now use.
    reporter.line("note: `campaign --resume` is now `redrive` — run `vetinari redrive` instead (this alias is kept for one release).");
    // Under --resume, --override re-runs a failed member instead of stopping as failed
    // again (design §7); the literal-waves meaning of --override below never applies here
    // (resume takes no wave args and returns before reaching it).
    await launch({ path: "redrive", name: cmd.name, autoPrune: cmd.autoPrune, override: cmd.override }, deps);
    return;
  }

  if (!cmd.positional.length)
    throw new Refusal(
      "campaign needs at least one issue id or label: campaign 436 611 640, campaign ready-for-agent (or --resume to continue a paused campaign)",
    );

  // A leftover parked on a red merged base is `redrive`'s to finish (design §7): a fresh launch
  // would archive it (a red-base park writes no parked record), so `redrive` could no longer find
  // it, and its merged members — still labelled ready — would be planned again as no-ops. Refuse
  // and point at the redrive, before any expansion, planning or archive; `--supersede` archives it
  // anyway, and a `--dry-run` archives nothing, so neither refuses.
  if (!cmd.dryRun && !cmd.supersede) {
    const reduced = reduceCampaign(deps.readEventLog(cfg));
    // No records are passed: a red-base park refuses even beside a record listed in its wave. A live
    // lease was refused above, so the campaign is read as dead.
    const hold = campaignHold(campaignHoldInputOf({ ...reduced, lifecycle: (id) => issueLifecycle(reduced, id) }, "dead"));
    if (hold?.state === "parked" && hold.reason === "red-base")
      throw new Refusal(
        `campaign: the last campaign is parked on a red merged base at wave ${reduced.parkedWave + 1} — fix forward on the base, ` +
          "then run `vetinari redrive` (or pass --supersede to archive it and start fresh).",
      );
  }

  if (cmd.override) {
    // Each positional is one explicit wave (split on whitespace/commas); the planner
    // is skipped entirely. A label token inside a wave still expands, joining that wave.
    const waves: string[][] = [];
    for (const group of cmd.positional) {
      const tokens = group.split(/[\s,]+/).filter(Boolean);
      const ids = await deps.expandSelection(tokens, cfg.listByLabel);
      if (ids.length) waves.push(ids);
    }
    if (!waves.length) throw new Refusal("campaign --override: no issues to run — every wave expanded to nothing.");
    if (cmd.dryRun) {
      // --dry-run runs nothing, even with the planner skipped: print the literal waves.
      deps.log(waves.map((w) => `"${w.join(" ")}"`).join(" "));
      return;
    }
    await launch({ path: "campaign", waves, name: cmd.name, options: { autoPrune: cmd.autoPrune } }, deps);
    return;
  }

  // Default (and --dry-run): expand any labels to a flat id set, then PLAN it into
  // dependency-ordered, file-disjoint waves. The epic/pending-verify drops the label
  // expansion makes are collected here so the planner names them in the provenance (#343).
  const tokens = cmd.positional.flatMap((a) => a.split(/[\s,]+/)).filter(Boolean);
  const excluded: Exclusion[] = [];
  const ids = await deps.expandSelection(tokens, cfg.listByLabel, (e) => excluded.push(e));
  if (!ids.length) {
    reporter.line("campaign: nothing to run — the selection expanded to no open issues.");
    return;
  }
  // A dry run is the triager's self-check (docs/ticket-contract.md): it closes with every
  // selected ticket's resolved file-set and verdict — the one-issue selection the planner skips
  // included — and a non-dry-run never resolves it.
  const logFilesetCheck = async () => {
    deps.log("\nFile-sets (each selected ticket's resolved files and confident verdict):");
    deps.log(describeFilesetCheck(await deps.runFilesetCheck(cfg, ids)));
  };
  let report: CampaignPlanReport;
  try {
    report = await deps.runCampaignPlan(
      cfg,
      ids,
      { onUnderspecified: cmd.onUnderspecified, includeMerged: cmd.includeMerged },
      { isTTY: deps.isTTY, ask: deps.askUnderspecified, mergeCommitOf: (id) => deps.findMergeCommit(cfg, id) },
      excluded,
    );
  } catch (err) {
    // A refused dry run (an under-specified halt, most often) still shows the verdicts —
    // they are what the triager needs to fix the ticket — then refuses unchanged.
    if (cmd.dryRun && err instanceof Refusal) await logFilesetCheck();
    throw err;
  }

  if (cmd.dryRun) {
    // The full `campaign-plan` replacement: the bare wave args, the provenance report,
    // and a suggested --name — printed to read or paste, nothing run.
    deps.log(report.waveArgs || "(nothing schedulable)");
    deps.log("");
    deps.log(report.report);
    if (report.suggestedName) deps.log(`\nsuggested name: --name "${report.suggestedName}"`);
    // The plan's wave count read as time: each wave pays one merged-base gate (#615).
    deps.log(formatBaseGateEstimate(report.waves.length, pastBaseGates(deps.readGateHistory(cfg))));
    await logFilesetCheck();
    return;
  }

  if (!report.waves.length) {
    // Nothing survived planning (unreachable, or skipped as already merged) — the report
    // below says why; run nothing.
    reporter.line("campaign: nothing schedulable.");
    reporter.line("");
    reporter.line(report.report);
    return;
  }

  // Show the plan provenance about to run (its titled plan follows from `campaign` itself),
  // then run it.
  reporter.line(report.report);
  reporter.line("");
  // The plan's waived files and resolved file keys ride to `campaign-start` (each absent
  // when the plan has none).
  await launch(
    {
      path: "campaign",
      waves: report.waves,
      name: cmd.name,
      options: {
        autoPrune: cmd.autoPrune,
        ...(report.waived && { waived: report.waived }),
        ...(report.fileKeys && { fileKeys: report.fileKeys }),
      },
    },
    deps,
  );
}

/**
 * The prune command: prune `<issue>` + everything blocked by it from the RUNNING campaign
 * (the from-scratch reduced-launch wave form is retired — design §12). The orchestration
 * lives in `runPrune`; this only parses (done in `parseArgs`) and renders.
 */
async function dispatchPrune(cmd: Extract<Command, { kind: "prune" }>, deps: DispatchDeps): Promise<void> {
  const { cfg, host } = deps;
  const result = await deps.runPrune(cfg, cmd.target!, {
    project: cmd.project,
    dryRun: cmd.dryRun,
    purge: cmd.purge,
    host,
    // A live campaign runs its in-flight wave as-is, so the prune keeps that wave's unstarted
    // members rather than reporting them dropped and shifting the plan under the loop (#651).
    liveCampaign: deps.projectHasLiveCampaign(host.configDir, cfg.project),
  });
  const tgt = result.target;
  // The CLI only drives the running-campaign path now; `runPrune`'s retired launch mode
  // is never reached without a `plan`.
  if (result.mode !== "prune") return;

  // Lead with the identity so a human recognizes what is being pruned — the project, the
  // derived repo, and the issue title (dry-run and applied alike).
  deps.log(identityLine(result.project, result.repo, tgt, result.title));
  deps.log(
    `prune #${tgt} → ${result.dropped.length ? `dropping ${result.dropped.map((i) => `#${i}`).join(", ")}` : "nothing to drop"}` +
      (result.kept.length ? ` (keeping banked ${result.kept.map((i) => `#${i}`).join(", ")})` : "") +
      stillRunningInWave(result.keptInFlight, result.inFlightWave),
  );
  deps.log(
    `remaining campaign: ${result.remaining.length ? result.remaining.map((w) => `"${w.join(" ")}"`).join(" ") : "(nothing left to run)"}`,
  );
  // --purge additionally true-drops each dropped member's branch + worktree. Disclose
  // exactly what that destroys — branch, unmerged commit count, worktree path — before
  // the human reads the outcome; a `--dry-run` prints this same disclosure and acts on
  // nothing (its safety net).
  if (result.purged?.length) {
    deps.log(cmd.dryRun ? "would purge each dropped member's branch + worktree:" : "purged each dropped member's branch + worktree:");
    for (const p of result.purged)
      deps.log(
        `  ${p.branch} — ${p.unmergedCommits} commit${p.unmergedCommits === 1 ? "" : "s"} not reachable from base` +
          (p.worktree ? `, worktree ${p.worktree}` : ", no worktree"),
      );
  }
  if (result.parkedDropped.length) {
    // A dry-run clears nothing, so it previews ("would clear …"); an applied prune reports the
    // completed side-effect ("cleared …"). The --purge/plain distinction lives inside each arm.
    const ids = result.parkedDropped.map((i) => `#${i}`).join(", ");
    const verb = cmd.dryRun ? "would clear the parked record" : "cleared parked record";
    deps.log(
      cmd.purge
        ? `${verb} for ${ids}.`
        : `${verb} for ${ids} — branch/worktree/session kept, resumable (--purge also drops the branch + worktree).`,
    );
  }
  if (result.closure) {
    // Dry-run preview: the human prose already printed above. Emit the structured closure
    // — which the aggregated dashboard's prune preview parses — only under `--json`, so a
    // bare `prune --dry-run` leaves no JSON on stdout (design §11). The dashboard's shell
    // passes `--json`. A dry-run appends no event, so return either way.
    if (cmd.json) deps.log(`prune-closure ${JSON.stringify(result.closure)}`);
    return;
  }
  deps.log("prune event appended — the running campaign will prune future waves at the next wave boundary.");
}

/**
 * The graft command: add issues to a running (or resumable) campaign, the additive
 * mirror of prune (ADR 0014). The orchestration lives in `runGraft`; this renders.
 */
async function dispatchGraft(cmd: Extract<Command, { kind: "graft" }>, deps: DispatchDeps): Promise<void> {
  let result;
  try {
    result = await deps.runGraft(deps.cfg, cmd.ids, { project: cmd.project, dryRun: cmd.dryRun });
  } catch (err) {
    if (err instanceof GraftRejectedError) {
      // A real graft rejects whole (ADR 0014). Print the human prose the dry-run also
      // prints, emit the machine `graft-closure {json}` line only under `--json` (design
      // §11 — a bare `graft` leaves no JSON on stdout), and exit non-zero. The awaiting
      // dashboard route reads that same closure off the child's stdout to 422.
      deps.log(err.message);
      if (cmd.json) deps.log(`graft-closure ${JSON.stringify(err.closure)}`);
      deps.setExitCode(1);
      return;
    }
    // A precondition throw (no campaign, settled, degraded config) is a Refusal — not a
    // whole-batch rejection, so it carries no closure. Surface its message on stderr as a
    // clean last line (the dashboard route lifts it, #367) and exit 4 (refused), like every
    // other refusal, rather than letting it bubble to a stack that buries the sentence.
    if (err instanceof Refusal) {
      deps.error(err.message);
      deps.setExitCode(4);
      return;
    }
    // An unexpected defect keeps graft's existing clean-message, exit-1 fallback (this ticket
    // only moves refusals to exit 4; how defects are reported is out of scope).
    deps.error(err instanceof Error ? err.message : String(err));
    deps.setExitCode(1);
    return;
  }
  if (result.rejected.length) {
    // A `--dry-run` discloses a whole-batch rejection instead of throwing, so the
    // aggregated dashboard's preview can name the offenders off the closure line.
    deps.log(`graft rejected — nothing added (${describeGraftRejections(result.rejected)}).`);
  } else {
    // Lead with the identity of each grafted id — the project, the derived repo, and the
    // issue title — so a human recognizes an id that belongs to the wrong repo.
    for (const id of result.ids) deps.log(identityLine(result.project, result.repo, id, result.titles[id]));
    deps.log(
      `graft ${result.ids.map((i) => `#${i}`).join(", ")} → ` + result.placement.map((p) => `#${p.id} in wave ${p.wave}`).join(", "),
    );
    deps.log(`resulting campaign: ${result.remaining.map((w) => `"${w.join(" ")}"`).join(" ")}`);
  }
  if (result.closure) {
    // Dry-run preview: the human prose already printed above. Emit the structured closure
    // — which the aggregated dashboard's graft preview parses — only under `--json`, so a
    // bare `graft --dry-run` leaves no JSON on stdout (design §11). The dashboard's shell
    // passes `--json`. A dry-run appends no event, so return either way.
    if (cmd.json) deps.log(`graft-closure ${JSON.stringify(result.closure)}`);
    return;
  }
  if (result.applied)
    deps.log("graft event appended — the running campaign will add these issues to future waves at the next wave boundary.");
}

/**
 * The answer command: an answer is *delivered*, not run (design §5 step 3, §7). It writes the
 * text into the parked record and marks it answered; whoever re-admits the member consumes it
 * (resume the session with the answer, or post it and re-enter fresh — `runLoop` does this). Who
 * re-admits depends on liveness: a live campaign owns the re-admit (the answer only delivers, so
 * no second process runs the member beside it); with no live campaign, a member of a paused
 * campaign is re-admitted by the redrive, and a standalone park (no campaign) re-runs directly.
 * An answer for an issue that is not parked is reported and ignored — idempotent (§7).
 */
async function dispatchAnswer(cmd: Extract<Command, { kind: "answer" }>, deps: DispatchDeps): Promise<void> {
  const { cfg, host } = deps;
  if (!cmd.taskId || !cmd.text.length) throw new Refusal('answer needs a task id and text: answer <task> "<answer>"');
  const taskId = cmd.taskId;
  // The id becomes a parked-record path; refuse one that could leave the parked dir before touching
  // anything, so `POST /answer` with `../../routing` gets a clean refusal rather than a stack (#566).
  if (isPathEscapingTaskId(taskId)) throw new Refusal(`answer refused: task id ${JSON.stringify(taskId)} is not a valid task id`);

  // Same preflight as `run` (design §3 step 1, §15): validate the provider and check its
  // credentials before anything, so a gateway-spawned answer fails fast with a helpful line
  // rather than dying inside a container. `answer` carries no `--agent` flags, so the selection
  // is the project default with any inherited `VETINARI_AGENT` layered on.
  deps.selectAgent(cfg, {});

  // Not parked → nothing to deliver to. Report one line and exit clean, idempotent against a
  // double answer or an answer a prune already removed (design §7).
  if (!deps.hasParked(cfg, taskId)) {
    deps.log(`${taskId} is not parked — nothing to answer.`);
    return;
  }

  // A redrive-only park cannot be answered (#685): a `stopped` run reached no verdict, an
  // `outdated-agent` one needs the agent CLI updated, and a `conflict` member is green with only its
  // merge conflicted — an answer would re-run it fresh. Refuse before delivering anything, naming
  // the reason and its move. Every gateway reply ends up here, so this also refuses a reply to an
  // old question message for a task whose current record is redrive-only.
  const rec = deps.listParked(cfg).find((r) => normalize(r.taskId) === normalize(taskId));
  const reason = rec?.reason;
  if (reason && PARK_REASON_FACTS[reason]?.answerable === false)
    throw new Refusal(
      `\`${taskId}\` is parked (\`${reason}\`) and can't be answered. ${recoverySentence(PARK_REASON_FACTS[reason].issueMove, taskId)}`,
    );

  // A session-less park (an idle stall can save one) re-runs fresh with the answer relayed as a
  // comment, so with no `postComment` it could never be consumed — refuse now, not at re-admit (#496).
  if (rec && !rec.sessionId && !cfg.postComment)
    throw new Refusal(
      `${taskId} parked with no session to resume, so its answer must be relayed as an issue comment — but no postComment is configured. Configure \`postComment\` (e.g. githubIssueComment(repo)) to answer it.`,
    );

  // Deliver: write the answer into the parked record and mark it answered. The record and its
  // `tgMessageId` are kept so the gateway does not re-announce; the re-admit consumes it. A record
  // cleared since the `hasParked` check above delivers nothing — reported as not parked (#570).
  if (!deps.answerParked(cfg, taskId, cmd.text.join(" "))) {
    deps.log(`${taskId} is not parked — nothing to answer.`);
    return;
  }
  // Record the delivery so the dashboard can show the issue answered rather than still parked.
  const source = parseAnswerSource(process.env[ANSWER_SOURCE_ENV_VAR]);
  cfg.log.log("answered", { taskId, source });

  // Who re-admits: a live campaign, else the redrive (unless the member failed), else a direct run.
  const live = deps.projectHasLiveCampaign(host.configDir, cfg.project);
  const events = live ? [] : deps.readEventLog(cfg);
  const awaitsRedrive = !live && issueAwaitsRedrive(events, taskId);
  const failedMember = awaitsRedrive && reduceCampaign(events).outcomes.get(normalize(taskId)) === "failed";

  // A Telegram answer is acknowledged as a reply to the question's message, before any redrive
  // starts — the record still holds `tgMessageId` now; the re-admit clears it.
  if (source === "telegram" && rec?.tgMessageId != null)
    deps.enqueueOutbound(cfg, {
      category: "progress",
      event: "answer-ack",
      replyTo: rec.tgMessageId,
      text: failedMember
        ? `answered — ${hash(taskId)} failed earlier; run \`vetinari redrive --override\` to resume it`
        : `answered — ${hash(taskId)} will resume`,
    });

  // A live campaign owns the re-admit (design §5 step 3, §8): stop here so no second process
  // runs the member beside it — the campaign's drain/grace picks up the answered record next tick.
  if (live) {
    reactToLiveCampaign({ command: "answer", taskId }, deps);
    return;
  }

  // A member whose last outcome is `failed` is refused by a plain redrive, and `--override` is
  // campaign-wide (it re-runs every failed member of the wave), so the answer only delivers and
  // names the move — the override consumes it.
  if (failedMember) {
    deps.log(`${taskId} answered — it failed on a prior run, so re-run it with \`vetinari redrive --override\`.`);
    return;
  }

  // No live campaign: this answer starts the re-admit itself, so it runs the checks `redrive` and
  // `run` run before theirs (#690). A member of a paused campaign is re-admitted by the redrive
  // (design §7); a standalone park (no campaign) runs the loop directly.
  checkBeforeLaunch(deps);
  await launch(awaitsRedrive ? { path: "answer-redrive", taskId } : { path: "answer-run", taskId }, deps);
}

/**
 * Does `taskId` belong to a campaign that has stopped short of done — the case a green
 * answer should redrive (design §7)? True only when a campaign was launched here
 * (`campaign-start`, so a standalone `run`/`answer` never redrives), the issue is a
 * member of its current plan, and at least one wave has not closed — so an answer to an
 * already-settled campaign is reported and ignored, not re-run.
 */
function issueAwaitsRedrive(events: ReturnType<typeof readEventLog>, taskId: string): boolean {
  if (!campaignStarted(events)) return false;
  const reduced = reduceCampaign(events);
  return reduced.waves.flat().includes(normalize(taskId)) && resumeIndex(reduced) < reduced.waves.length;
}
