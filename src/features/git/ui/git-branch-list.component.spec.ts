import { provideZonelessChangeDetection, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { BrowserTestingModule, platformBrowserTesting } from "@angular/platform-browser/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GitRefs } from "../model/git-model";
import { GitBranchListComponent } from "./git-branch-list.component";

TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());

describe("GitBranchListComponent", () => {
  const refs = {
    branches: [
      { name: "main", lastCommitAt: 2 },
      { name: "fix", lastCommitAt: 1 },
    ],
    remoteBranches: [{ name: "origin/other", shortName: "other", lastCommitAt: 1 }],
    tags: [],
    defaultBranches: [],
  } as unknown as GitRefs;
  const shown = signal(refs);
  const chosen = vi.fn();
  let list: GitBranchListComponent;

  beforeEach(() => {
    chosen.mockClear();
    shown.set(refs);
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    list = TestBed.runInInjectionContext(
      () => new GitBranchListComponent({ refs: shown } as never),
    );
    list.chosen.subscribe(chosen);
  });

  const press = (key: string) => list.press(new KeyboardEvent("keydown", { key }));
  const chosenName = () => chosen.mock.lastCall?.[0].branch.name;

  it("chooses with the arrow keys and Enter", () => {
    press("ArrowUp");
    press("ArrowDown");
    press("Enter");

    expect(chosenName()).toBe("fix");
  });

  it("keeps to the branch chosen when a refresh puts the branches in another order", () => {
    press("ArrowDown");
    expect(list.active()).toBe(1);

    const [main, fix] = refs.branches;
    const newest = { ...main, name: "new", lastCommitAt: 9 };
    shown.set({ ...refs, branches: [newest, main, fix] } as GitRefs);
    expect(list.active()).toBe(2);
    press("Enter");

    expect(chosenName()).toBe("fix");
  });

  it("starts at the first branch once the branches are there", () => {
    shown.set({ ...refs, branches: [], remoteBranches: [] });
    expect(list.active()).toBe(0);
    shown.set(refs);
    press("Enter");

    expect(chosenName()).toBe("main");
  });

  it("chooses nothing with the Enter that opened it, still held", () => {
    list.press(new KeyboardEvent("keydown", { key: "Enter", repeat: true }));

    expect(chosen).not.toHaveBeenCalled();
  });

  it("starts at the first match again after typing, a remote one included", () => {
    press("ArrowDown");
    list.setFilter("oth");
    press("Enter");

    expect(chosenName()).toBe("origin/other");
  });

  it("offers what was typed as a new branch when nothing matches", () => {
    list.setFilter(" idea ");
    press("Enter");

    expect(chosen).toHaveBeenCalledWith({ kind: "new", name: "idea" });
  });
});
