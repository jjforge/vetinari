/**
 * A campaign's stop state (#403): the operator's stop request, the drain scope that makes the wave's
 * child runs signallable, and the two questions the campaign asks of it — "stop requested?" (any
 * stop) and "stopping now?" (a `--now` stop). One per campaign run; `campaign` feeds it every signal
 * its `onStop` delivers.
 *
 * The rules: a first SIGINT asks for a graceful stop — the wave in flight drains and resolves as
 * normal, then the campaign parks `stopped` before the next `wave-start`. A SIGINT while one is
 * pending, a SIGTERM, or a SIGHUP (the terminal closed) asks for `--now`: if a wave is draining its
 * runs are signalled (each parks itself `stopped`) and the wave skips integration; outside a drain it
 * can only wait for what is running to finish, so it stops like a graceful one.
 */
import type { Logger } from "./log.ts";
import type { Reporter } from "./report.ts";

/** The signals a campaign takes as a stop request (#403): SIGINT (Ctrl-C, `vetinari stop`), SIGTERM
 * (`vetinari stop --now`) and SIGHUP (the terminal closed). */
export type StopSignal = "SIGINT" | "SIGTERM" | "SIGHUP";

export interface CampaignStop {
  /** Take an operator stop request — the handler `campaign` hands its `onStop`. */
  request(signal: StopSignal): void;
  /** Run `fn` as a drain: while it runs, a `--now` stop signals the child runs. */
  drain<T>(fn: () => Promise<T>): Promise<T>;
  /** Has any stop — graceful or `--now` — been requested? */
  stopRequested(): boolean;
  /** Has a `--now` stop landed? */
  stoppingNow(): boolean;
  /** The signal that asked for the stop, once one has. */
  stopSignal(): StopSignal | undefined;
}

export interface CampaignStopDeps {
  /** The wave the campaign is on — read when a request arrives, since it advances during the run. */
  index: () => number;
  log: Logger;
  reporter: Reporter;
  /** Signal every child `run` in flight. */
  signalRuns: (signal: NodeJS.Signals) => void;
}

export function createCampaignStop(deps: CampaignStopDeps): CampaignStop {
  let stop: { mode: "graceful" | "now"; signal: StopSignal } | undefined;
  let draining = false;
  return {
    request(signal) {
      if (stop?.mode === "now") return;
      const now = signal !== "SIGINT" || stop !== undefined;
      if (!stop) deps.log.log("stop-requested", { index: deps.index() });
      if (now && draining) {
        stop = { mode: "now", signal };
        deps.reporter.line(`stopping now — signalling the runs in wave ${deps.index() + 1}; their work is kept`);
        deps.signalRuns("SIGTERM");
      } else if (!stop) {
        stop = { mode: "graceful", signal };
        deps.reporter.line(`stopping after wave ${deps.index() + 1} — \`vetinari stop --now\` to stop immediately`);
      }
    },
    async drain(fn) {
      draining = true;
      try {
        return await fn();
      } finally {
        draining = false;
      }
    },
    stopRequested: () => stop !== undefined,
    stoppingNow: () => stop?.mode === "now",
    stopSignal: () => stop?.signal,
  };
}
