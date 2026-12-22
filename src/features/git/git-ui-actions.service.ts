import { Injectable } from "@angular/core";
import { NotificationCenterPort } from "@cogno/core/api/notification-center-port";
import { TerminalNavigator } from "@cogno/core/api/terminal-navigator-port";
import { ClipboardAccess, FolderPicker, Opener } from "@cogno/platform";
import { isRemoteShellContext, isWslShellContext } from "@cogno/shared/domain";
import {
  ConfirmDialogComponent,
  ConfirmDialogData,
  ContextMenuItem,
  ContextMenuOverlayService,
  DialogService,
} from "@cogno/shared/ui";
import { GitCommitDraft } from "./git-commit-draft.service";
import { GitDiffService, GitDiffSource } from "./git-diff.service";
import {
  CONFLICT_STAGE,
  GitOperationOutcome,
  GitOperations,
  GitOperationsService,
  GitResetMode,
  GitRewrite,
} from "./git-operations.service";
import { GitRemoteAccessService } from "./git-remote-access.service";
import { GitRepositoriesOverviewService } from "./git-repositories-overview.service";
import { GitRepositoryService } from "./git-repository.service";
import { GitGraphColumn, GitViewState, GitWipFileGroup } from "./git-view-state.service";
import {
  ageReference,
  byRemote,
  keptReason,
  remoteBranchesToDelete,
} from "./model/git-branch-cleanup";
import { localBranchOf, upstreamOf } from "./model/git-branch-sort";
import { GitConflictSide } from "./model/git-conflict";
import {
  GitBranch,
  GitCommit,
  GitFile,
  GitPullMode,
  GitRefLabel,
  GitRemote,
  GitRemoteBranch,
  GitStash,
  GitTag,
  GitWorktree,
} from "./model/git-model";
import { cloneDirectoryName, folderName } from "./model/git-parsers";
import { buildHunkPatch, GitHunk, GitPatch } from "./model/git-patch";
import {
  GitDeleteBranchesDialogComponent,
  GitDeleteBranchesDialogData,
  GitDeleteBranchesResult,
} from "./ui/git-delete-branches-dialog.component";
import { formatAge, toggled } from "./ui/git-format";
import {
  GitPromptDialogComponent,
  GitPromptDialogData,
  GitPromptResult,
} from "./ui/git-prompt-dialog.component";

const RESET_MODES: ReadonlyArray<readonly [GitResetMode, string]> = [
  ["soft", "Soft - keep all changes"],
  ["mixed", "Mixed - keep working copy but reset index"],
  ["hard", "Hard - discard all changes"],
];

/**
 * What the user can do in the panel, as the toolbar, the context menus and
 * the buttons offer it: asks for names and confirmation where needed and
 * hands the git work to `GitOperationsService`.
 */
@Injectable({ providedIn: "root" })
export class GitUiActions {
  constructor(
    private readonly repository: GitRepositoryService,
    private readonly operations: GitOperationsService,
    private readonly view: GitViewState,
    private readonly dialogs: DialogService,
    private readonly contextMenu: ContextMenuOverlayService,
    private readonly clipboard: ClipboardAccess,
    private readonly opener: Opener,
    private readonly access: GitRemoteAccessService,
    private readonly folders: FolderPicker,
    private readonly diffs: GitDiffService,
    private readonly navigator: TerminalNavigator,
    private readonly overview: GitRepositoriesOverviewService,
    private readonly draft: GitCommitDraft,
    private readonly notifications: NotificationCenterPort,
  ) {}

  // Several branches

  /** The context menu of several marked local branches; `done` once its action ran. */
  openBranchesMenu(event: MouseEvent, branches: ReadonlyArray<GitBranch>, done: () => void): void {
    const git = this.operations.here();
    this.openMenu(event, [
      item(`Delete ${branches.length} branches`, () =>
        this.deleteLocalBranches(git, branches).then(done),
      ),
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
        this.deleteRemoteBranches(git, remoteBranches).then(done),
      ),
    ]);
  }

  // Toolbar

  pull(): void {
    void this.operations.here().pull(this.view.pullMode());
  }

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

  /** Push the checked-out branch; publish it first if it has no upstream yet. */
  async pushCurrentBranch(): Promise<void> {
    const branch = this.repository.currentBranch();
    if (branch) await this.pushBranch(this.operations.here(), branch);
  }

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
    const result = await this.prompt("Create branch", {
      fields: [{ key: "name", label: "Branch name", value: name, required: true }],
      confirmLabel: "Create branch",
    });
    // HEAD as it is now: it may have moved while the dialog was open.
    if (result) await git.createBranch(result.values["name"]?.trim() ?? "", "HEAD");
  }

  cancelBranch(): void {
    this.view.newBranchAt.set(null);
  }

  /** Stash all changes, named after the commit summary as in GitKraken; a used name leaves the form. */
  async stash(): Promise<void> {
    const git = this.operations.here();
    const name = this.draft.stashName();
    const outcome = await git.stash(name);
    if (outcome === "ok" && name) this.draft.used(git.place.key);
  }

  popLatestStash(): void {
    const latest = this.repository.stashes()[0];
    if (latest) void this.operations.here().popStash(latest.ref);
  }

  async clone(): Promise<void> {
    const git = this.operations.here();
    const session = this.repository.currentSession();
    // The picker names a folder of this machine, which a WSL shell cannot use
    // as it is and a shell on another machine not at all.
    const canBrowse = !!session && !isWslShellContext(session.shellContext) && this.onThisMachine;
    await this.prompt("Clone a repository", {
      fields: [
        {
          key: "url",
          label: "URL",
          placeholder: "https://github.com/user/repo.git",
          required: true,
        },
        {
          key: "parent",
          label: "Where to clone to",
          value: session ? session.fs.displayPath(session.cwd) : "",
          ...(canBrowse
            ? {
                browse: async (current: string) => {
                  const picked = await this.folders.pick(current || undefined);
                  return picked === null ? null : session.fs.displayPath(picked);
                },
              }
            : {}),
        },
        { key: "directory", label: "Folder name" },
      ],
      confirmLabel: "Clone",
      derive: (key, values): Record<string, string> =>
        key === "url" ? { directory: cloneDirectoryName(values["url"] ?? "") } : {},
      // The dialog stays open while git clones and closes once the repository is there.
      submit: {
        run: async ({ url = "", parent = "", directory = "" }) =>
          (await git.clone(url, parent, directory)) === "ok",
        label: () => this.operations.busy()?.label ?? "",
      },
    });
  }

  init(): void {
    void this.operations.here().init();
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

  // Double clicks: go to a branch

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
    if (branch.worktree) this.goToWorktree(branch.worktree);
    else await this.operations.here().checkoutBranch(branch.name);
  }

  /** Go to a remote branch through the local one tracking it. */
  async goToRemoteBranch(remoteBranch: GitRemoteBranch): Promise<void> {
    const worktree = this.worktreeOfLocal(remoteBranch);
    if (worktree) this.goToWorktree(worktree);
    else await this.operations.here().checkoutRemoteBranch(remoteBranch);
  }

  // Commit messages

  /**
   * Give a commit of the checked-out history another message, and select it
   * under its new sha. Asks first where that costs something. False when the
   * message is as it was.
   */
  async reword(sha: string, summary: string, description: string): Promise<boolean> {
    const git = this.operations.here();
    const rewrite = await git.readRewrite(sha);
    if (!rewrite) return false;
    const costs = rewordCosts(rewrite);
    if (costs && !(await this.confirm(costs, "Update message"))) return false;
    const reworded = await git.reword(rewrite, summary, description);
    if (!reworded) return false;
    const selection = this.view.selection();
    if (git.isShown() && selection.kind === "commit" && selection.sha === sha) {
      this.view.revealCommit(reworded);
    }
    return true;
  }

  // Context menus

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
      item("Create branch here", () => this.beginBranch(commit.sha)),
      item("Create worktree here…", () => this.createWorktree(git, commit.sha, "commit")),
      item("Create tag here", () => this.createTagAt(git, commit.sha, short)),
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
        this.pushBranch(git, branch),
      ),
      item("Set Upstream", () => this.setUpstream(git, branch)),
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
                    this.createWorktree(git, branch.name, "branch"),
                  ),
                ]),
          ]),
      separator(),
      item("Create branch here", () => this.beginBranch(branch.sha)),
      ...this.commitItems(git, branch.sha, branch.tipIsMerge),
      separator(),
      item("Create tag here", () => this.createTagAt(git, branch.name, branch.name)),
      separator(),
      item(`Rename ${branch.name}`, () => this.renameBranch(git, branch)),
      item(
        `Delete ${branch.name}`,
        () => this.deleteBranch(git, branch),
        isHead || !!branch.worktree,
      ),
      // A remote branch of the same name on the same commit shares this label in the graph.
      ...this.repository
        .refs()
        .remoteBranches.filter((r) => r.shortName === branch.name && r.sha === branch.sha)
        .map((remoteBranch) =>
          item(`Delete ${remoteBranch.name}`, () => this.deleteRemoteBranch(git, remoteBranch)),
        ),
      separator(),
      item("Copy branch name", () => this.clipboard.writeText(branch.name)),
      item("Copy commit sha", () => this.clipboard.writeText(branch.sha)),
    ]);
  }

  openRemoteBranchMenu(event: MouseEvent, remoteBranch: GitRemoteBranch): void {
    const git = this.operations.here();
    const current = this.repository.head().branch ?? "HEAD";
    const worktree = this.worktreeOfLocal(remoteBranch);
    this.openMenu(event, [
      worktree
        ? this.goToWorktreeItem(worktree)
        : item(`Checkout ${remoteBranch.name}`, () => git.checkoutRemoteBranch(remoteBranch)),
      separator(),
      item(`Merge ${remoteBranch.name} into ${current}`, () => git.merge(remoteBranch.name)),
      item(`Rebase ${current} onto ${remoteBranch.name}`, () => git.rebase(remoteBranch.name)),
      separator(),
      item("Create branch here", () => this.beginBranch(remoteBranch.sha)),
      item(`Delete ${remoteBranch.name}`, () => this.deleteRemoteBranch(git, remoteBranch)),
      separator(),
      item("Copy branch name", () => this.clipboard.writeText(remoteBranch.name)),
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
      item(`Remove ${remote.name}`, () => this.removeRemote(git, remote)),
    ]);
  }

  openTagMenu(event: MouseEvent, tag: GitTag): void {
    const git = this.operations.here();
    const remotes = this.repository.remotes();
    this.openMenu(event, [
      item(`Checkout the commit at ${tag.name}`, () => git.checkoutCommit(tag.name)),
      item("Create branch here", () => this.beginBranch(tag.sha)),
      separator(),
      ...remotes.map((remote) =>
        item(`Push ${tag.name} to ${remote.name}`, () => git.pushTag(remote.name, tag.name)),
      ),
      item(`Delete ${tag.name} locally`, () =>
        this.confirmThen(`Delete tag ${tag.name}?`, "Delete", () => git.deleteTag(tag.name)),
      ),
      ...remotes.map((remote) =>
        item(`Delete ${tag.name} from ${remote.name}`, () =>
          this.confirmThen(`Delete tag ${tag.name} from ${remote.name}?`, "Delete", () =>
            git.deleteRemoteTag(remote.name, tag.name),
          ),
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
      item("Delete Stash", () =>
        this.confirmThen(`Delete ${stash.ref} (${stash.message})?`, "Delete", () =>
          git.dropStash(stash.ref),
        ),
      ),
    ]);
  }

  openWorktreeMenu(event: MouseEvent, worktree: GitWorktree): void {
    const git = this.operations.here();
    const name = folderName(worktree.path);
    this.openMenu(event, [
      item(
        "Go to worktree",
        () => this.goToWorktree(worktree.path),
        worktree.isCurrent || worktree.prunable || !this.canGoToWorktree(worktree.path),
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
              () => this.removeWorktree(git, worktree),
              worktree.isCurrent || worktree.locked,
            ),
          ]),
    ]);
  }

  /**
   * Goes to the worktree: to a terminal that already stands in it, or else to
   * a new tab there, with the shell of the terminal the panel shows. A new tab
   * is always on this machine, so on another one there has to be a terminal.
   */
  goToWorktree(path: string): void {
    const terminalId = this.repository.currentSession()?.identity.terminalId;
    if (!terminalId) return;
    const { onThisMachine } = this;
    this.overview
      .terminalIn(path, terminalId)
      .then((open) => {
        if (open) return this.navigator.showTerminal(open);
        if (onThisMachine) return this.navigator.openTabAt(path, terminalId);
        return this.notifications.dispatch({
          header: `No terminal is open in ${folderName(path)}`,
          body: "The worktree is on another machine. Open a terminal there first.",
          type: "info",
          source: "git",
        });
      })
      .catch((error: unknown) => {
        console.error("[git] Failed to go to the worktree:", error);
      });
  }

  /**
   * Ask where to put a new worktree for `ref`, create it and offer a tab in
   * it. A local branch is checked out there as it is; a commit gets a new
   * branch, or a detached HEAD when none is named.
   */
  private async createWorktree(
    git: GitOperations,
    ref: string,
    kind: "branch" | "commit",
  ): Promise<void> {
    const { root } = git.place;
    if (!root) return;
    const label = kind === "commit" ? ref.slice(0, 7) : ref;
    const suggested = `../${folderName(root)}-${label.replace(/[\\/\s]+/g, "-")}`;
    const result = await this.prompt(`Create worktree for ${label}`, {
      message: "A relative folder is taken from the repository root.",
      fields: [
        { key: "path", label: "Folder", value: suggested, required: true },
        ...(kind === "commit"
          ? [{ key: "branch", label: "New branch (empty for a detached HEAD)" }]
          : []),
      ],
      confirmLabel: "Create worktree",
    });
    if (!result) return;
    const newBranch = result.values["branch"]?.trim() || undefined;
    const path = result.values["path"]?.trim() ?? "";
    const outcome = await git.addWorktree(path, ref, newBranch);
    // Whoever moved on to another repository meanwhile wants no tab in this one.
    if (outcome !== "ok" || !git.isShown()) return;
    const created = await git.worktreeFolder(path);
    if (!created || !this.canGoToWorktree(created)) return;
    if (await this.confirm(`Open a tab in ${created}?`, "Open tab")) {
      this.goToWorktree(created);
    }
  }

  private async removeWorktree(git: GitOperations, worktree: GitWorktree): Promise<void> {
    const name = folderName(worktree.path);
    if (worktree.prunable) {
      // Its folder is gone already: nothing to lose, git only forgets it.
      await this.confirmThen(`The folder of ${name} is gone. Forget the worktree?`, "Forget", () =>
        git.removeWorktree(worktree.path, false),
      );
      return;
    }
    const changed = await git.worktreeHasChanges(worktree.path);
    const confirmed = changed
      ? await this.confirm(
          `${name} has changes or untracked files. Remove it anyway? They are lost with its folder.`,
          "Remove anyway",
        )
      : await this.confirm(`Remove the worktree ${name}? Its folder is deleted.`, "Remove");
    if (confirmed) await git.removeWorktree(worktree.path, changed);
  }

  private goToWorktreeItem(path: string): ContextMenuItem {
    return item(
      `Go to worktree ${folderName(path)}`,
      () => this.goToWorktree(path),
      !this.canGoToWorktree(path),
    );
  }

  /** Whether there is a terminal in the worktree, or a tab can be opened in it. */
  private canGoToWorktree(path: string): boolean {
    if (this.onThisMachine) return true;
    const terminalId = this.repository.currentSession()?.identity.terminalId;
    return terminalId !== undefined && this.overview.knownIn(path, terminalId) !== undefined;
  }

  /** The other worktree the local branch of `remoteBranch` is checked out in. */
  private worktreeOfLocal(remoteBranch: GitRemoteBranch): string | undefined {
    return localBranchOf(remoteBranch, this.repository.refs())?.worktree;
  }

  openWipFileMenu(event: MouseEvent, file: GitFile, group: GitWipFileGroup): void {
    const git = this.operations.here();
    const items: ContextMenuItem[] =
      group === "conflicted"
        ? [
            item("Take current (ours)", () => this.takeConflictSide(git, file.path, "ours")),
            item("Take incoming (theirs)", () => this.takeConflictSide(git, file.path, "theirs")),
            item("Mark resolved", () => this.markResolved([file.path], git)),
          ]
        : group === "staged"
          ? [item("Unstage", () => git.unstage([file.path]))]
          : [
              item("Stage", () => git.stage([file.path])),
              item("Discard changes", () => this.discardFile(file, git)),
            ];
    this.openMenu(event, [
      ...items,
      separator(),
      item("Open file", () => this.openFile(file), file.status === "D" || !this.onThisMachine),
      item("Copy file path", () => this.clipboard.writeText(file.path)),
    ]);
  }

  openCommitFileMenu(event: MouseEvent, file: GitFile, sha: string): void {
    const git = this.operations.here();
    this.openMenu(event, [
      item(
        "Restore file from this commit",
        () =>
          this.confirmThen(
            `Replace ${file.path} in the working tree with its version from ${sha.slice(0, 7)}?`,
            "Restore",
            () => git.restoreFile(sha, file.path),
          ),
        file.status === "D",
      ),
      item("Open file", () => this.openFile(file), !this.onThisMachine),
      item("Copy file path", () => this.clipboard.writeText(file.path)),
    ]);
  }

  // Hunks

  stageHunk(patch: GitPatch, hunk: GitHunk, lines: ReadonlySet<number>): void {
    const text = buildHunkPatch(patch, hunk, lines.size > 0 ? lines : undefined);
    if (text) void this.operations.here().applyPatch(text, { cached: true, reverse: false });
  }

  unstageHunk(patch: GitPatch, hunk: GitHunk, lines: ReadonlySet<number>): void {
    const text = buildHunkPatch(patch, hunk, lines.size > 0 ? lines : undefined);
    if (text) void this.operations.here().applyPatch(text, { cached: true, reverse: true });
  }

  async discardHunk(patch: GitPatch, hunk: GitHunk, lines: ReadonlySet<number>): Promise<void> {
    const git = this.operations.here();
    const text = buildHunkPatch(patch, hunk, lines.size > 0 ? lines : undefined);
    if (!text) return;
    const what = lines.size > 0 ? `these ${lines.size} lines` : "this hunk";
    await this.confirmThen(
      `Discard the changes in ${what}? They are not recoverable.`,
      "Discard",
      () => git.applyPatch(text, { cached: false, reverse: true }),
    );
  }

  // Buttons

  showDiff(source: GitDiffSource): void {
    if (source.file.isDirectory) return;
    this.view.openDiff(source);
  }

  /** The bound repository and the tiles of all open terminals, both asked again. */
  refresh(): void {
    void this.repository.refresh();
    void this.overview.refresh();
  }

  /**
   * Stage conflicted files as they are. One that still holds conflict markers
   * would be committed with them, so that is asked first.
   */
  async markResolved(
    paths: ReadonlyArray<string>,
    git: GitOperations = this.operations.here(),
  ): Promise<void> {
    if (paths.length === 0) return;
    const withMarkers = await this.diffs.withConflictMarkers(git.place.key, paths);
    if (withMarkers.length > 0) {
      const message =
        withMarkers.length === 1
          ? `${withMarkers[0]} still contains conflict markers. Mark it resolved anyway?`
          : `${withMarkers.length} files still contain conflict markers. Mark them resolved anyway?`;
      const confirmed = await this.confirm(message, "Mark Resolved");
      if (!confirmed) return;
    }
    await git.markResolved(paths);
  }

  /**
   * Resolve a conflicted file as one side has it. Where that side deleted
   * the file, taking it deletes the file too - asked first, as the other
   * side's changes go with it.
   */
  private async takeConflictSide(
    git: GitOperations,
    path: string,
    side: GitConflictSide,
  ): Promise<void> {
    const stages = await git.place.loadConflictStages(path);
    const deletes = stages.size > 0 && !stages.has(CONFLICT_STAGE[side]);
    if (deletes) {
      const which = side === "ours" ? "current" : "incoming";
      const confirmed = await this.confirm(
        `The ${which} side deleted ${path}. Delete the file and drop the other side's changes?`,
        "Delete File",
      );
      if (!confirmed) return;
    }
    await git.takeConflictSide(path, side, stages);
  }

  async discardFile(file: GitFile, git: GitOperations = this.operations.here()): Promise<void> {
    const untracked = file.status === "?";
    await this.confirmThen(
      untracked
        ? `Delete the untracked file ${file.path}?`
        : `Discard the changes to ${file.path}?`,
      untracked ? "Delete" : "Discard",
      () => git.discard(untracked ? [] : [file.path], untracked ? [file.path] : []),
    );
  }

  async discardAllUnstaged(): Promise<void> {
    const git = this.operations.here();
    const status = this.repository.status();
    await this.confirmThen(
      "Discard all unstaged changes and delete all untracked files?",
      "Discard all",
      () =>
        git.discard(
          status.unstaged.length > 0 ? ["."] : [],
          status.untracked.map((file) => file.path),
        ),
    );
  }

  /**
   * Whether the bound session runs on this machine. Only then does a path of
   * its repository name a file or a folder here, to open or to pick.
   */
  get onThisMachine(): boolean {
    const session = this.repository.currentSession();
    return !session || !isRemoteShellContext(session.shellContext);
  }

  openFile(file: GitFile): void {
    const root = this.repository.root();
    if (root && this.onThisMachine) void this.opener.openPath(`${root}/${file.path}`);
  }

  async addRemote(git: GitOperations = this.operations.here()): Promise<void> {
    const result = await this.prompt("Add a remote", {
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

  private async pushBranch(git: GitOperations, branch: GitBranch): Promise<void> {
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
        return;
      }
      const result = await this.prompt(`Publish ${branch.name}`, {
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
      if (!result) return;
      remote = result.values["remote"] ?? "";
      remoteBranch = result.values["branch"] ?? "";
      setUpstream = true;
    }
    const outcome = await git.push(branch.name, remote, remoteBranch, {
      setUpstream,
      force: false,
    });
    if (outcome === "rejected") {
      const confirmed = await this.confirm(
        `The remote has commits that ${branch.name} does not have. Force push and overwrite ${remote}/${remoteBranch}? It is only overwritten if nobody pushed since your last fetch.`,
        "Force push",
      );
      if (confirmed)
        await git.push(branch.name, remote, remoteBranch, { setUpstream, force: true });
    }
  }

  private async setUpstream(git: GitOperations, branch: GitBranch): Promise<void> {
    const remote = git.place.remotes[0]?.name ?? "origin";
    const result = await this.prompt(`Set upstream of ${branch.name}`, {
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

  private async renameBranch(git: GitOperations, branch: GitBranch): Promise<void> {
    const result = await this.prompt(`Rename ${branch.name}`, {
      fields: [{ key: "name", label: "New name", value: branch.name, required: true }],
      confirmLabel: "Rename",
    });
    const name = result?.values["name"];
    if (name && name !== branch.name) void git.renameBranch(branch.name, name);
  }

  private async deleteBranch(git: GitOperations, branch: GitBranch): Promise<void> {
    const current = git.place.head.branch ?? "HEAD";
    const unmerged = await git.unmergedBranches([branch]);
    const confirmed =
      unmerged.length > 0
        ? await this.confirm(
            this.unmergedMessage(unmerged, current, "Delete it anyway?"),
            "Delete anyway",
          )
        : await this.confirm(`Delete the branch ${branch.name}?`, "Delete");
    if (confirmed) await git.deleteBranches([branch.name]);
  }

  /** Says what `unmergedBranches` found, and what deleting them costs. */
  private unmergedMessage(names: ReadonlyArray<string>, current: string, question: string): string {
    const one = names.length === 1;
    return `${names.join(", ")} ${one ? "has" : "have"} commits that are neither in ${current} nor in ${one ? "its" : "their"} upstream. ${question} Commits no other branch has are lost.`;
  }

  private deleteRemoteBranch(git: GitOperations, remoteBranch: GitRemoteBranch): Promise<void> {
    return this.confirmThen(
      `Delete ${remoteBranch.shortName} on ${remoteBranch.remote}?`,
      "Delete",
      () => git.deleteRemoteBranch(remoteBranch),
    );
  }

  /** Confirm which of the marked local branches to delete, then delete them. */
  private async deleteLocalBranches(
    git: GitOperations,
    shown: ReadonlyArray<GitBranch>,
  ): Promise<void> {
    const { refs, head } = git.place;
    const reference = ageReference(refs);
    const result = await this.chooseBranches({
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
      !(await this.confirm(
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
  private async deleteRemoteBranches(
    git: GitOperations,
    shown: ReadonlyArray<GitRemoteBranch>,
  ): Promise<void> {
    const { refs, head } = git.place;
    const reference = ageReference(refs);
    const result = await this.chooseBranches({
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

  private removeRemote(git: GitOperations, remote: GitRemote): Promise<void> {
    return this.confirmThen(`Remove the remote ${remote.name}?`, "Remove", () =>
      git.removeRemote(remote.name),
    );
  }

  private async createTagAt(git: GitOperations, ref: string, label: string): Promise<void> {
    const result = await this.prompt(`Create tag at ${label}`, {
      fields: [
        { key: "name", label: "Tag name", required: true },
        { key: "message", label: "Message (makes an annotated tag)" },
      ],
      confirmLabel: "Create tag",
    });
    if (result)
      void git.createTag(result.values["name"] ?? "", ref, result.values["message"] ?? "");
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
      ...RESET_MODES.map(([mode, label]) =>
        item(label, () =>
          mode === "hard"
            ? this.confirmThen(
                `Reset ${current} to ${sha.slice(0, 7)} and discard all uncommitted changes?`,
                "Reset",
                () => git.reset(sha, mode),
              )
            : git.reset(sha, mode),
        ),
      ),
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

  private async confirmThen(
    message: string,
    confirmLabel: string,
    action: () => Promise<GitOperationOutcome>,
  ): Promise<void> {
    if (await this.confirm(message, confirmLabel)) await action();
  }

  private confirm(message: string, confirmLabel: string): Promise<boolean> {
    const ref = this.dialogs.open<ConfirmDialogData, boolean>(ConfirmDialogComponent, {
      title: "Git",
      data: { message, confirmLabel, cancelLabel: "Cancel" },
      width: "32rem",
      maxWidth: "calc(100vw - 2rem)",
    });
    return ref.result.then((result) => result ?? false);
  }

  private chooseBranches(
    data: GitDeleteBranchesDialogData,
  ): Promise<GitDeleteBranchesResult | undefined> {
    const ref = this.dialogs.open<GitDeleteBranchesDialogData, GitDeleteBranchesResult>(
      GitDeleteBranchesDialogComponent,
      { data, width: "36rem", maxWidth: "calc(100vw - 2rem)" },
    );
    return ref.result;
  }

  private prompt(title: string, data: GitPromptDialogData): Promise<GitPromptResult | undefined> {
    const ref = this.dialogs.open<GitPromptDialogData, GitPromptResult>(GitPromptDialogComponent, {
      title,
      data,
      width: "32rem",
      maxWidth: "calc(100vw - 2rem)",
    });
    return ref.result;
  }
}

/** What the person should know before a commit is reworded; empty when it costs nothing. */
function rewordCosts({ commits, losesExtras, pushed, keptElsewhere }: GitRewrite): string {
  const costs: string[] = [];
  if (pushed) costs.push("This commit is already pushed. The branch then needs a force push.");
  if (keptElsewhere) {
    costs.push("Other branches or tags have this commit too. They keep it with the old message.");
  }
  if (losesExtras) {
    costs.push(
      commits.length === 0
        ? "This commit loses its signature."
        : "Signatures and other extra data of this commit and those after it are lost.",
    );
  }
  return costs.join(" ");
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
