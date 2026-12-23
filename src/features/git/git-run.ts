import { CommandRunnerResultContract } from "@cogno/core/api/command-runner-port";
import { SessionHandle } from "@cogno/core/api/session-api";
import { SessionRunRequest } from "@cogno/core/api/session-run";

/**
 * Why there is no repository to show. `repo_unreadable`: there is one, but
 * git refuses it (an owner mismatch git calls dubious, a broken .git); the
 * detail says why, and offering `git init` there would be wrong.
 * `timed_out`: git showed no output for `READ_TIMEOUT_MS` and was ended (a
 * slow network mount); git itself is fine.
 */
export type GitError =
  | "not_installed"
  | "no_repo"
  | "repo_unreadable"
  | "status_failed"
  | "timed_out"
  | "unavailable";

/** The exit code the command runner reports for a process it ended after the idle timeout. */
export const TIMEOUT_EXIT_CODE = 124;

/**
 * Idle time per read (`CommandRunnerRequestContract`). A status on a large
 * repository with a cold file cache is quiet for a long while before it
 * prints anything; ten seconds ended it on repositories that git itself
 * reads fine.
 */
export const READ_TIMEOUT_MS = 60_000;

/** What `runGit` needs of a session: the bound handle and a directory handle both have it. */
type GitSession = Pick<SessionHandle, "contextRevision" | "run">;

export type GitRunOptions = Pick<SessionRunRequest, "stdin" | "answers" | "maxOutputBytes">;

/** Stands in for git's message when its output did not fit. */
const CUT_MESSAGE = "Git printed more than Cogno can read at once, so it is not shown.";

/**
 * Run `git` in a session; null when the session rejects it. An output that
 * was cut counts as failed: read as if it were whole, it would hide branches,
 * files or commits. Who names `maxOutputBytes` wants no more than that and
 * looks at `truncated` itself.
 */
export async function runGit(
  session: GitSession,
  args: ReadonlyArray<string>,
  timeoutMs: number,
  options: GitRunOptions = {},
): Promise<CommandRunnerResultContract | null> {
  const outcome = await session.run({
    executable: "git",
    args: [...args],
    contextRevision: session.contextRevision,
    timeoutMs,
    ...options,
  });
  if (outcome.status !== "ran") return null;
  const { result } = outcome;
  if (!result.truncated || options.maxOutputBytes !== undefined) return result;
  return { ...result, stdout: "", stderr: CUT_MESSAGE, exitCode: result.exitCode || 1 };
}

/**
 * Exit 128 alone does not mean "not a repository": git uses it for every
 * fatal error, and only the message tells a missing repository from one git
 * will not touch (dubious ownership, a corrupt .git). Any other failure means
 * git itself did not run, or is too old for the options used here.
 */
export function classifyRootFailure(exitCode: number, stderr: string): GitError {
  if (exitCode === 0) return "no_repo";
  if (exitCode === TIMEOUT_EXIT_CODE) return "timed_out";
  if (exitCode !== 128) return "not_installed";
  return /not a git repository/i.test(stderr) ? "no_repo" : "repo_unreadable";
}

/** The one line git answered with; null when it had no answer. */
export function answerOf(result: CommandRunnerResultContract): string | null {
  return result.exitCode === 0 ? result.stdout.trim() || null : null;
}
