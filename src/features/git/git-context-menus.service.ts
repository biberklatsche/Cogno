import { Injectable } from "@angular/core";
import { ClipboardAccess } from "@cogno/platform";
import { ContextMenuItem, ContextMenuOverlayService } from "@cogno/shared/ui";
import { GitOperations, GitOperationsService, GitResetMode } from "./git-operations.service";
import { GitRefActions } from "./git-ref-actions.service";
import { GitRemoteAccessService } from "./git-remote-access.service";
import { GitRepositoryService } from "./git-repository.service";
import { GitUiActions } from "./git-ui-actions.service";
import { GitGraphColumn, GitViewState, GitWipFileGroup } from "./git-view-state.service";
import { GitWorktreeActions } from "./git-worktree-actions.service";
import { upstreamOf } from "./model/git-branch-sort";
import {
  GitBranch,
  GitCommit,
  GitFile,
  GitPullMode,
  GitRemote,
  GitRemoteBranch,
  GitStash,
  GitTag,
  GitWorktree,
} from "./model/git-model";
import { folderName } from "./model/git-parsers";
import { toggled } from "./model/toggled";

const RESET_MODES: ReadonlyArray<readonly [GitResetMode, string]> = [
  ["soft", "Soft - keep all changes"],
  ["mixed", "Mixed - keep working copy but reset index"],
  ["hard", "Hard - discard all changes"],
];

/** The menus of the git panel: what each offers. What an entry does is up to the actions. */
@Injectable({ providedIn: "root" })
export class GitContextMenus {
  constructor(
    private readonly repository: GitRepositoryService,
    private readonly operations: GitOperationsService,
    private readonly view: GitViewState,
    private readonly contextMenu: ContextMenuOverlayService,
    private readonly clipboard: ClipboardAccess,
    private readonly access: GitRemoteAccessService,
    private readonly worktrees: GitWorktreeActions,
    private readonly refs: GitRefActions,
    private readonly actions: GitUiActions,
  ) {}

  /** Choose what the Pull button does, and do it. */
  openPullMenu(event: MouseEvent): void {
    const git = this.operations.here();
    const choose = (mode: GitPullMode) => () => {
      this.view.pullMode.set(mode);
      return git.pull(mode);
    };
    const options: ReadonlyArray<readonly [GitPullMode, string]> = [
      ["fetch", "Fetch All"],
      ["merge", "Pull (fast-forward if possible)"],
      ["ff-only", "Pull (fast-forward only)"],
      ["rebase", "Pull (rebase)"],
    ];
    this.openMenu(
      event,
      options.map(([mode, label]) => ({
        ...item(label, choose(mode)),
        checked: this.view.pullMode() === mode,
      })),
    );
  }

  /** Column settings as GitKraken offers them on the graph header: tick what is shown. */
  openColumnMenu(event: MouseEvent): void {
    const columns: ReadonlyArray<readonly [GitGraphColumn, string]> = [
      ["refs", "Branch / Tag"],
      ["graph", "Graph"],
      ["author", "Author"],
      ["date", "Date / Time"],
      ["sha", "SHA"],
    ];
    const hidden = this.view.hiddenColumns();
    this.openMenu(event, [
      { label: "Columns", header: true },
      ...columns.map(
        ([column, label]): ContextMenuItem => ({
          label,
          toggle: true,
          toggled: !hidden.has(column),
          closeOnSelect: false,
          action: (item) => {
            this.view.hiddenColumns.update((current) => toggled(current, column));
            // The menu stays open; its switch mirrors the new state.
            if (item) item.toggled = !item.toggled;
          },
        }),
      ),
    ]);
  }

  openCommitMenu(event: MouseEvent, commit: GitCommit): void {
    const git = this.operations.here();
    const head = this.repository.head();
    const short = commit.sha.slice(0, 7);
    const isMerge = commit.parents.length > 1;
    const localBranches = this.repository
      .refs()
      .branches.filter((branch) => branch.sha === commit.sha && branch.name !== head.branch);
    this.openMenu(event, [
      ...localBranches.map((branch) =>
        branch.worktree
          ? this.goToWorktreeItem(branch.worktree)
          : item(`Checkout ${branch.name}`, () => git.checkoutBranch(branch.name)),
      ),
      item("Checkout this commit", () => git.checkoutCommit(commit.sha)),
      separator(),
      item("Create branch here", () => this.refs.beginBranch(commit.sha)),
      item("Create worktree here…", () => this.worktrees.createWorktree(git, commit.sha, "commit")),
      item("Create tag here", () => this.refs.createTagAt(git, commit.sha, short)),
      separator(),
      ...this.commitItems(git, commit.sha, isMerge),
      separator(),
      item("Copy commit sha", () => this.clipboard.writeText(commit.sha)),
      item("Copy commit message", () => this.copyCommitMessage(commit.sha)),
    ]);
  }

  openBranchMenu(event: MouseEvent, branch: GitBranch): void {
    const git = this.operations.here();
    const head = this.repository.head();
    const isHead = branch.name === head.branch;
    const current = head.branch ?? "HEAD";
    const upstream = upstreamOf(branch, this.repository.refs());
    this.openMenu(event, [
      isHead
        ? item("Pull", () => git.pull("merge"), !branch.upstream)
        : item(
            "Pull (fast-forward only)",
            () => upstream && git.pullBranch(branch.name, upstream),
            // Git refuses to fetch into a branch another worktree has checked out.
            !upstream || !!branch.worktree,
          ),
      item(branch.upstream ? `Push ${branch.name} to ${branch.upstream}` : "Push", () =>
        this.refs.pushBranch(git, branch),
      ),
      item("Set Upstream", () => this.refs.setUpstream(git, branch)),
      ...(isHead
        ? []
        : [
            separator(),
            item(`Merge ${branch.name} into ${current}`, () => git.merge(branch.name)),
            item(`Rebase ${current} onto ${branch.name}`, () => git.rebase(branch.name)),
            separator(),
            ...(branch.worktree
              ? [this.goToWorktreeItem(branch.worktree)]
              : [
                  item(`Checkout ${branch.name}`, () => git.checkoutBranch(branch.name)),
                  item(`Create worktree for ${branch.name}…`, () =>
                    this.worktrees.createWorktree(git, branch.name, "branch"),
                  ),
                ]),
          ]),
      separator(),
      item("Create branch here", () => this.refs.beginBranch(branch.sha)),
      ...this.commitItems(git, branch.sha, branch.tipIsMerge),
      separator(),
      item("Create tag here", () => this.refs.createTagAt(git, branch.name, branch.name)),
      separator(),
      item(`Rename ${branch.name}`, () => this.refs.renameBranch(git, branch)),
      item(
        `Delete ${branch.name}`,
        () => this.refs.deleteBranch(git, branch),
        isHead || !!branch.worktree,
      ),
      // A remote branch of the same name on the same commit shares this label in the graph.
      ...this.repository
        .refs()
        .remoteBranches.filter((r) => r.shortName === branch.name && r.sha === branch.sha)
        .map((remoteBranch) =>
          item(`Delete ${remoteBranch.name}`, () =>
            this.refs.deleteRemoteBranch(git, remoteBranch),
          ),
        ),
      separator(),
      item("Copy branch name", () => this.clipboard.writeText(branch.name)),
      item("Copy commit sha", () => this.clipboard.writeText(branch.sha)),
    ]);
  }

  /** The context menu of several marked local branches; `done` once its action ran. */
  openBranchesMenu(event: MouseEvent, branches: ReadonlyArray<GitBranch>, done: () => void): void {
    const git = this.operations.here();
    this.openMenu(event, [
      item(`Delete ${branches.length} branches`, () =>
        this.refs.deleteLocalBranches(git, branches).then(done),
      ),
    ]);
  }

  openRemoteBranchMenu(event: MouseEvent, remoteBranch: GitRemoteBranch): void {
    const git = this.operations.here();
    const current = this.repository.head().branch ?? "HEAD";
    const worktree = this.refs.worktreeOfLocal(remoteBranch);
    this.openMenu(event, [
      worktree
        ? this.goToWorktreeItem(worktree)
        : item(`Checkout ${remoteBranch.name}`, () => git.checkoutRemoteBranch(remoteBranch)),
      separator(),
      item(`Merge ${remoteBranch.name} into ${current}`, () => git.merge(remoteBranch.name)),
      item(`Rebase ${current} onto ${remoteBranch.name}`, () => git.rebase(remoteBranch.name)),
      separator(),
      item("Create branch here", () => this.refs.beginBranch(remoteBranch.sha)),
      item(`Delete ${remoteBranch.name}`, () => this.refs.deleteRemoteBranch(git, remoteBranch)),
      separator(),
      item("Copy branch name", () => this.clipboard.writeText(remoteBranch.name)),
    ]);
  }

  /** The context menu of several marked remote branches; `done` once its action ran. */
  openRemoteBranchesMenu(
    event: MouseEvent,
    remoteBranches: ReadonlyArray<GitRemoteBranch>,
    done: () => void,
  ): void {
    const git = this.operations.here();
    this.openMenu(event, [
      item(`Delete ${remoteBranches.length} branches`, () =>
        this.refs.deleteRemoteBranches(git, remoteBranches).then(done),
      ),
    ]);
  }

  openRemoteMenu(event: MouseEvent, remote: GitRemote): void {
    const git = this.operations.here();
    this.openMenu(event, [
      item(`Fetch ${remote.name}`, () => git.fetch(remote.name)),
      item("Copy remote URL", () => this.clipboard.writeText(remote.url)),
      item("Set up access…", () =>
        this.access.open(remote.url, git.place, {
          signIn: () => void git.fetch(remote.name),
        }),
      ),
      separator(),
      item(`Remove ${remote.name}`, () => this.refs.removeRemote(git, remote)),
    ]);
  }

  openTagMenu(event: MouseEvent, tag: GitTag): void {
    const git = this.operations.here();
    const remotes = this.repository.remotes();
    this.openMenu(event, [
      item(`Checkout the commit at ${tag.name}`, () => git.checkoutCommit(tag.name)),
      item("Create branch here", () => this.refs.beginBranch(tag.sha)),
      separator(),
      ...remotes.map((remote) =>
        item(`Push ${tag.name} to ${remote.name}`, () => git.pushTag(remote.name, tag.name)),
      ),
      item(`Delete ${tag.name} locally`, () => this.refs.deleteTag(git, tag.name)),
      ...remotes.map((remote) =>
        item(`Delete ${tag.name} from ${remote.name}`, () =>
          this.refs.deleteRemoteTag(git, remote.name, tag.name),
        ),
      ),
      separator(),
      item("Copy tag name", () => this.clipboard.writeText(tag.name)),
    ]);
  }

  openStashMenu(event: MouseEvent, stash: GitStash): void {
    const git = this.operations.here();
    this.openMenu(event, [
      item("Apply Stash", () => git.applyStash(stash.ref)),
      item("Pop Stash", () => git.popStash(stash.ref)),
      separator(),
      item("Delete Stash", () => this.actions.dropStash(git, stash)),
    ]);
  }

  openWorktreeMenu(event: MouseEvent, worktree: GitWorktree): void {
    const git = this.operations.here();
    const name = folderName(worktree.path);
    this.openMenu(event, [
      item(
        "Go to worktree",
        () => this.worktrees.goToWorktree(worktree.path),
        worktree.isCurrent || worktree.prunable || !this.worktrees.canGoToWorktree(worktree.path),
      ),
      item("Copy worktree path", () => this.clipboard.writeText(worktree.path)),
      ...(worktree.isMain
        ? []
        : [
            separator(),
            worktree.locked
              ? item(`Unlock ${name}`, () => git.unlockWorktree(worktree.path))
              : item(`Lock ${name}`, () => git.lockWorktree(worktree.path)),
            // Git keeps a locked worktree; the one shown here is in use.
            item(
              worktree.prunable ? `Forget ${name}…` : `Remove ${name}…`,
              () => this.worktrees.removeWorktree(git, worktree),
              worktree.isCurrent || worktree.locked,
            ),
          ]),
    ]);
  }

  openWipFileMenu(event: MouseEvent, file: GitFile, group: GitWipFileGroup): void {
    const git = this.operations.here();
    const items: ContextMenuItem[] =
      group === "conflicted"
        ? [
            item("Take current (ours)", () =>
              this.actions.takeConflictSide(git, file.path, "ours"),
            ),
            item("Take incoming (theirs)", () =>
              this.actions.takeConflictSide(git, file.path, "theirs"),
            ),
            item("Mark resolved", () => this.actions.markResolved([file.path], git)),
          ]
        : group === "staged"
          ? [item("Unstage", () => git.unstage([file.path]))]
          : [
              item("Stage", () => git.stage([file.path])),
              item("Discard changes", () => this.actions.discardFile(file, git)),
            ];
    this.openMenu(event, [
      ...items,
      separator(),
      item(
        "Open file",
        () => this.actions.openFile(file),
        file.status === "D" || !this.repository.onThisMachine,
      ),
      item("Copy file path", () => this.clipboard.writeText(file.path)),
    ]);
  }

  openCommitFileMenu(event: MouseEvent, file: GitFile, sha: string): void {
    const git = this.operations.here();
    this.openMenu(event, [
      item(
        "Restore file from this commit",
        () => this.actions.restoreFile(git, sha, file.path),
        file.status === "D",
      ),
      item("Open file", () => this.actions.openFile(file), !this.repository.onThisMachine),
      item("Copy file path", () => this.clipboard.writeText(file.path)),
    ]);
  }

  private goToWorktreeItem(path: string): ContextMenuItem {
    return item(
      `Go to worktree ${folderName(path)}`,
      () => this.worktrees.goToWorktree(path),
      !this.worktrees.canGoToWorktree(path),
    );
  }

  /** Cherry pick, revert and reset to a commit, for the commit and the branch menus. */
  private commitItems(git: GitOperations, sha: string, isMerge: boolean): ContextMenuItem[] {
    const head = this.repository.head();
    return [
      item("Cherry pick commit", () => git.cherryPick(sha, isMerge), sha === head.sha),
      item("Revert commit", () => git.revert(sha, isMerge)),
      ...(head.sha && sha !== head.sha ? this.resetItems(git, head.branch ?? "HEAD", sha) : []),
    ];
  }

  private resetItems(git: GitOperations, current: string, sha: string): ContextMenuItem[] {
    return [
      { label: `Reset ${current} to this commit`, header: true },
      ...RESET_MODES.map(([mode, label]) => item(label, () => this.actions.reset(git, sha, mode))),
    ];
  }

  private async copyCommitMessage(sha: string): Promise<void> {
    const message = await this.repository.loadCommitMessage(sha);
    if (message !== null) await this.clipboard.writeText(message);
  }

  private openMenu(event: MouseEvent, items: ContextMenuItem[]): void {
    event.preventDefault();
    event.stopPropagation();
    this.contextMenu.openAtPoint(event, { items: trimSeparators(items) });
  }
}

function item(label: string, action: () => unknown, disabled = false): ContextMenuItem {
  return { label, disabled, action: () => void action() };
}

function separator(): ContextMenuItem {
  return { separator: true };
}

/** No separator at the start or end, and never two in a row. */
function trimSeparators(items: ContextMenuItem[]): ContextMenuItem[] {
  const result: ContextMenuItem[] = [];
  for (const entry of items) {
    if (entry.separator && (result.length === 0 || result[result.length - 1]?.separator)) continue;
    result.push(entry);
  }
  while (result[result.length - 1]?.separator) result.pop();
  return result;
}
