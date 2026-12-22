import { provideZonelessChangeDetection } from "@angular/core";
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
  const chosen = vi.fn();
  let list: GitBranchListComponent;

  beforeEach(() => {
    chosen.mockClear();
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    list = TestBed.runInInjectionContext(
      () => new GitBranchListComponent({ refs: () => refs } as never),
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
