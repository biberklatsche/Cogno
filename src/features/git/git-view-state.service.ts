import { computed, effect, Injectable, linkedSignal, signal } from "@angular/core";
import { GitDiffSource } from "./git-diff.service";
import { GitRepositoryService } from "./git-repository.service";
import { GitRowMarks } from "./git-row-marks";
import { GitHostId } from "./hosts/git-hosts";
import { nextStop } from "./model/git-list-walk";
import { GitPullMode } from "./model/git-model";
import { isInHistory } from "./model/git-reword";

/** What the detail panel on the right shows. */
type GitSelection =
  | { readonly kind: "wip" }
  | { readonly kind: "commit"; readonly sha: string }
  | { readonly kind: "stash"; readonly sha: string; readonly ref: string };

export type GitDiffMode = "hunks" | "split" | "unified";
/** The graph columns the user can resize; the message column takes the rest. */
export type GitGraphColumn = "refs" | "graph" | "author" | "date" | "sha";
export type GitFileListMode = "path" | "tree";
/**
 * How the panel lays itself out for its width: everything side by side, the
 * graph above the detail, or compact - the changes only.
 */
export type GitLayout = "full" | "narrow" | "compact";
/** The side panels of the git view the user can resize. */
export type GitSidePanel = "refs" | "detail" | "repositories";
/** The message a commit is being given, as typed so far. */
type GitRewording = {
  /** The repository it is edited in (its `key`): a worktree beside it may have the commit too. */
  readonly key: string | null;
  readonly sha: string;
  readonly summary: string;
  readonly description: string;
};
/** Which list a working-tree file is in. */
export type GitWipFileGroup = "unstaged" | "staged" | "conflicted";
/** The collapsible sections of the refs panel. */
export type GitRefsSection = "local" | "remote" | "worktrees" | "stashes" | "tags";

const STORAGE_KEY = "cogno.git.view";

/** What survives a restart: how the panel is arranged, not what is selected. */
type StoredView = {
  readonly diffMode?: GitDiffMode;
  readonly fileListMode?: GitFileListMode;
  readonly refsVisible?: boolean;
  readonly pullMode?: GitPullMode;
  readonly columnWidths?: Readonly<Partial<Record<GitGraphColumn, number>>>;
  readonly hiddenColumns?: ReadonlyArray<GitGraphColumn>;
  readonly closedSections?: ReadonlyArray<GitRefsSection>;
  readonly closedWipGroups?: ReadonlyArray<GitWipFileGroup>;
  readonly panelWidths?: Readonly<Partial<Record<GitSidePanel, number>>>;
  /** What the person said is behind a host nobody can tell (a self-hosted instance). */
  readonly hosts?: Readonly<Record<string, GitHostId>>;
};

/**
 * The panel's view state, shared by its parts: what is selected, which file
 * diff is open, and how files and diffs are shown.
 * It outlives the panel component, so closing and reopening the panel keeps
 * the user's place.
 */
@Injectable({ providedIn: "root" })
export class GitViewState {
  private readonly chosen = signal<GitSelection>({ kind: "wip" });
  private readonly layoutSignal = signal<GitLayout>("full");
  /** Set by the panel from its width (`setLayout`). */
  readonly layout = this.layoutSignal.asReadonly();
  readonly compact = computed(() => this.layoutSignal() === "compact");
  /**
   * The "Work in progress" row is only shown while there is something to
   * commit, as in GitKraken. An empty repository keeps it: there is no commit
   * to show instead.
   */
  readonly wipVisible = computed(
    () => this.repository.changeCount() > 0 || this.repository.head().sha === null,
  );
  /**
   * What the person selected, as they did. Changes when they select and never
   * by itself; `selection` is what it stands for.
   */
  readonly choice = this.chosen.asReadonly();
  /**
   * What is selected. A chosen "work in progress" stands for HEAD while the row
   * is hidden, so it is back in place as soon as there are changes again. The
   * compact panel has no commits to select: it always shows the changes.
   */
  readonly selection = computed<GitSelection>(() => {
    if (this.compact()) return { kind: "wip" };
    const chosen = this.chosen();
    const head = this.repository.head().sha;
    return chosen.kind === "wip" && head !== null && !this.wipVisible()
      ? { kind: "commit", sha: head }
      : chosen;
  });
  /** The open diff; while set, it takes the graph's place, or stands beside the compact panel. */
  readonly diff = signal<GitDiffSource | null>(null);
  private readonly stored = readStored();
  readonly diffMode = signal<GitDiffMode>(this.stored.diffMode ?? "hunks");
  readonly fileListMode = signal<GitFileListMode>(this.stored.fileListMode ?? "path");
  /** Whether the user wants the branches beside the graph in the full layout; kept. */
  private readonly refsWanted = signal(this.stored.refsVisible ?? true);
  /** The branches drawer of the narrow layout: opened on request, closed by every layout change. */
  private readonly refsDrawerOpen = signal(false);
  /** The branches show as a column in the full layout, as a drawer in the narrow one, not at all compact. */
  readonly refsVisible = computed(() => {
    const layout = this.layout();
    return layout === "full" ? this.refsWanted() : layout === "narrow" && this.refsDrawerOpen();
  });
  /** What the Pull button does; chosen in its menu, as in GitKraken. */
  readonly pullMode = signal<GitPullMode>(this.stored.pullMode ?? "merge");
  /** Column widths the user dragged, in pixels; a column not listed has its default. */
  readonly columnWidths = signal<Readonly<Partial<Record<GitGraphColumn, number>>>>(
    this.stored.columnWidths ?? {},
  );
  /** Columns the user switched off; the message column cannot be. */
  readonly hiddenColumns = signal<ReadonlySet<GitGraphColumn>>(
    new Set(this.stored.hiddenColumns ?? []),
  );
  /** Side panel widths the user dragged, in pixels; a panel not listed has its default. */
  readonly panelWidths = signal<Readonly<Partial<Record<GitSidePanel, number>>>>(
    this.stored.panelWidths ?? {},
  );
  /** The refs panel sections the user folded. */
  readonly closedSections = signal<ReadonlySet<GitRefsSection>>(
    new Set(this.stored.closedSections ?? []),
  );
  /** The file groups of the work-in-progress panel the user folded. */
  readonly closedWipGroups = signal<ReadonlySet<GitWipFileGroup>>(
    new Set(this.stored.closedWipGroups ?? []),
  );
  /** What the user said is behind a host nobody can tell (a self-hosted instance). */
  readonly hosts = signal<Readonly<Record<string, GitHostId>>>(this.stored.hosts ?? {});
  /** The commit a new branch is being named at, inline in its graph row. */
  readonly newBranchAt = signal<string | null>(null);
  /**
   * The commit message being edited. As the commit draft, it outlives its form:
   * selecting something else and coming back keeps what was typed.
   */
  readonly rewording = signal<GitRewording | null>(null);
  /** The edit as it was opened, to tell whether anything was typed. */
  private untouchedRewording: GitRewording | null = null;
  /** Git is writing the edited message; nothing closes its form meanwhile. */
  readonly updatingMessage = signal(false);
  /** The edited message while its form shows; else it waits unseen. */
  readonly openRewording = computed(() => {
    const edit = this.rewording();
    const selection = this.selection();
    const isShown =
      edit?.key === this.repository.key() &&
      selection.kind === "commit" &&
      selection.sha === edit.sha &&
      this.canReword(edit.sha);
    return isShown ? edit : null;
  });
  /**
   * The compact panel's list of branches to switch to is open. Another layout
   * or another repository closes it.
   */
  readonly branchesOpen = linkedSignal({
    source: () => `${this.layout()} ${this.repository.key()}`,
    computation: () => false,
  });
  /** What the refs panel's filter field holds; Escape clears it before anything else closes. */
  readonly refsFilter = signal("");
  /** A commit the graph should scroll to; cleared by the graph once it did. */
  readonly reveal = signal<string | null>(null);
  /** Branches marked in the refs panel for one action on all of them. */
  readonly localMarks = new GitRowMarks();
  readonly remoteMarks = new GitRowMarks();

  constructor(private readonly repository: GitRepositoryService) {
    // Every change to the arrangement is written to storage; save() reads exactly what it stores.
    effect(() => this.save());
  }

  /**
   * The panel's width changed its layout. Back to compact, it shows the changes
   * again: what the wider panel had open (a diff, a commit, a branch being
   * named) would only wait unseen for Escape.
   */
  setLayout(layout: GitLayout): void {
    if (layout === this.layoutSignal()) return;
    this.layoutSignal.set(layout);
    this.refsDrawerOpen.set(false);
    if (layout !== "compact") return;
    this.select({ kind: "wip" });
    this.newBranchAt.set(null);
  }

  /** The branches column in the full layout, the drawer in the narrow one. */
  toggleRefs(): void {
    const shown = this.layout() === "full" ? this.refsWanted : this.refsDrawerOpen;
    shown.update((visible) => !visible);
  }

  select(selection: GitSelection): void {
    this.chosen.set(selection);
    if (this.rewording() === this.untouchedRewording) this.rewording.set(null);
    this.diff.set(null);
    this.reveal.set(null);
  }

  /** The message of a commit that HEAD builds on can change, while git is not stopped in an operation. */
  canReword(sha: string): boolean {
    const { commits, head, operation } = this.repository;
    return operation() === null && isInHistory(commits(), head().sha, sha);
  }

  /** Edit a commit's message; the commit stays selected, also when changes to commit appear. */
  startRewording(edit: GitRewording): void {
    this.chosen.set({ kind: "commit", sha: edit.sha });
    this.untouchedRewording = edit;
    this.rewording.set(edit);
  }

  /**
   * An arrow key in the tree: selects the row above or below the selected
   * one, in the order listed - the work in progress while it is shown, then
   * the commits. From a selection that is no row of the tree (a stash, a
   * commit not loaded) there is no row above or below. The compact panel has no tree.
   */
  stepSelection(step: 1 | -1): void {
    if (this.compact()) return;
    const rows: GitSelection[] = [
      ...(this.wipVisible() ? [{ kind: "wip" as const }] : []),
      ...this.repository.commits().map((commit) => ({ kind: "commit" as const, sha: commit.sha })),
    ];
    const selection = this.selection();
    const current = rows.findIndex((row) =>
      row.kind === "commit"
        ? selection.kind !== "wip" && row.sha === selection.sha
        : selection.kind === "wip",
    );
    if (current === -1) return;
    const next = nextStop(rows, current, step);
    if (next) this.select(next);
  }

  /** Select a commit and bring it into view in the graph. */
  revealCommit(sha: string): void {
    this.select({ kind: "commit", sha });
    this.reveal.set(sha);
  }

  /**
   * Escape: undo one thing, the nearest first - the open list of branches, the
   * commit message being edited, the branch name being typed,
   * the filter, the marked branches, an open diff as in GitKraken. False when
   * nothing was left, so the panel itself goes.
   */
  back(): boolean {
    if (this.branchesOpen()) this.branchesOpen.set(false);
    else if (this.openRewording()) {
      if (!this.updatingMessage()) this.rewording.set(null);
    } else if (this.newBranchAt()) this.newBranchAt.set(null);
    else if (this.refsFilter()) this.refsFilter.set("");
    else if (this.hasMarks()) this.clearMarks();
    else if (this.diff()) this.closeDiff();
    else return false;
    return true;
  }

  private hasMarks(): boolean {
    return this.localMarks.names().size > 0 || this.remoteMarks.names().size > 0;
  }

  clearMarks(): void {
    this.localMarks.clear();
    this.remoteMarks.clear();
  }

  toggleFileListMode(): void {
    this.fileListMode.update((mode) => (mode === "tree" ? "path" : "tree"));
  }

  openDiff(source: GitDiffSource): void {
    this.diff.set(source);
  }

  closeDiff(): void {
    this.diff.set(null);
  }

  private save(): void {
    const view: StoredView = {
      diffMode: this.diffMode(),
      fileListMode: this.fileListMode(),
      refsVisible: this.refsWanted(),
      pullMode: this.pullMode(),
      columnWidths: this.columnWidths(),
      hiddenColumns: [...this.hiddenColumns()],
      closedSections: [...this.closedSections()],
      closedWipGroups: [...this.closedWipGroups()],
      panelWidths: this.panelWidths(),
      hosts: this.hosts(),
    };
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(view));
    } catch {
      // No storage (blocked site data): the arrangement lasts for this run only.
    }
  }
}

function readStored(): StoredView {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    return typeof parsed === "object" && parsed !== null ? (parsed as StoredView) : {};
  } catch {
    return {};
  }
}
