import { Injectable } from "@angular/core";
import { FolderPicker, Opener } from "@cogno/platform";
import { isWslShellContext } from "@cogno/shared/domain";
import { GitCommitDraft } from "./git-commit-draft.service";
import { GitRewrite } from "./git-commit-rewriter";
import { GitDialogs } from "./git-dialogs.service";
import { GitDiffService, GitDiffSource } from "./git-diff.service";
import {
  CONFLICT_STAGE,
  GitOperations,
  GitOperationsService,
  GitResetMode,
} from "./git-operations.service";
import { GitRepositoriesOverviewService } from "./git-repositories-overview.service";
import { GitRepositoryService } from "./git-repository.service";
import { GitViewState } from "./git-view-state.service";
import { GitConflictSide } from "./model/git-conflict";
import { GitFile, GitStash } from "./model/git-model";
import { cloneDirectoryName } from "./model/git-parsers";
import { buildHunkPatch, GitHunk, GitPatch } from "./model/git-patch";

/**
 * What the user can do in the panel with the working tree, commits, stashes
 * and the repository itself: asks for confirmation where needed and hands the
 * git work to `GitOperationsService`.
 */
@Injectable({ providedIn: "root" })
export class GitUiActions {
  constructor(
    private readonly repository: GitRepositoryService,
    private readonly operations: GitOperationsService,
    private readonly view: GitViewState,
    private readonly dialogs: GitDialogs,
    private readonly opener: Opener,
    private readonly folders: FolderPicker,
    private readonly diffs: GitDiffService,
    private readonly overview: GitRepositoriesOverviewService,
    private readonly draft: GitCommitDraft,
  ) {}

  pull(): void {
    void this.operations.here().pull(this.view.pullMode());
  }

  /** Stash all changes, named after the commit summary as in GitKraken; a used name leaves the form. */
  async stash(): Promise<void> {
    const git = this.operations.here();
    const name = this.draft.stashName();
    const message = this.draft.message();
    const outcome = await git.stash(name);
    if (outcome === "ok" && name) this.draft.used(git.place.key, message);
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
    const canBrowse =
      !!session && !isWslShellContext(session.shellContext) && this.repository.onThisMachine;
    await this.dialogs.prompt("Clone a repository", {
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

  /** The bound repository and the tiles of all open terminals, both asked again. */
  refresh(): void {
    void this.repository.refresh();
    void this.overview.refresh();
  }

  /**
   * Give a commit of the checked-out history another message, and select it
   * under its new sha. Asks first where that costs something. False when the
   * message is as it was.
   */
  async reword(sha: string, summary: string, description: string): Promise<boolean> {
    const git = this.operations.here();
    const rewrite = await git.rewriter.read(sha);
    if (!rewrite) return false;
    const costs = rewordCosts(rewrite);
    if (costs && !(await this.dialogs.confirm(costs, "Update message"))) return false;
    const reworded = await git.rewriter.reword(rewrite, summary, description);
    if (!reworded) return false;
    const selection = this.view.selection();
    if (git.isShown() && selection.kind === "commit" && selection.sha === sha) {
      this.view.revealCommit(reworded);
    }
    return true;
  }

  showDiff(source: GitDiffSource): void {
    if (source.file.isDirectory) return;
    this.view.openDiff(source);
  }

  openFile(file: GitFile): void {
    const root = this.repository.root();
    if (root && this.repository.onThisMachine) void this.opener.openPath(`${root}/${file.path}`);
  }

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
    await this.dialogs.confirmThen(
      `Discard the changes in ${what}? They are not recoverable.`,
      "Discard",
      () => git.applyPatch(text, { cached: false, reverse: true }),
    );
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
      const confirmed = await this.dialogs.confirm(message, "Mark Resolved");
      if (!confirmed) return;
    }
    await git.markResolved(paths);
  }

  /**
   * Resolve a conflicted file as one side has it. Where that side deleted
   * the file, taking it deletes the file too - asked first, as the other
   * side's changes go with it.
   */
  async takeConflictSide(git: GitOperations, path: string, side: GitConflictSide): Promise<void> {
    const stages = await git.place.loadConflictStages(path);
    const deletes = stages.size > 0 && !stages.has(CONFLICT_STAGE[side]);
    if (deletes) {
      const which = side === "ours" ? "current" : "incoming";
      const confirmed = await this.dialogs.confirm(
        `The ${which} side deleted ${path}. Delete the file and drop the other side's changes?`,
        "Delete File",
      );
      if (!confirmed) return;
    }
    await git.takeConflictSide(path, side, stages);
  }

  async discardFile(file: GitFile, git: GitOperations = this.operations.here()): Promise<void> {
    const untracked = file.status === "?";
    await this.dialogs.confirmThen(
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
    await this.dialogs.confirmThen(
      "Discard all unstaged changes and delete all untracked files?",
      "Discard all",
      () =>
        git.discard(
          status.unstaged.length > 0 ? ["."] : [],
          status.untracked.map((file) => file.path),
        ),
    );
  }

  dropStash(git: GitOperations, stash: GitStash): Promise<void> {
    return this.dialogs.confirmThen(`Delete ${stash.ref} (${stash.message})?`, "Delete", () =>
      git.dropStash(stash.ref),
    );
  }

  /** Put a file back the way it is in the commit `sha`. */
  restoreFile(git: GitOperations, sha: string, path: string): Promise<void> {
    return this.dialogs.confirmThen(
      `Replace ${path} in the working tree with its version from ${sha.slice(0, 7)}?`,
      "Restore",
      () => git.restoreFile(sha, path),
    );
  }

  /** Reset the checked-out branch to `sha`; asks first when that discards changes. */
  async reset(git: GitOperations, sha: string, mode: GitResetMode): Promise<void> {
    if (mode !== "hard") {
      await git.reset(sha, mode);
      return;
    }
    await this.dialogs.confirmThen(
      `Reset ${git.place.head.branch ?? "HEAD"} to ${sha.slice(0, 7)} and discard all uncommitted changes?`,
      "Reset",
      () => git.reset(sha, mode),
    );
  }
}

/** What the person should know before a commit is reworded; empty when it costs nothing. */
function rewordCosts({ kind, losesExtras, pushed, keptElsewhere }: GitRewrite): string {
  const costs: string[] = [];
  if (pushed) costs.push("This commit is already pushed. The branch then needs a force push.");
  if (keptElsewhere) {
    costs.push("Other branches or tags have this commit too. They keep it with the old message.");
  }
  if (losesExtras) {
    costs.push(
      kind === "amend"
        ? "This commit loses its signature."
        : "Signatures and other extra data of this commit and those after it are lost.",
    );
  }
  return costs.join(" ");
}
