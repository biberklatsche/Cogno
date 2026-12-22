import { Injectable } from "@angular/core";
import { NotificationCenterPort } from "@cogno/core/api/notification-center-port";
import { TerminalNavigator } from "@cogno/core/api/terminal-navigator-port";
import { GitDialogs } from "./git-dialogs.service";
import { GitOperations } from "./git-operations.service";
import { GitRepositoriesOverviewService } from "./git-repositories-overview.service";
import { GitRepositoryService } from "./git-repository.service";
import { GitWorktree } from "./model/git-model";
import { folderName } from "./model/git-parsers";

/** Going to a worktree, creating and removing one, asked where needed. */
@Injectable({ providedIn: "root" })
export class GitWorktreeActions {
  constructor(
    private readonly repository: GitRepositoryService,
    private readonly dialogs: GitDialogs,
    private readonly navigator: TerminalNavigator,
    private readonly overview: GitRepositoriesOverviewService,
    private readonly notifications: NotificationCenterPort,
  ) {}

  /**
   * Goes to the worktree: to a terminal that already stands in it, or else to
   * a new tab there, with the shell of the terminal the panel shows. A new tab
   * is always on this machine, so on another one there has to be a terminal.
   */
  goToWorktree(path: string): void {
    const terminalId = this.repository.currentSession()?.identity.terminalId;
    if (!terminalId) return;
    const { onThisMachine } = this.repository;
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

  /** Whether there is a terminal in the worktree, or a tab can be opened in it. */
  canGoToWorktree(path: string): boolean {
    if (this.repository.onThisMachine) return true;
    const terminalId = this.repository.currentSession()?.identity.terminalId;
    return terminalId !== undefined && this.overview.knownIn(path, terminalId) !== undefined;
  }

  /**
   * Ask where to put a new worktree for `ref`, create it and offer a tab in
   * it. A local branch is checked out there as it is; a commit gets a new
   * branch, or a detached HEAD when none is named.
   */
  async createWorktree(git: GitOperations, ref: string, kind: "branch" | "commit"): Promise<void> {
    const { root } = git.place;
    if (!root) return;
    const label = kind === "commit" ? ref.slice(0, 7) : ref;
    const suggested = `../${folderName(root)}-${label.replace(/[\\/\s]+/g, "-")}`;
    const result = await this.dialogs.prompt(`Create worktree for ${label}`, {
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
    if (await this.dialogs.confirm(`Open a tab in ${created}?`, "Open tab")) {
      this.goToWorktree(created);
    }
  }

  async removeWorktree(git: GitOperations, worktree: GitWorktree): Promise<void> {
    const name = folderName(worktree.path);
    if (worktree.prunable) {
      // Its folder is gone already: nothing to lose, git only forgets it.
      await this.dialogs.confirmThen(
        `The folder of ${name} is gone. Forget the worktree?`,
        "Forget",
        () => git.removeWorktree(worktree.path, false),
      );
      return;
    }
    const changed = await git.worktreeHasChanges(worktree.path);
    const confirmed = changed
      ? await this.dialogs.confirm(
          `${name} has changes or untracked files. Remove it anyway? They are lost with its folder.`,
          "Remove anyway",
        )
      : await this.dialogs.confirm(`Remove the worktree ${name}? Its folder is deleted.`, "Remove");
    if (confirmed) await git.removeWorktree(worktree.path, changed);
  }
}
