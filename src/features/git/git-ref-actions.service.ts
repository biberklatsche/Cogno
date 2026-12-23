import { Injectable } from "@angular/core";
import { GitDialogs } from "./git-dialogs.service";
import { GitOperations, GitOperationsService } from "./git-operations.service";
import { GitRepositoryService } from "./git-repository.service";
import { GitOperationOutcome } from "./git-runner";
import { GitViewState } from "./git-view-state.service";
import { GitWorktreeActions } from "./git-worktree-actions.service";
import {
  ageReference,
  byRemote,
  formatAge,
  keptReason,
  remoteBranchesToDelete,
} from "./model/git-branch-cleanup";
import { localBranchOf, upstreamOf } from "./model/git-branch-sort";
import { GitBranch, GitRefLabel, GitRemote, GitRemoteBranch } from "./model/git-model";

/** What the user can do with branches, tags and remotes, asked for names and confirmation where needed. */
@Injectable({ providedIn: "root" })
export class GitRefActions {
  constructor(
    private readonly repository: GitRepositoryService,
    private readonly operations: GitOperationsService,
    private readonly view: GitViewState,
    private readonly dialogs: GitDialogs,
    private readonly worktrees: GitWorktreeActions,
  ) {}

  /** Open the name field in the commit's graph row, as GitKraken does. */
  beginBranch(sha: string | null): void {
    if (!sha) return;
    this.view.revealCommit(sha);
    this.view.newBranchAt.set(sha);
  }

  /** Create and check out the branch named in the graph row; an empty name just closes it. */
  finishBranch(name: string): void {
    const sha = this.view.newBranchAt();
    this.view.newBranchAt.set(null);
    if (!sha || !name.trim()) return;
    void this.operations.here().createBranch(name.trim(), sha);
  }

  /** Create and check out a branch at HEAD, its name asked for in a dialog; `name` is the suggestion. */
  async newBranch(name: string): Promise<void> {
    const git = this.operations.here();
    const result = await this.dialogs.prompt("Create branch", {
      fields: [{ key: "name", label: "Branch name", value: name, required: true }],
      confirmLabel: "Create branch",
    });
    // HEAD as it is now: it may have moved while the dialog was open.
    if (result) await git.createBranch(result.values["name"]?.trim() ?? "", "HEAD");
  }

  cancelBranch(): void {
    this.view.newBranchAt.set(null);
  }

  /**
   * Go to the branch a graph label stands for, as a double click does in
   * GitKraken. A tag is left alone.
   */
  goToLabel(label: GitRefLabel): void {
    if (label.kind === "branch") {
      void this.goToBranch(label);
    } else if (label.kind === "remote") {
      const remoteBranch = this.repository.refs().remoteBranches.find((b) => b.name === label.name);
      if (remoteBranch) void this.goToRemoteBranch(remoteBranch);
    }
  }

  /**
   * Go to a local branch: check it out here, or - git has a branch in one
   * worktree only - go to the worktree that has it checked out. The
   * branch checked out here is left alone.
   */
  async goToBranch(branch: { readonly name: string; readonly worktree?: string }): Promise<void> {
    if (branch.name === this.repository.head().branch) return;
    if (branch.worktree) this.worktrees.goToWorktree(branch.worktree);
    else await this.operations.here().checkoutBranch(branch.name);
  }

  /** Go to a remote branch through the local one tracking it. */
  async goToRemoteBranch(remoteBranch: GitRemoteBranch): Promise<void> {
    const worktree = this.worktreeOfLocal(remoteBranch);
    if (worktree) this.worktrees.goToWorktree(worktree);
    else await this.operations.here().checkoutRemoteBranch(remoteBranch);
  }

  /** The other worktree the local branch of `remoteBranch` is checked out in. */
  worktreeOfLocal(remoteBranch: GitRemoteBranch): string | undefined {
    return localBranchOf(remoteBranch, this.repository.refs())?.worktree;
  }

  /** Push the checked-out branch; publish it first if it has no upstream yet. */
  /** The toolbar's Push: true once the branch is pushed, which the button then says. */
  async pushCurrentBranch(): Promise<boolean> {
    const branch = this.repository.currentBranch();
    if (!branch) return false;
    return (await this.pushBranch(this.operations.here(), branch, true)) === "ok";
  }

  /** `shownOnControl`: the button that started it says it is done, and no toast does. */
  async pushBranch(
    git: GitOperations,
    branch: GitBranch,
    shownOnControl = false,
  ): Promise<GitOperationOutcome | "cancelled"> {
    let remote: string;
    let remoteBranch: string;
    let setUpstream = false;
    const upstream = upstreamOf(branch, git.place.refs);
    if (upstream && !branch.upstreamGone) {
      remote = upstream.remote;
      remoteBranch = upstream.shortName;
    } else {
      const { remotes } = git.place;
      if (remotes.length === 0) {
        await this.addRemote(git);
        return "cancelled";
      }
      const result = await this.dialogs.prompt(`Publish ${branch.name}`, {
        message: "The branch has no upstream yet. Push it to:",
        fields: [
          {
            key: "remote",
            label: "Remote",
            value: remotes.find((r) => r.name === "origin")?.name ?? remotes[0]?.name,
            required: true,
          },
          { key: "branch", label: "Remote branch", value: branch.name, required: true },
        ],
        confirmLabel: "Push",
      });
      if (!result) return "cancelled";
      remote = result.values["remote"] ?? "";
      remoteBranch = result.values["branch"] ?? "";
      setUpstream = true;
    }
    const outcome = await git.push(branch.name, remote, remoteBranch, {
      setUpstream,
      force: false,
      shownOnControl,
    });
    if (outcome !== "rejected") return outcome;
    const confirmed = await this.dialogs.confirm(
      `The remote has commits that ${branch.name} does not have. Force push and overwrite ${remote}/${remoteBranch}? It is only overwritten if nobody pushed since your last fetch.`,
      "Force push",
    );
    if (!confirmed) return "cancelled";
    return git.push(branch.name, remote, remoteBranch, {
      setUpstream,
      force: true,
      shownOnControl,
    });
  }

  async setUpstream(git: GitOperations, branch: GitBranch): Promise<void> {
    const remote = git.place.remotes[0]?.name ?? "origin";
    const result = await this.dialogs.prompt(`Set upstream of ${branch.name}`, {
      fields: [
        {
          key: "upstream",
          label: "Remote branch",
          value: branch.upstream ?? `${remote}/${branch.name}`,
          required: true,
        },
      ],
      confirmLabel: "Set upstream",
    });
    if (result) void git.setUpstream(branch.name, result.values["upstream"] ?? "");
  }

  async renameBranch(git: GitOperations, branch: GitBranch): Promise<void> {
    const result = await this.dialogs.prompt(`Rename ${branch.name}`, {
      fields: [{ key: "name", label: "New name", value: branch.name, required: true }],
      confirmLabel: "Rename",
    });
    const name = result?.values["name"];
    if (name && name !== branch.name) void git.renameBranch(branch.name, name);
  }

  async deleteBranch(git: GitOperations, branch: GitBranch): Promise<void> {
    const current = git.place.head.branch ?? "HEAD";
    const unmerged = await git.unmergedBranches([branch]);
    const confirmed =
      unmerged.length > 0
        ? await this.dialogs.confirm(
            this.unmergedMessage(unmerged, current, "Delete it anyway?"),
            "Delete anyway",
          )
        : await this.dialogs.confirm(`Delete the branch ${branch.name}?`, "Delete");
    if (confirmed) await git.deleteBranches([branch.name]);
  }

  /** Says what `unmergedBranches` found, and what deleting them costs. */
  private unmergedMessage(names: ReadonlyArray<string>, current: string, question: string): string {
    const one = names.length === 1;
    return `${names.join(", ")} ${one ? "has" : "have"} commits that are neither in ${current} nor in ${one ? "its" : "their"} upstream. ${question} Commits no other branch has are lost.`;
  }

  deleteRemoteBranch(git: GitOperations, remoteBranch: GitRemoteBranch): Promise<void> {
    return this.dialogs.confirmThen(
      `Delete ${remoteBranch.shortName} on ${remoteBranch.remote}?`,
      "Delete",
      () => git.deleteRemoteBranch(remoteBranch),
    );
  }

  /** Confirm which of the marked local branches to delete, then delete them. */
  async deleteLocalBranches(git: GitOperations, shown: ReadonlyArray<GitBranch>): Promise<void> {
    const { refs, head } = git.place;
    const reference = ageReference(refs);
    const result = await this.dialogs.chooseBranches({
      message: "Delete these local branches?",
      items: shown.map((branch) => ({
        name: branch.name,
        detail: [branch.upstreamGone ? "gone" : "", formatAge(branch.lastCommitAt, reference)]
          .filter(Boolean)
          .join(" · "),
        keptReason: keptReason(branch, refs, head),
      })),
      remoteOption: {
        label: "Also delete the remote branches they track",
        remoteBranchesFor: (names) =>
          remoteBranchesToDelete(names, refs, head).map((remoteBranch) => remoteBranch.name),
      },
    });
    if (!result) return;

    // Asked before deleting: git's own refusal would only come as a translated message.
    // An upstream deleted along with its branch keeps none of its commits.
    const chosen = shown.filter((branch) => result.names.includes(branch.name));
    const goingUpstreams = result.alsoRemote
      ? remoteBranchesToDelete(result.names, refs, head).map((remoteBranch) => remoteBranch.name)
      : [];
    const unmerged = await git.unmergedBranches(chosen, goingUpstreams);
    const names =
      unmerged.length > 0 &&
      !(await this.dialogs.confirm(
        this.unmergedMessage(
          unmerged,
          head.branch ?? "HEAD",
          "Delete them anyway? Otherwise only the others go.",
        ),
        "Delete anyway",
      ))
        ? result.names.filter((name) => !unmerged.includes(name))
        : result.names;
    if (names.length === 0) return;

    const remaining = await git.deleteBranches(names);
    if (!result.alsoRemote) return;

    const deleted = names.filter((name) => !remaining.includes(name));
    for (const [remote, shortNames] of byRemote(remoteBranchesToDelete(deleted, refs, head))) {
      await git.deleteRemoteBranches(remote, shortNames);
    }
  }

  /** Confirm which of the marked remote branches to delete, then delete them on their remotes. */
  async deleteRemoteBranches(
    git: GitOperations,
    shown: ReadonlyArray<GitRemoteBranch>,
  ): Promise<void> {
    const { refs, head } = git.place;
    const reference = ageReference(refs);
    const result = await this.dialogs.chooseBranches({
      message: "Delete these branches on the remote? They are gone for everyone who works with it.",
      items: shown.map((branch) => ({
        name: branch.name,
        detail: formatAge(branch.lastCommitAt, reference),
        keptReason: keptReason(branch, refs, head),
      })),
    });
    if (!result) return;

    const chosen = shown.filter((branch) => result.names.includes(branch.name));
    for (const [remote, names] of byRemote(chosen)) {
      await git.deleteRemoteBranches(remote, names);
    }
  }

  async addRemote(git: GitOperations = this.operations.here()): Promise<void> {
    const result = await this.dialogs.prompt("Add a remote", {
      fields: [
        {
          key: "name",
          label: "Name",
          value: git.place.remotes.length === 0 ? "origin" : "",
          required: true,
        },
        { key: "url", label: "URL", required: true },
      ],
      confirmLabel: "Add remote",
    });
    if (result) void git.addRemote(result.values["name"] ?? "", result.values["url"] ?? "");
  }

  removeRemote(git: GitOperations, remote: GitRemote): Promise<void> {
    return this.dialogs.confirmThen(`Remove the remote ${remote.name}?`, "Remove", () =>
      git.removeRemote(remote.name),
    );
  }

  async createTagAt(git: GitOperations, ref: string, label: string): Promise<void> {
    const result = await this.dialogs.prompt(`Create tag at ${label}`, {
      fields: [
        { key: "name", label: "Tag name", required: true },
        { key: "message", label: "Message (makes an annotated tag)" },
      ],
      confirmLabel: "Create tag",
    });
    if (result)
      void git.createTag(result.values["name"] ?? "", ref, result.values["message"] ?? "");
  }

  deleteTag(git: GitOperations, name: string): Promise<void> {
    return this.dialogs.confirmThen(`Delete tag ${name}?`, "Delete", () => git.deleteTag(name));
  }

  deleteRemoteTag(git: GitOperations, remote: string, name: string): Promise<void> {
    return this.dialogs.confirmThen(`Delete tag ${name} from ${remote}?`, "Delete", () =>
      git.deleteRemoteTag(remote, name),
    );
  }
}
