import { Injectable, Signal, signal } from "@angular/core";
import { NotificationCenterPort } from "@cogno/core/api/notification-center-port";
import { GitProcessPromptService } from "./git-process-prompt.service";
import { GitRemoteAccessService } from "./git-remote-access.service";
import { GitPlace, GitRepositoryService } from "./git-repository.service";
import { answerOf } from "./git-run";
import {
  GitBusy,
  GitOperationOutcome,
  GitRunner,
  GitRunnerContext,
  LOCAL_TIMEOUT_MS,
} from "./git-runner";
import { localBranchOf } from "./model/git-branch-sort";
import { GitConflictSide } from "./model/git-conflict";
import { GitBranch, GitOperation, GitPullMode, GitRemoteBranch } from "./model/git-model";
import { GitConflictStages, isPushRejected, joinCommitMessage } from "./model/git-parsers";

export type GitResetMode = "soft" | "mixed" | "hard";

/** Which version of a conflicted file to keep: the current side, the incoming one or their common base. */
export type GitConflictTake = GitConflictSide | "base";

/** The index stage that holds each version of a conflicted file. */
export const CONFLICT_STAGE = { base: 1, ours: 2, theirs: 3 } as const;

/**
 * Git never gets a terminal here, so nothing may wait for an editor: `--continue`
 * keeps the prepared message (`core.editor=true` accepts it unchanged).
 */
const NO_EDITOR = ["-c", "core.editor=true"];

/**
 * Hands out the git commands that change a repository, always for the one
 * shown when they are asked for.
 */
@Injectable({ providedIn: "root" })
export class GitOperationsService {
  private readonly context: GitRunnerContext;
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
    return new GitOperations(new GitRunner(this.context, this.context.repository.here()));
  }
}

/**
 * Every git command that changes a repository, run where the runner's place
 * says. Each one reports a failure with git's own message and re-reads the
 * repository afterwards, whatever the outcome - a failed merge still leaves
 * conflicts behind.
 */
export class GitOperations {
  readonly place: GitPlace;

  constructor(private readonly runner: GitRunner) {
    this.place = runner.place;
  }

  /** Whether the panel still shows the repository these operations are for. */
  isShown(): boolean {
    return this.runner.isShown();
  }

  // Working tree

  stage(paths: ReadonlyArray<string>): Promise<GitOperationOutcome> {
    return this.runner.git(["add", "-A", "--", ...paths], "Stage failed");
  }

  unstage(paths: ReadonlyArray<string>): Promise<GitOperationOutcome> {
    // `reset` also works before the first commit, where `restore --staged` has no HEAD.
    return this.runner.git(["reset", "-q", "--", ...paths], "Unstage failed");
  }

  stageAll(): Promise<GitOperationOutcome> {
    return this.runner.git(["add", "-A"], "Stage all failed");
  }

  unstageAll(): Promise<GitOperationOutcome> {
    return this.runner.git(["reset", "-q"], "Unstage all failed");
  }

  /** Throws away the unstaged changes of tracked files and deletes untracked ones. */
  async discard(
    tracked: ReadonlyArray<string>,
    untracked: ReadonlyArray<string>,
  ): Promise<GitOperationOutcome> {
    if (tracked.length > 0) {
      const outcome = await this.runner.git(
        ["restore", "--worktree", "--", ...tracked],
        "Discard failed",
      );
      if (outcome !== "ok") return outcome;
    }
    if (untracked.length > 0) {
      return this.runner.git(["clean", "-f", "-d", "--", ...untracked], "Discard failed");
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
    return this.runner.git(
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
    if (!version) return this.runner.git(["rm", "-q", "--", path], "Resolve failed");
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
    if (!this.runner.report(hashed, "Resolve failed") || !hashed) {
      await this.runner.refresh();
      return "failed";
    }
    // Keep the file's mode (an executable stays executable).
    const mode = (stages.get(2) ?? stages.get(3) ?? stages.get(1))?.mode ?? "100644";
    return this.stageVersion(path, mode, hashed.stdout.trim());
  }

  /** Stage conflicted files as they are, in one run. */
  markResolved(paths: ReadonlyArray<string>): Promise<GitOperationOutcome> {
    return this.runner.git(["add", "--", ...paths], "Mark resolved failed");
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
    if (!this.runner.report(staged, "Resolve failed")) {
      await this.runner.refresh();
      return "failed";
    }
    return this.runner.git(["checkout", "--", path], "Resolve failed");
  }

  /**
   * No versions at all: git could not say, or the file is no longer
   * conflicted. Nothing is written or deleted on a guess.
   */
  private async notConflicted(path: string): Promise<GitOperationOutcome> {
    this.runner.toast("Resolve failed", `${path} is not conflicted (any more).`, "error");
    await this.runner.refresh();
    return "failed";
  }

  /** `shownOnControl`: the button that started it says it is done, and no toast does. */
  commit(
    summary: string,
    description: string,
    shownOnControl = false,
  ): Promise<GitOperationOutcome> {
    const message = joinCommitMessage(summary, description);
    return this.runner.git(["commit", "-m", message], "Commit failed", {
      success: shownOnControl ? undefined : "Committed",
    });
  }

  /**
   * Replaces the last commit: its message, and its files with what is staged.
   * Only while that is still `head`, the commit the message was written for.
   */
  async amend(
    head: string,
    summary: string,
    description: string,
    shownOnControl = false,
  ): Promise<GitOperationOutcome> {
    const { branch } = this.place.head;
    const now = await this.place.run(
      ["rev-parse", "HEAD", "--symbolic-full-name", "HEAD"],
      LOCAL_TIMEOUT_MS,
    );
    const ref = branch === null ? "HEAD" : `refs/heads/${branch}`;
    if (!now || answerOf(now) !== `${head}\n${ref}`) {
      const reason = "Another commit or branch is checked out by now.";
      this.runner.toast("Amend failed", reason, "error");
      await this.runner.refresh();
      return "failed";
    }
    const message = joinCommitMessage(summary, description);
    return this.runner.git(["commit", "--amend", "-m", message], "Amend failed", {
      success: shownOnControl ? undefined : "Amended",
    });
  }

  /** Put a file back the way it is in `ref`, in the working tree and the index. */
  restoreFile(ref: string, path: string): Promise<GitOperationOutcome> {
    return this.runner.git(["checkout", ref, "--", path], "Restore failed");
  }

  // Branches and commits

  checkoutBranch(name: string): Promise<GitOperationOutcome> {
    return this.runner.git(["switch", name], "Checkout failed");
  }

  /**
   * A local branch tracking the remote branch, or the existing one of that
   * name. When the existing one tracks it and is only behind, it is moved
   * forward to it.
   */
  async checkoutRemoteBranch(remoteBranch: GitRemoteBranch): Promise<GitOperationOutcome> {
    const local = localBranchOf(remoteBranch, this.place.refs);
    if (!local) return this.runner.git(["switch", "--track", remoteBranch.name], "Checkout failed");
    if (local.name !== this.place.head.branch) {
      // Switch first: a refused checkout must leave the branch where it was.
      const switched = await this.runner.git(["switch", local.name], "Checkout failed");
      if (switched !== "ok") return switched;
    }
    const behindOnly =
      local.upstream === remoteBranch.name && local.ahead === 0 && local.behind > 0;
    return behindOnly
      ? this.runner.git(["merge", "--ff-only", remoteBranch.name], "Fast-forward failed")
      : "ok";
  }

  checkoutCommit(ref: string): Promise<GitOperationOutcome> {
    return this.runner.git(["switch", "--detach", ref], "Checkout failed");
  }

  /** Create the branch at `startPoint` and check it out. */
  createBranch(name: string, startPoint: string): Promise<GitOperationOutcome> {
    return this.runner.git(["switch", "-c", name, startPoint], "Create branch failed");
  }

  renameBranch(name: string, newName: string): Promise<GitOperationOutcome> {
    return this.runner.git(["branch", "-m", name, newName], "Rename failed");
  }

  // Worktrees

  /**
   * A new worktree at `path` with `ref` checked out, or with the new branch
   * `newBranch` created at `ref`. A relative `path` is taken from the
   * repository root.
   */
  addWorktree(path: string, ref: string, newBranch?: string): Promise<GitOperationOutcome> {
    const branch = newBranch ? ["-b", newBranch] : [];
    return this.runner.git(
      ["worktree", "add", ...branch, "--", path, ref],
      "Create worktree failed",
    );
  }

  /** `force` also removes one with changes, which are lost then. */
  removeWorktree(path: string, force: boolean): Promise<GitOperationOutcome> {
    const forced = force ? ["--force"] : [];
    return this.runner.git(["worktree", "remove", ...forced, "--", path], "Remove worktree failed");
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
    return this.runner.git(["worktree", "lock", "--", path], "Lock worktree failed");
  }

  unlockWorktree(path: string): Promise<GitOperationOutcome> {
    return this.runner.git(["worktree", "unlock", "--", path], "Unlock worktree failed");
  }

  /** Forgets worktrees whose folder is gone. */
  pruneWorktrees(): Promise<GitOperationOutcome> {
    return this.runner.git(["worktree", "prune"], "Prune worktrees failed");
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
    this.runner.report(
      result,
      names.length === 1 ? "Delete branch failed" : "Delete branches failed",
    );
    const listed = await this.place.run(
      ["for-each-ref", "--format=%(refname)", ...names.map((name) => `refs/heads/${name}`)],
      LOCAL_TIMEOUT_MS,
    );
    await this.runner.refresh();
    // Without an answer nothing counts as deleted, so no remote branch goes with it.
    if (listed?.exitCode !== 0) return names;
    const existing = new Set(listed.stdout.split("\n"));
    return names.filter((name) => existing.has(`refs/heads/${name}`));
  }

  merge(ref: string): Promise<GitOperationOutcome> {
    return this.runner.git(["merge", "--no-edit", ref], "Merge stopped", {
      success: `Merged ${ref}`,
    });
  }

  rebase(onto: string): Promise<GitOperationOutcome> {
    return this.runner.git([...NO_EDITOR, "rebase", onto], "Rebase stopped", {
      success: `Rebased onto ${onto}`,
    });
  }

  cherryPick(sha: string, isMerge: boolean): Promise<GitOperationOutcome> {
    return this.runner.git(
      ["cherry-pick", ...(isMerge ? ["-m", "1"] : []), sha],
      "Cherry pick stopped",
      {
        success: "Cherry picked",
      },
    );
  }

  revert(sha: string, isMerge: boolean): Promise<GitOperationOutcome> {
    return this.runner.git(
      ["revert", "--no-edit", ...(isMerge ? ["-m", "1"] : []), sha],
      "Revert stopped",
      {
        success: "Reverted",
      },
    );
  }

  reset(ref: string, mode: GitResetMode): Promise<GitOperationOutcome> {
    return this.runner.git(["reset", `--${mode}`, ref], "Reset failed");
  }

  continueOperation(operation: GitOperation): Promise<GitOperationOutcome> {
    return this.runner.git([...NO_EDITOR, operation, "--continue"], `Continue ${operation} failed`);
  }

  abortOperation(operation: GitOperation): Promise<GitOperationOutcome> {
    return this.runner.git([operation, "--abort"], `Abort ${operation} failed`);
  }

  skipCommit(operation: GitOperation): Promise<GitOperationOutcome> {
    return this.runner.git([...NO_EDITOR, operation, "--skip"], `Skip failed`);
  }

  // Tags

  createTag(name: string, ref: string, message: string): Promise<GitOperationOutcome> {
    return message.trim()
      ? this.runner.git(["tag", "-a", name, "-m", message.trim(), ref], "Create tag failed")
      : this.runner.git(["tag", name, ref], "Create tag failed");
  }

  deleteTag(name: string): Promise<GitOperationOutcome> {
    return this.runner.git(["tag", "-d", name], "Delete tag failed");
  }

  pushTag(remote: string, name: string): Promise<GitOperationOutcome> {
    return this.runner.network(
      ["push", remote, `refs/tags/${name}`],
      { kind: "push", label: `Pushing ${name}` },
      "Pushing failed",
      `Pushed ${name}`,
    );
  }

  deleteRemoteTag(remote: string, name: string): Promise<GitOperationOutcome> {
    return this.runner.network(
      ["push", remote, "--delete", `refs/tags/${name}`],
      { kind: "push", label: `Deleting ${name}` },
      "Deleting failed",
      `Deleted ${name} from ${remote}`,
    );
  }

  // Stashes

  stash(message: string): Promise<GitOperationOutcome> {
    return this.runner.git(
      ["stash", "push", "--include-untracked", ...(message.trim() ? ["-m", message.trim()] : [])],
      "Stash failed",
    );
  }

  applyStash(ref: string): Promise<GitOperationOutcome> {
    return this.runner.git(["stash", "apply", ref], "Apply stash failed");
  }

  popStash(ref: string): Promise<GitOperationOutcome> {
    return this.runner.git(["stash", "pop", ref], "Pop stash failed");
  }

  dropStash(ref: string): Promise<GitOperationOutcome> {
    return this.runner.git(["stash", "drop", ref], "Delete stash failed");
  }

  // Remotes

  /** `shownOnControl`: the button that started it says it is done, and no toast does. */
  fetch(remote: string | null, shownOnControl = false): Promise<GitOperationOutcome> {
    const success = remote ? `Fetched ${remote}` : "Fetched all remotes";
    return this.runner.network(
      ["fetch", "--progress", "--prune", ...(remote ? [remote] : ["--all"])],
      { kind: "pull", label: "Fetching" },
      "Fetching failed",
      shownOnControl ? undefined : success,
    );
  }

  /** `shownOnControl`: the button that started it says it is done, and no toast does. */
  pull(mode: GitPullMode, shownOnControl = false): Promise<GitOperationOutcome> {
    if (mode === "fetch") return this.fetch(null, shownOnControl);
    const flag = { merge: "--no-rebase", "ff-only": "--ff-only", rebase: "--rebase" }[mode];
    return this.runner.network(
      [...NO_EDITOR, "pull", "--progress", "--prune", flag],
      { kind: "pull", label: "Pulling" },
      "Pulling failed",
      shownOnControl ? undefined : "Pulled",
    );
  }

  /**
   * Pull a branch that is not checked out: fetch its upstream straight into
   * it. Git only moves it forward and refuses when the two have diverged.
   */
  pullBranch(branch: string, upstream: GitRemoteBranch): Promise<GitOperationOutcome> {
    return this.runner.network(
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
    options: {
      readonly setUpstream: boolean;
      readonly force: boolean;
      /** The button that started it says it is done, and no toast does. */
      readonly shownOnControl?: boolean;
    },
  ): Promise<GitOperationOutcome> {
    return this.runner.network(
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
      options.shownOnControl ? undefined : `Pushed ${branch}`,
      {
        machineOutput: true,
        ...(options.force ? {} : { refused: (result) => isPushRejected(result.stdout) }),
      },
    );
  }

  setUpstream(branch: string, upstream: string): Promise<GitOperationOutcome> {
    return this.runner.git(
      ["branch", `--set-upstream-to=${upstream}`, branch],
      "Set upstream failed",
    );
  }

  deleteRemoteBranch(remoteBranch: GitRemoteBranch): Promise<GitOperationOutcome> {
    return this.runner.network(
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
    return this.runner.network(
      ["push", "--progress", remote, "--delete", ...shortNames],
      { kind: "push", label: `Deleting ${count} on ${remote}` },
      "Deleting failed",
      `Deleted ${count} on ${remote}`,
    );
  }

  addRemote(name: string, url: string): Promise<GitOperationOutcome> {
    return this.runner.git(["remote", "add", name, url], "Add remote failed");
  }

  removeRemote(name: string): Promise<GitOperationOutcome> {
    return this.runner.git(["remote", "remove", name], "Remove remote failed");
  }

  // Repositories

  /**
   * Clone into `directory` inside `parent`; an empty `parent` is the bound
   * terminal's cwd, and either may be relative to it.
   */
  clone(url: string, parent: string, directory: string): Promise<GitOperationOutcome> {
    return this.runner.withBusy({ kind: "clone", label: `Cloning ${url}` }, () =>
      this.runner.git(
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
    return this.runner.git(["init"], "Init failed", {
      inCwd: true,
      success: "Repository initialized",
    });
  }
}
