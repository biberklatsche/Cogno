import { WritableSignal } from "@angular/core";
import { CommandRunnerResultContract } from "@cogno/core/api/command-runner-port";
import { NotificationCenterPort } from "@cogno/core/api/notification-center-port";
import { GitProcessPromptService, GitRunPrompts } from "./git-process-prompt.service";
import { GitRemoteAccessService } from "./git-remote-access.service";
import { GitPlace, GitRepositoryService } from "./git-repository.service";
import { answerOf, TIMEOUT_EXIT_CODE } from "./git-run";

/**
 * What an operation ended in. `rejected` is a refusal the user may override by
 * forcing: a push that is not a fast-forward. It is not toasted; the caller
 * asks instead.
 */
export type GitOperationOutcome = "ok" | "failed" | "rejected";

/** A long-running operation in progress: which button spins, and what the toolbar may say. */
export type GitBusy = {
  readonly kind: "pull" | "push" | "clone";
  readonly label: string;
};

/**
 * Timeouts are idle time (`CommandRunnerRequestContract`): git is ended when it
 * has been silent for this long. Network commands run with `--progress`, so a
 * transfer keeps itself alive however large; the quiet to allow for is a
 * credential helper waiting on a browser login, which prints nothing.
 */
export const LOCAL_TIMEOUT_MS = 30_000;
const NETWORK_TIMEOUT_MS = 300_000;
/**
 * Of what a changing command prints, only its first lines are shown and a
 * short machine format is read. One that prints more (a commit of very many
 * files) has not failed for it.
 */
const OPERATION_OUTPUT_BYTES = 1_000_000;

/** How often a login may be rejected that nobody typed before the rest is up to the person. */
const MAX_UNASKED_REJECTIONS = 3;

/** One run of git and who answered it. */
type GitRun = {
  readonly prompts: GitRunPrompts;
  readonly result: CommandRunnerResultContract | null;
};

type RunOptions = {
  /** Talks to a remote: may take long, and a failure may be a missing login. */
  readonly network?: true;
  readonly stdin?: string;
  /** Toast shown on success; failures always show git's own message. */
  readonly success?: string;
  /** Stdout is a machine format, not a line for the success toast. */
  readonly machineOutput?: boolean;
  readonly inCwd?: boolean;
  /**
   * Recognises a refusal the user may override (see `GitOperationOutcome`) from
   * a machine-readable output, never from git's messages; it is returned, not toasted.
   */
  readonly refused?: (result: CommandRunnerResultContract) => boolean;
};

/** What the runners of every place share. */
export type GitRunnerContext = {
  readonly repository: GitRepositoryService;
  readonly notifications: NotificationCenterPort;
  readonly prompts: GitProcessPromptService;
  readonly access: GitRemoteAccessService;
  readonly busy: WritableSignal<GitBusy | null>;
};

/**
 * Runs git where `place` says for whoever changes a repository: answers its
 * prompts, reports a failure with git's own message and re-reads the
 * repository afterwards.
 */
export class GitRunner {
  constructor(
    private readonly context: GitRunnerContext,
    readonly place: GitPlace,
  ) {}

  /** Whether the panel still shows the repository it runs in. */
  isShown(): boolean {
    return this.place.key === this.context.repository.key();
  }

  async git(
    args: ReadonlyArray<string>,
    errorHeader: string,
    options: RunOptions = {},
  ): Promise<GitOperationOutcome> {
    // Asked before the run: it may take minutes, and the focus moves on.
    const machine = options.network
      ? await this.context.access.machine(this.place.shellContext?.host)
      : null;
    const { prompts, result } = await this.runUntilSignedIn(args, options);
    if (wasRefused(result, options)) {
      await this.refresh();
      return "rejected";
    }
    const ok = this.report(result, errorHeader, prompts, options.success, options.machineOutput);
    if (!ok && result && machine) this.hintAtLogin(machine);
    await this.refresh();
    return ok ? "ok" : "failed";
  }

  network(
    args: string[],
    busy: GitBusy,
    errorHeader: string,
    success: string,
    options: Pick<RunOptions, "refused" | "machineOutput"> = {},
  ): Promise<GitOperationOutcome> {
    return this.withBusy(busy, () =>
      this.git(args, errorHeader, {
        ...options,
        network: true,
        success,
      }),
    );
  }

  async withBusy(
    busy: GitBusy,
    work: () => Promise<GitOperationOutcome>,
  ): Promise<GitOperationOutcome> {
    this.context.busy.set(busy);
    try {
      return await work();
    } finally {
      this.context.busy.set(null);
    }
  }

  /** Toast the outcome; false when git failed or did not run. `prompts` is the run's, when it could ask. */
  report(
    result: CommandRunnerResultContract | null,
    errorHeader: string,
    prompts?: GitRunPrompts,
    success?: string,
    machineOutput = false,
  ): boolean {
    if (!result) {
      this.toast(errorHeader, "Git could not run in this terminal.", "error");
      return false;
    }
    if (result.exitCode !== 0) {
      // The person dismissed the credential request: they know why it failed.
      if (prompts?.refused()) return false;
      // A helper keeps handing out a login the host rejects: the ways in say
      // more than git's message, and no text has to be read to know.
      const rejectedFor = prompts?.rejectedFor();
      if (rejectedFor) {
        void this.context.access.open(rejectedFor, this.place, { rejected: true });
        return false;
      }
      const body =
        result.exitCode === TIMEOUT_EXIT_CODE
          ? "Git went silent for too long and was ended. If it waits for a login in the browser or for credentials, run the command in the terminal once."
          : withoutProgress(result.stderr) || result.stdout.trim();
      this.toast(errorHeader, body, "error");
      return false;
    }
    if (success) {
      this.toast(success, machineOutput ? "" : (firstLine(result.stdout) ?? ""), "success");
    }
    return true;
  }

  /**
   * Whether `head` is still checked out, on `branch` or detached without one;
   * false, and said, when not. What the panel shows may be out of date.
   */
  async isCheckedOut(head: string, branch: string | null, errorHeader: string): Promise<boolean> {
    const now = await this.place.run(
      ["rev-parse", "HEAD", "--symbolic-full-name", "HEAD"],
      LOCAL_TIMEOUT_MS,
    );
    if (now && answerOf(now) === `${head}\n${headRef(branch)}`) return true;
    this.toast(errorHeader, "Another commit or branch is checked out by now.", "error");
    await this.refresh();
    return false;
  }

  toast(header: string, body: string, type: "error" | "success"): void {
    this.context.notifications.dispatch({ header, body, type, source: "git" });
  }

  /** Re-reads the repository after git changed it; one no longer shown is read when it is again. */
  async refresh(): Promise<void> {
    if (this.isShown()) await this.context.repository.refresh();
  }

  /**
   * Runs git, and again after each login the host rejected: whoever gave git
   * that login has forgotten it by now, so the person is asked for another.
   * More than one helper may have had an old login; one that is rejected for
   * the third time without asking insists on it, and it would go on forever.
   */
  private async runUntilSignedIn(
    args: ReadonlyArray<string>,
    options: RunOptions,
  ): Promise<GitRun> {
    let last = await this.runOnce(args, options, null);
    let unasked = 0;
    while (loginRejected(last)) {
      if (!last.prompts.asked() && ++unasked === MAX_UNASKED_REJECTIONS) break;
      const next = await this.runOnce(args, options, last.prompts.rejectedFor());
      // Out of reach by now: what is left to tell is how the last run ended.
      if (!next.result) break;
      last = next;
    }
    return last;
  }

  private async runOnce(
    args: ReadonlyArray<string>,
    options: RunOptions,
    rejectedBefore: string | null,
  ): Promise<GitRun> {
    const timeoutMs = options.network ? NETWORK_TIMEOUT_MS : LOCAL_TIMEOUT_MS;
    const prompts = this.context.prompts.forRun(this.place, rejectedBefore);
    const { stdin } = options;
    const run = {
      ...(stdin === undefined ? {} : { stdin }),
      answers: prompts.answers,
      maxOutputBytes: OPERATION_OUTPUT_BYTES,
    };
    const result = options.inCwd
      ? await this.place.runInCwd(args, timeoutMs, run)
      : await this.place.run(args, timeoutMs, run);
    return { prompts, result };
  }

  /**
   * A fetch, pull or push failed on another machine. Git asks nobody there,
   * and why it failed is not read from its message: the person is told where
   * a login would have to be.
   */
  private hintAtLogin(machine: string): void {
    this.context.notifications.dispatch({
      header: `Git ran on ${machine}`,
      body: `If it needs a login, sign in on ${machine}.`,
      type: "info",
      source: "git",
    });
  }
}

/** Whether the run failed on a login the host rejected, and the person did not back out. */
function loginRejected({ prompts, result }: GitRun): boolean {
  if (!result || result.exitCode === 0 || prompts.refused()) return false;
  return prompts.rejectedFor() !== null;
}

/**
 * Git's own message without the progress it printed on the way (`--progress`
 * reports even without a terminal): the counters are noise in an error.
 */
function withoutProgress(stderr: string): string {
  return stderr
    .split(/\r\n|\r|\n/)
    .filter((line) => !PROGRESS_LINE.test(line))
    .join("\n")
    .trim();
}

const PROGRESS_LINE =
  /^(Enumerating|Counting|Compressing|Writing|Receiving|Resolving|Unpacking|Updating) (objects|deltas|files)/;

function firstLine(text: string): string | undefined {
  return text
    .split("\n")
    .find((line) => line.trim())
    ?.trim();
}

/** Whether git failed in the way the caller handles itself. */
function wasRefused(result: CommandRunnerResultContract | null, options: RunOptions): boolean {
  return !!result && result.exitCode !== 0 && options.refused?.(result) === true;
}

/** The full ref of what is checked out: the branch, or HEAD itself without one. */
export function headRef(branch: string | null): string {
  return branch === null ? "HEAD" : `refs/heads/${branch}`;
}
