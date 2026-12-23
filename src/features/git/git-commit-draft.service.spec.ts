import { provideZonelessChangeDetection, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { BrowserTestingModule, platformBrowserTesting } from "@angular/platform-browser/testing";
import { beforeEach, describe, expect, it } from "vitest";
import { GitCommitDraft } from "./git-commit-draft.service";
import type { GitRepositoryService } from "./git-repository.service";
import type { GitIncoming } from "./model/git-model";

TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());

describe("GitCommitDraft", () => {
  let root: ReturnType<typeof signal<string | null>>;
  let incoming: ReturnType<typeof signal<GitIncoming | null>>;
  let draft: GitCommitDraft;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    root = signal("/repo");
    incoming = signal(null);
    draft = TestBed.runInInjectionContext(
      () =>
        new GitCommitDraft({
          key: root,
          incoming,
        } as unknown as GitRepositoryService),
    );
    TestBed.tick();
  });

  const type = (summary: string, description = "") => {
    draft.summary.set(summary);
    draft.description.set(description);
  };

  it("is empty after the commit, also when no repository is shown by then", () => {
    type("Committed");
    const used = draft.message();
    root.set(null);
    TestBed.tick();

    draft.used("/repo", used);

    expect(draft.summary()).toBe("");
  });

  it("stays when a commit ends in the repository shown before", () => {
    root.set("/other");
    TestBed.tick();
    type("For the other");
    const used = draft.message();

    draft.used("/repo", used);

    expect(draft.summary()).toBe("For the other");
  });

  it.each([
    ["notes", "notes"],
    ["", ""],
  ])("keeps the description %o when a stash took the summary", (description, left) => {
    type("Half done", description);

    draft.usedAsStashName("/repo", draft.message());

    expect([draft.summary(), draft.description()]).toEqual(["", left]);
  });

  it("names the stash after the summary", () => {
    type(" Half done ", "notes");

    expect(draft.stashName()).toBe("Half done");
  });

  it("keeps the draft while the panel is closed and starts empty in another repository", () => {
    type("Typed");

    root.set(null);
    TestBed.tick();
    root.set("/repo");
    TestBed.tick();
    expect(draft.summary()).toBe("Typed");

    root.set("/other");
    TestBed.tick();
    expect(draft.summary()).toBe("");
  });

  it("shows the message a stopped merge prepared, but not over what was typed", () => {
    incoming.set({ sha: "def456", name: "feature", message: "Merge branch 'feature'" });
    TestBed.tick();
    expect(draft.summary()).toBe("Merge branch 'feature'");

    incoming.set(null);
    TestBed.tick();
    expect(draft.summary()).toBe("");

    type("Own words");
    incoming.set({ sha: "def456", name: "feature", message: "Merge branch 'feature'" });
    TestBed.tick();
    expect(draft.summary()).toBe("Own words");
  });
});
