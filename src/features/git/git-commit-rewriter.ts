import { CommandRunnerResultContract } from "@cogno/core/api/command-runner-port";
import { answerOf } from "./git-run";
import { GitRunner, headRef, LOCAL_TIMEOUT_MS } from "./git-runner";
import { joinCommitMessage } from "./model/git-parsers";
import {
  buildRewordImport,
  GitRawCommit,
  importDateFormat,
  isSigned,
  parentsOf,
  parseRawCommits,
  REWORD_REF,
} from "./model/git-reword";

/** How the commit gets its message, and whether that loses signatures or other data git keeps with a commit. */
type GitRewritten = { readonly losesExtras: boolean } & (
  | { /** It is HEAD, which git amends. */ readonly kind: "amend" }
  | {
      readonly kind: "rewrite";
      /** The commit to reword and those after it, parents first. */
      readonly commits: ReadonlyArray<GitRawCommit>;
    }
);

/** What `reword` writes anew, read before it so the person can be asked. */
export type GitRewrite = GitRewritten & {
  /** The HEAD it was read for, and the branch checked out then; null when detached. */
  readonly head: string;
  readonly branch: string | null;
  /** A remote has the commit already. */
  readonly pushed: boolean;
  /** Another local branch or a tag has the commit too, and keeps it as it was. */
  readonly keptElsewhere: boolean;
};

const REWORD_FAILED = "Update message failed";

/** Gives a commit of the checked-out history another message. */
export class GitCommitRewriter {
  constructor(private readonly runner: GitRunner) {}

  /**
   * What giving the commit `sha` another message takes: it and every commit
   * after it up to HEAD are written anew. Null, and said, when git cannot.
   */
  async read(sha: string): Promise<GitRewrite | null> {
    const { sha: head, branch } = this.runner.place.head;
    if (!head) return null;
    const [rewritten, onRemotes, onLocals] = await Promise.all([
      sha === head ? this.readAmended(head) : this.readCommitsFrom(sha, head),
      this.runner.place.run(
        ["for-each-ref", "--count=1", `--contains=${sha}`, "--format=%(refname)", "refs/remotes"],
        LOCAL_TIMEOUT_MS,
      ),
      // The checked-out branch, marked with a star, moves along; one of two is another.
      this.runner.place.run(
        [
          "for-each-ref",
          "--count=2",
          `--contains=${sha}`,
          "--format=%(HEAD)%(refname)",
          "refs/heads",
          "refs/tags",
        ],
        LOCAL_TIMEOUT_MS,
      ),
    ]);
    // One after the other: what stops all of them is said once.
    if (!rewritten) return null;
    const remotes = this.outputOf(onRemotes);
    if (remotes === null) return null;
    const locals = this.outputOf(onLocals);
    if (locals === null) return null;
    return {
      head,
      branch,
      ...rewritten,
      pushed: remotes.trim() !== "",
      keptElsewhere: locals.split("\n").some((ref) => ref.trim() && !ref.startsWith("*")),
    };
  }

  /** What amending `head` loses: its signature, unless git is set up to sign it again. */
  private async readAmended(head: string): Promise<GitRewritten | null> {
    const [raw, signing] = await Promise.all([
      this.run(["cat-file", "commit", head]),
      this.runner.place.run(["config", "--type=bool", "--get", "commit.gpgsign"], LOCAL_TIMEOUT_MS),
    ]);
    if (raw === null) return null;
    if (!(await this.isComplete([{ sha: head, parents: parentsOf(raw) }]))) return null;
    return {
      kind: "amend",
      losesExtras: isSigned(raw) && signing?.stdout.trim() !== "true",
    };
  }

  /** The commit `sha` and those after it up to `head`, parents first. Null, and said, when git cannot. */
  private async readCommitsFrom(sha: string, head: string): Promise<GitRewritten | null> {
    const after = await this.run([
      "rev-list",
      "--ancestry-path",
      "--topo-order",
      "--reverse",
      `${sha}..${head}`,
    ]);
    if (after === null) return null;
    const raw = await this.run(["cat-file", "--batch"], `${sha}\n${after}`);
    if (raw === null) return null;
    const commits = parseRawCommits(raw);
    if (!commits) {
      this.runner.toast(
        REWORD_FAILED,
        "A commit that would be written anew is not UTF-8 text.",
        "error",
      );
      return null;
    }
    if (!(await this.isComplete(commits))) return null;
    return { kind: "rewrite", commits, losesExtras: commits.some((commit) => commit.hasExtras) };
  }

  /**
   * Whether git sees all parents of `commits`. Where a shallow clone ends it
   * does not, though the commit names them: written anew, it would lose them
   * or point at what is not there.
   */
  private async isComplete(
    commits: ReadonlyArray<Pick<GitRawCommit, "sha" | "parents">>,
  ): Promise<boolean> {
    const children = commits.filter((commit) => commit.parents.length > 0);
    if (children.length === 0) return true;
    const listed = await this.run(
      ["rev-list", "--no-walk=unsorted", "--parents", "--stdin"],
      children.map((commit) => `${commit.sha}\n`).join(""),
    );
    if (listed === null) return false;
    const seen = new Set(listed.split("\n"));
    if (children.every(({ sha, parents }) => seen.has([sha, ...parents].join(" ")))) return true;
    this.runner.toast(
      REWORD_FAILED,
      "The history of this shallow clone ends here. Fetch the full history first (git fetch --unshallow).",
      "error",
    );
    return false;
  }

  /**
   * Give the commit `rewrite` was read for another message; its new sha, or null
   * when it failed. Neither the working tree nor what is staged is touched.
   */
  async reword(rewrite: GitRewrite, summary: string, description: string): Promise<string | null> {
    const message = joinCommitMessage(summary, description);
    const { head: from, branch } = rewrite;
    if (!(await this.runner.isCheckedOut(from, branch, REWORD_FAILED))) return null;
    if (rewrite.kind === "amend") return this.amendMessage(message);
    const imported = await this.run(
      ["fast-import", "--quiet", "--force", `--date-format=${importDateFormat(rewrite.commits)}`],
      buildRewordImport(rewrite.commits, message),
    );
    if (imported === null) return null;
    const [reworded = "", head = ""] = imported.trim().split("\n");
    // The branch by its name, and only from the commit that was read: another
    // one checked out or a commit made meanwhile stays. The helper ref goes
    // with it, or by itself when the branch could not move.
    const moved = await this.runner.git(["update-ref", "-m", "reword", "--stdin"], REWORD_FAILED, {
      stdin: `update ${headRef(branch)} ${head} ${from}\ndelete ${REWORD_REF}\n`,
    });
    if (moved === "ok") return reworded;
    await this.runner.place.run(["update-ref", "-d", REWORD_REF], LOCAL_TIMEOUT_MS);
    return null;
  }

  /**
   * The last commit is git's own to amend, with its hooks and signing. `--only`
   * without paths leaves out what is staged; a commit may have no files.
   */
  private async amendMessage(message: string): Promise<string | null> {
    const amended = await this.runner.git(
      ["commit", "--amend", "--only", "--allow-empty", "-m", message],
      REWORD_FAILED,
    );
    return amended === "ok" ? this.readHead() : null;
  }

  private async readHead(): Promise<string | null> {
    const head = await this.runner.place.run(["rev-parse", "HEAD"], LOCAL_TIMEOUT_MS);
    return head && answerOf(head);
  }

  private async run(args: ReadonlyArray<string>, stdin?: string): Promise<string | null> {
    const options = stdin === undefined ? {} : { stdin };
    return this.outputOf(await this.runner.place.run(args, LOCAL_TIMEOUT_MS, options));
  }

  /** What git printed; null, and said, when it failed. */
  private outputOf(result: CommandRunnerResultContract | null): string | null {
    return this.runner.report(result, REWORD_FAILED) && result ? result.stdout : null;
  }
}
