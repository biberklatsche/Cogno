import { computed, effect, Injectable, signal } from "@angular/core";
import { GitDiffSource } from "./git-diff.service";
import { GitRepositoryService } from "./git-repository.service";
import { GitHostId } from "./hosts/git-hosts";
import { nextStop } from "./model/git-list-walk";
import { GitPullMode } from "./model/git-model";
import { GitRowMarks } from "./ui/git-row-marks";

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
 * graph above the detail, or compact - the changes and the latest commits only.
 */
export type GitLayout = "full" | "narrow" | "compact";
/** The side panels of the git view the user can resize. */
export type GitSidePanel = "refs" | "detail" | "repositories";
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
 * diff replaces the graph in the middle, and how files and diffs are shown.
 * It outlives the panel component, so closing and reopening the panel keeps
 * the user's place.
 */
@Injectable({ providedIn: "root" })
export class GitViewState {
  private readonly chosen = signal<GitSelection>({ kind: "wip" });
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
   * is hidden, so it is back in place as soon as there are changes again.
   */
  readonly selection = computed<GitSelection>(() => {
    const chosen = this.chosen();
    const head = this.repository.head().sha;
    return chosen.kind === "wip" && head !== null && !this.wipVisible()
      ? { kind: "commit", sha: head }
      : chosen;
  });
  private readonly layoutSignal = signal<GitLayout>("full");
  /** Set by the panel from its width (`setLayout`). */
  readonly layout = this.layoutSignal.asReadonly();
  /** The open diff; while set, it takes the graph's place. */
  readonly diff = signal<GitDiffSource | null>(null);
  private readonly stored = readStored();
  readonly diffMode = signal<GitDiffMode>(this.stored.diffMode ?? "hunks");
  readonly fileListMode = signal<GitFileListMode>(this.stored.fileListMode ?? "path");
  readonly refsVisible = signal(this.stored.refsVisible ?? true);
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
   * The panel's width changed its layout. The branches are a column when there
   * is room and a drawer when there is not. Compact shows no diff: one left
   * open would only wait unseen for Escape.
   */
  setLayout(layout: GitLayout): void {
    if (layout === this.layoutSignal()) return;
    this.layoutSignal.set(layout);
    this.refsVisible.set(layout === "full");
    if (layout === "compact") this.closeDiff();
  }

  select(selection: GitSelection): void {
    this.chosen.set(selection);
    this.diff.set(null);
  }

  /**
   * An arrow key in the tree: selects the row above or below the selected
   * one, in the order listed - the work in progress while it is shown, then
   * the commits. From a selection that is no row of the tree (a stash, a
   * commit not loaded) there is no row above or below.
   */
  stepSelection(step: 1 | -1): void {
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

  hasMarks(): boolean {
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
      refsVisible: this.refsVisible(),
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
