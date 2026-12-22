import { Injectable, Signal, signal, WritableSignal } from "@angular/core";
import { CommandRunnerResultContract } from "@cogno/core/api/command-runner-port";
import { NotificationCenterPort } from "@cogno/core/api/notification-center-port";
import { GitProcessPromptService, GitRunPrompts } from "./git-process-prompt.service";
import { GitRemoteAccessService } from "./git-remote-access.service";
import { GitPlace, GitRepositoryService } from "./git-repository.service";
import { answerOf } from "./git-run";
import { localBranchOf } from "./model/git-branch-sort";
import { GitConflictSide } from "./model/git-conflict";
import { GitBranch, GitOperation, GitPullMode, GitRemoteBranch } from "./model/git-model";
import { GitConflictStages, isPushRejected } from "./model/git-parsers";
import {
  buildRewordImport,
  GitRawCommit,
  isSigned,
  parseRawCommits,
  REWORD_REF,
} from "./model/git-reword";

export type GitResetMode = "soft" | "mixed" | "hard";

/** Which version of a conflicted file to keep: the current side, the incoming one or their common base. */
export type GitConflictTake = GitConflictSide | "base";

/** The index stage that holds each version of a conflicted file. */
export const CONFLICT_STAGE = { base: 1, ours: 2, theirs: 3 } as const;

/**
 * What an operation ended in. `rejected` is a refusal the user may override by
 * forcing: a push that is not a fast-forward. It is not toasted; the caller
 * asks instead.
 */
export type GitOperationOutcome = "ok" | "failed" | "rejected";

/** A long-running operation in progress: which button spins, and what the toolbar may say. */
type GitBusy = {
  readonly kind: "pull" | "push" | "clone";
  readonly label: string;
};

/**
 * Timeouts are idle time (`CommandRunnerRequestContract`): git is ended when it
 * has been silent for this long. Network commands run with `--progress`, so a
 * transfer keeps itself alive however large; the quiet to allow for is a
 * credential helper waiting on a browser login, which prints nothing.
 */
const LOCAL_TIMEOUT_MS = 30_000;
const NETWORK_TIMEOUT_MS = 300_000;
/**
 * Of what a changing command prints, only its first lines are shown and a
 * short machine format is read. One that prints more (a commit of very many
 * files) has not failed for it.
 */
const OPERATION_OUTPUT_BYTES = 1_000_000;

/**
 * Git never gets a terminal here, so nothing may wait for an editor: `--continue`
 * keeps the prepared message (`core.editor=true` accepts it unchanged).
 */
const NO_EDITOR = ["-c", "core.editor=true"];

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

/** What `reword` writes anew, read before it so the person can be asked. */
export type GitRewrite = {
  /** The HEAD it was read for. */
  readonly head: string;
  /** The commit to reword and those after it, parents first; none when it is HEAD, which git amends. */
  readonly commits: ReadonlyArray<GitRawCommit>;
  /** Signatures, or other data git keeps with a commit, are lost. */
  readonly losesExtras: boolean;
  /** A remote has the commit already. */
  readonly pushed: boolean;
  /** Another local branch or a tag has the commit too, and keeps it as it was. */
  readonly keptElsewhere: boolean;
};

const REWORD_FAILED = "Update message failed";

function commitMessage(summary: string, description: string): string {
  return description.trim() ? `${summary.trim()}\n\n${description.trim()}` : summary.trim();
}

/** What the operations of every place share. */
type GitOperationsContext = {
  readonly repository: GitRepositoryService;
  readonly notifications: NotificationCenterPort;
  readonly prompts: GitProcessPromptService;
  readonly access: GitRemoteAccessService;
  readonly busy: WritableSignal<GitBusy | null>;
};

/**
 * Hands out the git commands that change a repository, always for the one
 * shown when they are asked for.
 */
@Injectable({ providedIn: "root" })
export class GitOperationsService {
  private readonly context: GitOperationsContext;
  /** The long-running operation in progress, for the toolbar. */
  readonly busy: Signal<GitBusy | null>;

  constructor(
    repository: GitRepositoryService,
    notifications: NotificationCenterPort,
    prompts: GitProcessPromptService,
    access: GitRemoteAccessService,
  ) {
    const busy = signal<GitBusy | null>(null);
    this.busy = busy.asReadonly();
    this.context = { repository, notifications, prompts, access, busy };
  }

  /**
   * The operations on the repository shown right now. An action asks once, at
   * its start, and takes every step with them: they stay with that repository
   * while dialogs are open, git runs and the focus moves on.
   */
  here(): GitOperations {
    return new GitOperations(this.context, this.context.repository.here());
  }
}

/**
 * Every git command that changes a repository, run where `place` says. Each
 * one reports a failure with git's own message and re-reads the repository
 * afterwards, whatever the outcome - a failed merge still leaves conflicts
 * behind.
 */
export class GitOperations {
  constructor(
    private readonly context: GitOperationsContext,
    readonly place: GitPlace,
  ) {}

  /** Whether the panel still shows the repository these operations are for. */
  isShown(): boolean {
    return this.place.key === this.context.repository.key();
  }

  // Working tree

  stage(paths: ReadonlyArray<string>): Promise<GitOperationOutcome> {
    return this.git(["add", "-A", "--", ...paths], "Stage failed");
  }

  unstage(paths: ReadonlyArray<string>): Promise<GitOperationOutcome> {
    // `reset` also works before the first commit, where `restore --staged` has no HEAD.
    return this.git(["reset", "-q", "--", ...paths], "Unstage failed");
  }

  stageAll(): Promise<GitOperationOutcome> {
    return this.git(["add", "-A"], "Stage all failed");
  }

  unstageAll(): Promise<GitOperationOutcome> {
    return this.git(["reset", "-q"], "Unstage all failed");
  }

  /** Throws away the unstaged changes of tracked files and deletes untracked ones. */
  async discard(
    tracked: ReadonlyArray<string>,
    untracked: ReadonlyArray<string>,
  ): Promise<GitOperationOutcome> {
    if (tracked.length > 0) {
      const outcome = await this.git(["restore", "--worktree", "--", ...tracked], "Discard failed");
      if (outcome !== "ok") return outcome;
    }
    if (untracked.length > 0) {
      return this.git(["clean", "-f", "-d", "--", ...untracked], "Discard failed");
    }
    return "ok";
  }

  /**
   * Apply a patch built from a hunk or chosen lines (git-patch.ts). `cached`
   * changes the index (stage, or with `reverse` unstage); without it the
   * working tree (discard, with `reverse`).
   */
  applyPatch(
    patch: string,
    options: { readonly cached: boolean; readonly reverse: boolean },
  ): Promise<GitOperationOutcome> {
    return this.git(
      [
        "apply",
        ...(options.cached ? ["--cached"] : []),
        ...(options.reverse ? ["--reverse"] : []),
        "--whitespace=nowarn",
        "--recount",
        "-",
      ],
      options.cached ? (options.reverse ? "Unstage failed" : "Stage failed") : "Discard failed",
      { stdin: patch },
    );
  }

  /**
   * Resolve a conflicted file as one side or the common base has it: that
   * version goes into the index in place of the conflict and is checked out.
   * A side that deleted the file (modify/delete) has no version; taking it
   * deletes the file.
   */
  async takeConflictSide(
    path: string,
    side: GitConflictTake,
    /** The stages, when the caller has read them already (to ask before a delete). */
    known?: GitConflictStages,
  ): Promise<GitOperationOutcome> {
    const stages = known ?? (await this.place.loadConflictStages(path));
    if (stages.size === 0) return this.notConflicted(path);
    const version = stages.get(CONFLICT_STAGE[side]);
    if (!version) return this.git(["rm", "-q", "--", path], "Resolve failed");
    return this.stageVersion(path, version.mode, version.blob);
  }

  /**
   * Resolve a conflicted file with `content`: written as git's blob through
   * the file's filters (line endings), staged in place of the conflict and
   * checked out, so the working tree holds the same text.
   */
  async resolveConflict(path: string, content: string): Promise<GitOperationOutcome> {
    const [stages, hashed] = await Promise.all([
      this.place.loadConflictStages(path),
      this.place.run(["hash-object", "-w", "--stdin", `--path=${path}`], LOCAL_TIMEOUT_MS, {
        stdin: content,
      }),
    ]);
    if (stages.size === 0) return this.notConflicted(path);
    if (!this.report(hashed, "Resolve failed") || !hashed) {
      await this.refresh();
      return "failed";
    }
    // Keep the file's mode (an executable stays executable).
    const mode = (stages.get(2) ?? stages.get(3) ?? stages.get(1))?.mode ?? "100644";
    return this.stageVersion(path, mode, hashed.stdout.trim());
  }

  /** Stage conflicted files as they are, in one run. */
  markResolved(paths: ReadonlyArray<string>): Promise<GitOperationOutcome> {
    return this.git(["add", "--", ...paths], "Mark resolved failed");
  }

  /**
   * Put a version into the index in place of the conflict and check it out;
   * the repository is re-read once, at the end.
   */
  private async stageVersion(
    path: string,
    mode: string,
    blob: string,
  ): Promise<GitOperationOutcome> {
    const staged = await this.place.run(
      ["update-index", "--cacheinfo", `${mode},${blob},${path}`],
      LOCAL_TIMEOUT_MS,
    );
    if (!this.report(staged, "Resolve failed")) {
      await this.refresh();
      return "failed";
    }
    return this.git(["checkout", "--", path], "Resolve failed");
  }

  /**
   * No versions at all: git could not say, or the file is no longer
   * conflicted. Nothing is written or deleted on a guess.
   */
  private async notConflicted(path: string): Promise<GitOperationOutcome> {
    this.toast("Resolve failed", `${path} is not conflicted (any more).`, "error");
    await this.refresh();
    return "failed";
  }

  /** `amend` replaces the last commit: its message, and its files with what is staged. */
  commit(summary: string, description: string, amend = false): Promise<GitOperationOutcome> {
    const message = commitMessage(summary, description);
    return amend
      ? this.git(["commit", "--amend", "-m", message], "Amend failed", { success: "Amended" })
      : this.git(["commit", "-m", message], "Commit failed", { success: "Committed" });
  }

  /**
   * What giving the commit `sha` another message takes: it and every commit
   * after it up to HEAD are written anew. Null, and said, when git cannot.
   */
  async readRewrite(sha: string): Promise<GitRewrite | null> {
    const head = this.place.head.sha;
    if (!head) return null;
    const [rewritten, remotes, locals] = await Promise.all([
      sha === head ? this.readAmended(head) : this.readCommitsFrom(sha, head),
      this.place.run(
        ["for-each-ref", "--count=1", `--contains=${sha}`, "--format=%(refname)", "refs/remotes"],
        LOCAL_TIMEOUT_MS,
      ),
      // The checked-out branch, marked with a star, moves along.
      this.place.run(
        [
          "for-each-ref",
          `--contains=${sha}`,
          "--format=%(HEAD)%(refname)",
          "refs/heads",
          "refs/tags",
        ],
        LOCAL_TIMEOUT_MS,
      ),
    ]);
    if (!rewritten || !this.report(remotes, REWORD_FAILED)) return null;
    if (!this.report(locals, REWORD_FAILED) || !locals) return null;
    return {
      head,
      ...rewritten,
      pushed: remotes?.stdout.trim() !== "",
      keptElsewhere: locals.stdout.split("\n").some((ref) => ref.trim() && !ref.startsWith("*")),
    };
  }

  /** What amending `head` loses: its signature, unless git is set up to sign it again. */
  private async readAmended(
    head: string,
  ): Promise<Pick<GitRewrite, "commits" | "losesExtras"> | null> {
    const [raw, signing] = await Promise.all([
      this.place.run(["cat-file", "commit", head], LOCAL_TIMEOUT_MS),
      this.place.run(["config", "--type=bool", "--get", "commit.gpgsign"], LOCAL_TIMEOUT_MS),
    ]);
    if (!this.report(raw, REWORD_FAILED) || !raw) return null;
    return {
      commits: [],
      losesExtras: isSigned(raw.stdout) && signing?.stdout.trim() !== "true",
    };
  }

  /** The commit `sha` and those after it up to `head`, parents first. Null, and said, when git cannot. */
  private async readCommitsFrom(
    sha: string,
    head: string,
  ): Promise<Pick<GitRewrite, "commits" | "losesExtras"> | null> {
    const after = await this.place.run(
      ["rev-list", "--ancestry-path", "--topo-order", "--reverse", `${sha}..${head}`],
      LOCAL_TIMEOUT_MS,
    );
    if (!this.report(after, REWORD_FAILED) || !after) return null;
    const raw = await this.place.run(["cat-file", "--batch"], LOCAL_TIMEOUT_MS, {
      stdin: `${sha}\n${after.stdout}`,
    });
    if (!this.report(raw, REWORD_FAILED) || !raw) return null;
    const commits = parseRawCommits(raw.stdout);
    if (!commits) {
      this.toast(REWORD_FAILED, "A commit that would be written anew is not UTF-8 text.", "error");
      return null;
    }
    return { commits, losesExtras: commits.some((commit) => commit.hasExtras) };
  }

  /**
   * Give the commit `rewrite` was read for another message; its new sha, or null
   * when it failed. Neither the working tree nor what is staged is touched.
   */
  async reword(rewrite: GitRewrite, summary: string, description: string): Promise<string | null> {
    const message = commitMessage(summary, description);
    if (rewrite.commits.length === 0) return this.amendMessage(rewrite.head, message);
    const imported = await this.place.run(["fast-import", "--quiet", "--force"], LOCAL_TIMEOUT_MS, {
      stdin: buildRewordImport(rewrite.commits, message),
    });
    if (!this.report(imported, REWORD_FAILED) || !imported) return null;
    const [reworded = "", head = ""] = imported.stdout.trim().split("\n");
    // Only from the HEAD that was read: a commit made meanwhile stays. The
    // helper ref goes with it, or by itself when HEAD could not move.
    const moved = await this.git(["update-ref", "-m", "reword", "--stdin"], REWORD_FAILED, {
      stdin: `update HEAD ${head} ${rewrite.head}\ndelete ${REWORD_REF}\n`,
    });
    if (moved === "ok") return reworded;
    await this.place.run(["update-ref", "-d", REWORD_REF], LOCAL_TIMEOUT_MS);
    return null;
  }

  /**
   * The last commit is git's own to amend, with its hooks and signing. `--only`
   * without paths leaves out what is staged; a commit may have no files.
   */
  private async amendMessage(head: string, message: string): Promise<string | null> {
    if ((await this.readHead()) !== head) {
      this.toast(REWORD_FAILED, "Another commit is checked out by now.", "error");
      await this.refresh();
      return null;
    }
    const amended = await this.git(
      ["commit", "--amend", "--only", "--allow-empty", "-m", message],
      REWORD_FAILED,
    );
    return amended === "ok" ? this.readHead() : null;
  }

  private async readHead(): Promise<string | null> {
    const head = await this.place.run(["rev-parse", "HEAD"], LOCAL_TIMEOUT_MS);
    return head && answerOf(head);
  }

  /** Put a file back the way it is in `ref`, in the working tree and the index. */
  restoreFile(ref: string, path: string): Promise<GitOperationOutcome> {
    return this.git(["checkout", ref, "--", path], "Restore failed");
  }

  // Branches and commits

  checkoutBranch(name: string): Promise<GitOperationOutcome> {
    return this.git(["switch", name], "Checkout failed");
  }

  /**
   * A local branch tracking the remote branch, or the existing one of that
   * name. When the existing one tracks it and is only behind, it is moved
   * forward to it.
   */
  async checkoutRemoteBranch(remoteBranch: GitRemoteBranch): Promise<GitOperationOutcome> {
    const local = localBranchOf(remoteBranch, this.place.refs);
    if (!local) return this.git(["switch", "--track", remoteBranch.name], "Checkout failed");
    if (local.name !== this.place.head.branch) {
      // Switch first: a refused checkout must leave the branch where it was.
      const switched = await this.git(["switch", local.name], "Checkout failed");
      if (switched !== "ok") return switched;
    }
    const behindOnly =
      local.upstream === remoteBranch.name && local.ahead === 0 && local.behind > 0;
    return behindOnly
      ? this.git(["merge", "--ff-only", remoteBranch.name], "Fast-forward failed")
      : "ok";
  }

  checkoutCommit(ref: string): Promise<GitOperationOutcome> {
    return this.git(["switch", "--detach", ref], "Checkout failed");
  }

  /** Create the branch at `startPoint` and check it out. */
  createBranch(name: string, startPoint: string): Promise<GitOperationOutcome> {
    return this.git(["switch", "-c", name, startPoint], "Create branch failed");
  }

  renameBranch(name: string, newName: string): Promise<GitOperationOutcome> {
    return this.git(["branch", "-m", name, newName], "Rename failed");
  }

  // Worktrees

  /**
   * A new worktree at `path` with `ref` checked out, or with the new branch
   * `newBranch` created at `ref`. A relative `path` is taken from the
   * repository root.
   */
  addWorktree(path: string, ref: string, newBranch?: string): Promise<GitOperationOutcome> {
    const branch = newBranch ? ["-b", newBranch] : [];
    return this.git(["worktree", "add", ...branch, "--", path, ref], "Create worktree failed");
  }

  /** `force` also removes one with changes, which are lost then. */
  removeWorktree(path: string, force: boolean): Promise<GitOperationOutcome> {
    const forced = force ? ["--force"] : [];
    return this.git(["worktree", "remove", ...forced, "--", path], "Remove worktree failed");
  }

  /** The folder of the worktree at `path`, in full as git names it; null without an answer. */
  async worktreeFolder(path: string): Promise<string | null> {
    const result = await this.place.run(
      ["-C", path, "rev-parse", "--show-toplevel"],
      LOCAL_TIMEOUT_MS,
    );
    return result && answerOf(result);
  }

  /** Whether the worktree has changes or untracked files that removing it would lose. */
  async worktreeHasChanges(path: string): Promise<boolean> {
    const result = await this.place.run(
      ["-C", path, "status", "--porcelain", "-z"],
      LOCAL_TIMEOUT_MS,
    );
    // Without an answer it counts as changed, so nothing is lost unasked.
    return result?.exitCode !== 0 || result.stdout.length > 0;
  }

  lockWorktree(path: string): Promise<GitOperationOutcome> {
    return this.git(["worktree", "lock", "--", path], "Lock worktree failed");
  }

  unlockWorktree(path: string): Promise<GitOperationOutcome> {
    return this.git(["worktree", "unlock", "--", path], "Unlock worktree failed");
  }

  /** Forgets worktrees whose folder is gone. */
  pruneWorktrees(): Promise<GitOperationOutcome> {
    return this.git(["worktree", "prune"], "Prune worktrees failed");
  }

  /**
   * The branches whose tip is neither in HEAD nor in their upstream: deleting
   * them may lose commits. An upstream in `goingUpstreams` is deleted along
   * with them and does not count. Asked before deleting, from a ref list and
   * exit codes; a branch git cannot answer for counts as unmerged.
   */
  async unmergedBranches(
    branches: ReadonlyArray<GitBranch>,
    goingUpstreams: ReadonlyArray<string> = [],
  ): Promise<ReadonlyArray<string>> {
    const merged = await this.place.run(
      ["for-each-ref", "--merged=HEAD", "--format=%(refname)", "refs/heads"],
      LOCAL_TIMEOUT_MS,
    );
    const inHead = new Set(merged?.exitCode === 0 ? merged.stdout.split("\n") : []);
    const kept = await Promise.all(
      branches.map(async (branch) => {
        if (inHead.has(`refs/heads/${branch.name}`)) return true;
        const upstream = branch.upstream;
        if (!upstream || branch.upstreamGone || goingUpstreams.includes(upstream)) return false;
        const inUpstream = await this.place.run(
          ["merge-base", "--is-ancestor", `refs/heads/${branch.name}`, upstream],
          LOCAL_TIMEOUT_MS,
        );
        return inUpstream?.exitCode === 0;
      }),
    );
    return branches.filter((_, index) => !kept[index]).map((branch) => branch.name);
  }

  /**
   * Deletes local branches in one run, merged or not, and returns the ones
   * still there, read back from the refs rather than from git's messages.
   */
  async deleteBranches(names: ReadonlyArray<string>): Promise<ReadonlyArray<string>> {
    const result = await this.place.run(["branch", "-D", ...names], LOCAL_TIMEOUT_MS);
    this.report(result, names.length === 1 ? "Delete branch failed" : "Delete branches failed");
    const listed = await this.place.run(
      ["for-each-ref", "--format=%(refname)", ...names.map((name) => `refs/heads/${name}`)],
      LOCAL_TIMEOUT_MS,
    );
    await this.refresh();
    // Without an answer nothing counts as deleted, so no remote branch goes with it.
    if (listed?.exitCode !== 0) return names;
    const existing = new Set(listed.stdout.split("\n"));
    return names.filter((name) => existing.has(`refs/heads/${name}`));
  }

  merge(ref: string): Promise<GitOperationOutcome> {
    return this.git(["merge", "--no-edit", ref], "Merge stopped", { success: `Merged ${ref}` });
  }

  rebase(onto: string): Promise<GitOperationOutcome> {
    return this.git([...NO_EDITOR, "rebase", onto], "Rebase stopped", {
      success: `Rebased onto ${onto}`,
    });
  }

  cherryPick(sha: string, isMerge: boolean): Promise<GitOperationOutcome> {
    return this.git(["cherry-pick", ...(isMerge ? ["-m", "1"] : []), sha], "Cherry pick stopped", {
      success: "Cherry picked",
    });
  }

  revert(sha: string, isMerge: boolean): Promise<GitOperationOutcome> {
    return this.git(
      ["revert", "--no-edit", ...(isMerge ? ["-m", "1"] : []), sha],
      "Revert stopped",
      {
        success: "Reverted",
      },
    );
  }

  reset(ref: string, mode: GitResetMode): Promise<GitOperationOutcome> {
    return this.git(["reset", `--${mode}`, ref], "Reset failed");
  }

  continueOperation(operation: GitOperation): Promise<GitOperationOutcome> {
    return this.git([...NO_EDITOR, operation, "--continue"], `Continue ${operation} failed`);
  }

  abortOperation(operation: GitOperation): Promise<GitOperationOutcome> {
    return this.git([operation, "--abort"], `Abort ${operation} failed`);
  }

  skipCommit(operation: GitOperation): Promise<GitOperationOutcome> {
    return this.git([...NO_EDITOR, operation, "--skip"], `Skip failed`);
  }

  // Tags

  createTag(name: string, ref: string, message: string): Promise<GitOperationOutcome> {
    return message.trim()
      ? this.git(["tag", "-a", name, "-m", message.trim(), ref], "Create tag failed")
      : this.git(["tag", name, ref], "Create tag failed");
  }

  deleteTag(name: string): Promise<GitOperationOutcome> {
    return this.git(["tag", "-d", name], "Delete tag failed");
  }

  pushTag(remote: string, name: string): Promise<GitOperationOutcome> {
    return this.network(
      ["push", remote, `refs/tags/${name}`],
      { kind: "push", label: `Pushing ${name}` },
      "Pushing failed",
      `Pushed ${name}`,
    );
  }

  deleteRemoteTag(remote: string, name: string): Promise<GitOperationOutcome> {
    return this.network(
      ["push", remote, "--delete", `refs/tags/${name}`],
      { kind: "push", label: `Deleting ${name}` },
      "Deleting failed",
      `Deleted ${name} from ${remote}`,
    );
  }

  // Stashes

  stash(message: string): Promise<GitOperationOutcome> {
    return this.git(
      ["stash", "push", "--include-untracked", ...(message.trim() ? ["-m", message.trim()] : [])],
      "Stash failed",
    );
  }

  applyStash(ref: string): Promise<GitOperationOutcome> {
    return this.git(["stash", "apply", ref], "Apply stash failed");
  }

  popStash(ref: string): Promise<GitOperationOutcome> {
    return this.git(["stash", "pop", ref], "Pop stash failed");
  }

  dropStash(ref: string): Promise<GitOperationOutcome> {
    return this.git(["stash", "drop", ref], "Delete stash failed");
  }

  // Remotes

  fetch(remote: string | null): Promise<GitOperationOutcome> {
    return this.network(
      ["fetch", "--progress", "--prune", ...(remote ? [remote] : ["--all"])],
      { kind: "pull", label: "Fetching" },
      "Fetching failed",
      remote ? `Fetched ${remote}` : "Fetched all remotes",
    );
  }

  pull(mode: GitPullMode): Promise<GitOperationOutcome> {
    if (mode === "fetch") return this.fetch(null);
    const flag = { merge: "--no-rebase", "ff-only": "--ff-only", rebase: "--rebase" }[mode];
    return this.network(
      [...NO_EDITOR, "pull", "--progress", "--prune", flag],
      { kind: "pull", label: "Pulling" },
      "Pulling failed",
      "Pulled",
    );
  }

  /**
   * Pull a branch that is not checked out: fetch its upstream straight into
   * it. Git only moves it forward and refuses when the two have diverged.
   */
  pullBranch(branch: string, upstream: GitRemoteBranch): Promise<GitOperationOutcome> {
    return this.network(
      [
        "fetch",
        "--progress",
        upstream.remote,
        `refs/heads/${upstream.shortName}:refs/heads/${branch}`,
      ],
      { kind: "pull", label: `Pulling ${branch}` },
      "Pulling failed",
      `Pulled ${branch}`,
    );
  }

  /**
   * Push `branch` to `remoteBranch` on `remote`. `setUpstream` makes the branch
   * track it from then on. `force` overwrites the remote branch only if it is
   * still where this repository last saw it (`--force-with-lease`).
   */
  push(
    branch: string,
    remote: string,
    remoteBranch: string,
    options: { readonly setUpstream: boolean; readonly force: boolean },
  ): Promise<GitOperationOutcome> {
    return this.network(
      [
        "push",
        "--progress",
        "--porcelain",
        ...(options.force ? ["--force-with-lease"] : []),
        ...(options.setUpstream ? ["-u"] : []),
        remote,
        `refs/heads/${branch}:refs/heads/${remoteBranch}`,
      ],
      { kind: "push", label: `Pushing ${branch}` },
      "Pushing failed",
      `Pushed ${branch}`,
      {
        machineOutput: true,
        ...(options.force ? {} : { refused: (result) => isPushRejected(result.stdout) }),
      },
    );
  }

  setUpstream(branch: string, upstream: string): Promise<GitOperationOutcome> {
    return this.git(["branch", `--set-upstream-to=${upstream}`, branch], "Set upstream failed");
  }

  deleteRemoteBranch(remoteBranch: GitRemoteBranch): Promise<GitOperationOutcome> {
    return this.network(
      ["push", "--progress", remoteBranch.remote, "--delete", remoteBranch.shortName],
      { kind: "push", label: `Deleting ${remoteBranch.name}` },
      "Deleting failed",
      `Deleted ${remoteBranch.name}`,
    );
  }

  /** Deletes several branches of one remote in a single push. */
  deleteRemoteBranches(
    remote: string,
    shortNames: ReadonlyArray<string>,
  ): Promise<GitOperationOutcome> {
    const count = shortNames.length === 1 ? shortNames[0] : `${shortNames.length} branches`;
    return this.network(
      ["push", "--progress", remote, "--delete", ...shortNames],
      { kind: "push", label: `Deleting ${count} on ${remote}` },
      "Deleting failed",
      `Deleted ${count} on ${remote}`,
    );
  }

  addRemote(name: string, url: string): Promise<GitOperationOutcome> {
    return this.git(["remote", "add", name, url], "Add remote failed");
  }

  removeRemote(name: string): Promise<GitOperationOutcome> {
    return this.git(["remote", "remove", name], "Remove remote failed");
  }

  // Repositories

  /**
   * Clone into `directory` inside `parent`; an empty `parent` is the bound
   * terminal's cwd, and either may be relative to it.
   */
  clone(url: string, parent: string, directory: string): Promise<GitOperationOutcome> {
    return this.withBusy({ kind: "clone", label: `Cloning ${url}` }, () =>
      this.git(
        [
          ...(parent.trim() ? ["-C", parent.trim()] : []),
          "clone",
          "--progress",
          url,
          ...(directory.trim() ? [directory.trim()] : []),
        ],
        "Clone failed",
        {
          network: true,
          success: "Cloned",
          inCwd: true,
        },
      ),
    );
  }

  /** Make the bound terminal's cwd a repository. */
  init(): Promise<GitOperationOutcome> {
    return this.git(["init"], "Init failed", { inCwd: true, success: "Repository initialized" });
  }

  private network(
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

  private async withBusy(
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

  private async git(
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

  /** Re-reads the repository after git changed it; one no longer shown is read when it is again. */
  private async refresh(): Promise<void> {
    if (this.isShown()) await this.context.repository.refresh();
  }

  /** Toast the outcome; false when git failed or did not run. `prompts` is the run's, when it could ask. */
  private report(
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
        result.exitCode === 124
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

  private toast(header: string, body: string, type: "error" | "success"): void {
    this.context.notifications.dispatch({ header, body, type, source: "git" });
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
