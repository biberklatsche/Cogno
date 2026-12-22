import { provideZonelessChangeDetection, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { BrowserTestingModule, platformBrowserTesting } from "@angular/platform-browser/testing";
import { beforeEach, describe, expect, it } from "vitest";
import type { GitRepositoryService } from "./git-repository.service";
import { GitViewState } from "./git-view-state.service";

TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());

describe("GitViewState", () => {
  let changeCount: ReturnType<typeof signal<number>>;
  let head: ReturnType<typeof signal<{ sha: string | null; branch: string | null }>>;
  const key = signal("/repo");
  const operation = signal<string | null>(null);
  const commits = signal([
    { sha: "abc123", parents: ["def456"] },
    { sha: "def456", parents: [] },
  ]);
  let view: GitViewState;

  const create = () =>
    TestBed.runInInjectionContext(
      () =>
        new GitViewState({
          changeCount,
          head,
          commits,
          key,
          operation,
        } as unknown as GitRepositoryService),
    );

  /** What a restart finds in storage: the last arrangement, written once the effect ran. */
  const restart = () => {
    TestBed.tick();
    return create();
  };

  beforeEach(() => {
    window.localStorage.clear();
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    changeCount = signal(2);
    head = signal({ sha: "abc123", branch: "main" });
    view = create();
  });

  it("shows the work in progress row and selects it while there are changes", () => {
    expect(view.wipVisible()).toBe(true);
    expect(view.selection()).toEqual({ kind: "wip" });
  });

  it("hides the row and stands in with HEAD while there is nothing to commit", () => {
    changeCount.set(0);

    expect(view.wipVisible()).toBe(false);
    expect(view.selection()).toEqual({ kind: "commit", sha: "abc123" });
  });

  const edit = { key: "/repo", sha: "abc123", summary: "Better", description: "" };

  it("closes the list of branches with another layout or repository", () => {
    view.branchesOpen.set(true);
    view.setLayout("narrow");
    expect(view.branchesOpen()).toBe(false);

    view.branchesOpen.set(true);
    key.set("/other");
    expect(view.branchesOpen()).toBe(false);
    key.set("/repo");
  });

  it("keeps the edited message of HEAD while changes put their row in its place", () => {
    changeCount.set(0);
    view.rewording.set(edit);

    changeCount.set(1);
    expect(view.back()).toBe(false);
    changeCount.set(0);
    expect(view.rewording()).toEqual(edit);
    expect(view.back()).toBe(true);
    expect(view.rewording()).toBeNull();
  });

  it("shows an edited message only in the repository it is edited in", () => {
    view.select({ kind: "commit", sha: "abc123" });
    view.rewording.set(edit);
    expect(view.openRewording()).toEqual(edit);

    key.set("/worktree");
    expect(view.openRewording()).toBeNull();
    key.set("/repo");
    expect(view.openRewording()).toEqual(edit);
  });

  it("closes the branches, then the edited message, one Escape each", () => {
    view.select({ kind: "commit", sha: "abc123" });
    view.rewording.set(edit);
    view.branchesOpen.set(true);

    expect(view.back()).toBe(true);
    expect([view.branchesOpen(), view.rewording()]).toEqual([false, edit]);
    expect(view.back()).toBe(true);
    expect(view.rewording()).toBeNull();
    expect(view.back()).toBe(false);
  });

  it("keeps a typed message while something else is selected, an untouched one not", () => {
    view.startRewording({ ...edit, summary: "As it was" });
    view.rewording.set(edit);
    view.select({ kind: "commit", sha: "abc123" });
    expect(view.openRewording()).toEqual(edit);
    view.select({ kind: "commit", sha: "def456" });
    expect(view.openRewording()).toBeNull();
    view.select({ kind: "commit", sha: "abc123" });
    expect(view.openRewording()).toEqual(edit);

    view.startRewording({ ...edit });
    view.select({ kind: "commit", sha: "def456" });
    expect(view.rewording()).toBeNull();
  });

  it("stays with the commit whose message is edited when changes appear", () => {
    changeCount.set(0);
    expect(view.selection()).toEqual({ kind: "commit", sha: "abc123" });
    view.startRewording(edit);

    changeCount.set(1);
    expect(view.openRewording()).toEqual(edit);
  });

  it("leaves an edited message alone while its form cannot show", () => {
    view.startRewording(edit);
    operation.set("rebase");
    expect(view.back()).toBe(false);

    operation.set(null);
    expect(view.openRewording()).toEqual(edit);
  });

  it("does not close the form while git writes the message", () => {
    view.startRewording(edit);
    view.updatingMessage.set(true);

    expect(view.back()).toBe(true);
    expect(view.openRewording()).toEqual(edit);
  });

  it("keeps to the changes when compact, also with nothing to commit", () => {
    changeCount.set(0);
    view.setLayout("compact");

    expect(view.selection()).toEqual({ kind: "wip" });
  });

  it("is back on the row as soon as there are changes again", () => {
    changeCount.set(0);
    changeCount.set(1);

    expect(view.selection()).toEqual({ kind: "wip" });
  });

  it("keeps what the person chose while what it stands for changes by itself", () => {
    const chosen = view.choice();

    changeCount.set(0);
    expect(view.selection()).toEqual({ kind: "commit", sha: "abc123" });
    expect(view.choice()).toBe(chosen);
    changeCount.set(1);
    expect(view.choice()).toBe(chosen);

    view.select({ kind: "wip" });
    expect(view.choice()).not.toBe(chosen);
  });

  it("steps with the arrow keys from the work in progress down through the commits", () => {
    view.stepSelection(1);
    expect(view.selection()).toEqual({ kind: "commit", sha: "abc123" });
    view.stepSelection(1);
    expect(view.selection()).toEqual({ kind: "commit", sha: "def456" });
    // The last row: nowhere further down.
    view.stepSelection(1);
    expect(view.selection()).toEqual({ kind: "commit", sha: "def456" });

    view.stepSelection(-1);
    view.stepSelection(-1);
    expect(view.selection()).toEqual({ kind: "wip" });
  });

  it("steps from HEAD while the work in progress row is hidden", () => {
    changeCount.set(0);

    view.stepSelection(-1);
    expect(view.selection()).toEqual({ kind: "commit", sha: "abc123" });
    view.stepSelection(1);
    expect(view.selection()).toEqual({ kind: "commit", sha: "def456" });
  });

  it("has no row above or below a selection that is no row of the tree", () => {
    view.select({ kind: "stash", sha: "0s7a5h", ref: "stash@{0}" });

    view.stepSelection(1);
    view.stepSelection(-1);

    expect(view.selection()).toEqual({ kind: "stash", sha: "0s7a5h", ref: "stash@{0}" });
  });

  it("closes an open diff when the selection steps on", () => {
    view.openDiff({ kind: "unstaged", file: { path: "a.ts" } } as never);

    view.stepSelection(1);

    expect(view.diff()).toBeNull();
  });

  it("keeps the row in an empty repository without a commit to show", () => {
    changeCount.set(0);
    head.set({ sha: null, branch: null });

    expect(view.wipVisible()).toBe(true);
    expect(view.selection()).toEqual({ kind: "wip" });
  });

  it("leaves an explicitly selected commit alone", () => {
    view.select({ kind: "commit", sha: "def456" });
    changeCount.set(0);

    expect(view.selection()).toEqual({ kind: "commit", sha: "def456" });
  });

  it("brings the panel's arrangement back after a restart", () => {
    view.hiddenColumns.set(new Set(["sha", "date"]));
    view.columnWidths.update((widths) => ({ ...widths, author: 200 }));
    view.closedSections.update((closed) => new Set([...closed, "tags"]));
    view.diffMode.set("split");
    view.toggleRefs();

    const restarted = restart();

    expect([...restarted.hiddenColumns()]).toEqual(["sha", "date"]);
    expect(restarted.columnWidths()).toEqual({ author: 200 });
    expect([...restarted.closedSections()]).toEqual(["tags"]);
    expect(restarted.diffMode()).toBe("split");
    expect(restarted.refsVisible()).toBe(false);
  });

  it("does not carry the selection or an open diff across a restart", () => {
    view.select({ kind: "commit", sha: "def456" });
    view.diffMode.set("unified");

    const restarted = restart();

    expect(restarted.selection()).toEqual({ kind: "wip" });
    expect(restarted.diff()).toBeNull();
  });

  it("writes the arrangement when it changes, not on a selection, a diff or marks", () => {
    TestBed.tick();
    window.localStorage.setItem("cogno.git.view", "untouched");

    view.select({ kind: "commit", sha: "def456" });
    view.openDiff({ kind: "unstaged", file: { path: "a.ts", status: "M", isDirectory: false } });
    view.localMarks.names.set(new Set(["main"]));
    TestBed.tick();
    expect(window.localStorage.getItem("cogno.git.view")).toBe("untouched");

    view.pullMode.set("rebase");
    TestBed.tick();
    expect(JSON.parse(window.localStorage.getItem("cogno.git.view") ?? "{}")).toMatchObject({
      pullMode: "rebase",
    });
  });

  it("shows the branches as the user wants in the full layout, as a closed drawer narrow, not compact", () => {
    view.toggleRefs();
    expect(view.refsVisible()).toBe(false);

    view.setLayout("narrow");
    expect(view.refsVisible()).toBe(false);
    view.toggleRefs();
    expect(view.refsVisible()).toBe(true);

    view.setLayout("compact");
    expect(view.refsVisible()).toBe(false);

    view.setLayout("narrow");
    expect(view.refsVisible()).toBe(false);
    view.setLayout("full");
    expect(view.refsVisible()).toBe(false);
  });

  it("keeps the user's branches choice through layout changes", () => {
    view.toggleRefs();
    view.setLayout("compact");
    view.setLayout("full");
    TestBed.tick();

    expect(JSON.parse(window.localStorage.getItem("cogno.git.view") ?? "{}")).toMatchObject({
      refsVisible: false,
    });
  });

  it("is back at the changes when compact again: no diff, commit or branch name left unseen", () => {
    view.revealCommit("def456");
    view.openDiff({ kind: "unstaged", file: { path: "a.txt", status: "M", isDirectory: false } });
    view.newBranchAt.set("def456");

    view.setLayout("narrow");
    expect(view.diff()).not.toBeNull();

    view.setLayout("compact");
    expect(view.diff()).toBeNull();
    expect(view.choice()).toEqual({ kind: "wip" });
    expect(view.newBranchAt()).toBeNull();
    expect(view.reveal()).toBeNull();
  });

  it("goes back one thing at a time: branch name, filter, marks, diff, then nothing", () => {
    view.openDiff({ kind: "unstaged", file: { path: "a.txt", status: "M", isDirectory: false } });
    view.localMarks.names.set(new Set(["main"]));
    view.refsFilter.set("feat");
    view.newBranchAt.set("abc123");

    expect(view.back()).toBe(true);
    expect(view.newBranchAt()).toBeNull();
    expect(view.refsFilter()).toBe("feat");

    expect(view.back()).toBe(true);
    expect(view.refsFilter()).toBe("");
    expect(view.localMarks.names().size).toBe(1);

    expect(view.back()).toBe(true);
    expect(view.localMarks.names().size).toBe(0);
    expect(view.diff()).not.toBeNull();

    expect(view.back()).toBe(true);
    expect(view.diff()).toBeNull();

    expect(view.back()).toBe(false);
  });

  it("scrolls the graph to no commit the person has left again", () => {
    view.revealCommit("def456");
    expect(view.reveal()).toBe("def456");

    view.select({ kind: "wip" });
    expect(view.reveal()).toBeNull();
  });

  it("has no commits to step through when compact", () => {
    view.setLayout("compact");

    view.stepSelection(1);

    expect(view.choice()).toEqual({ kind: "wip" });
  });

  it("shows the changes when compact, and the commit chosen there once it is wide", () => {
    view.setLayout("compact");
    view.revealCommit("def456");
    expect(view.selection()).toEqual({ kind: "wip" });

    view.setLayout("full");
    expect(view.selection()).toEqual({ kind: "commit", sha: "def456" });
  });
});
