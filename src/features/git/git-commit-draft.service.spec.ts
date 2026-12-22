import { provideZonelessChangeDetection, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { BrowserTestingModule, platformBrowserTesting } from "@angular/platform-browser/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GitCommitDraft } from "./git-commit-draft.service";
import type { GitRepositoryService } from "./git-repository.service";
import type { GitIncoming, GitOperation } from "./model/git-model";

TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());

describe("GitCommitDraft", () => {
  let root: ReturnType<typeof signal<string | null>>;
  let head: ReturnType<typeof signal<{ sha: string | null; branch: string | null }>>;
  let operation: ReturnType<typeof signal<GitOperation | null>>;
  let incoming: ReturnType<typeof signal<GitIncoming | null>>;
  let loadCommitMessage: ReturnType<typeof vi.fn>;
  let reading: ReturnType<typeof signal<boolean>>;
  let draft: GitCommitDraft;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    root = signal("/repo");
    head = signal({ sha: "abc123", branch: "main" });
    operation = signal(null);
    incoming = signal(null);
    reading = signal(false);
    loadCommitMessage = vi.fn(() => Promise.resolve("Last commit\n\nIts details"));
    draft = TestBed.runInInjectionContext(
      () =>
        new GitCommitDraft({
          key: root,
          head,
          operation,
          incoming,
          reading,
          loadCommitMessage,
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
    root.set(null);
    TestBed.tick();

    draft.used("/repo");

    expect(draft.summary()).toBe("");
  });

  it("stays when a commit ends in the repository shown before", () => {
    root.set("/other");
    TestBed.tick();
    type("For the other");

    draft.used("/repo");

    expect(draft.summary()).toBe("For the other");
  });

  it("names the stash after the summary", () => {
    type(" Half done ", "notes");

    expect(draft.stashName()).toBe("Half done");
  });

  it("puts the last commit's message in the form for amending and gives back what was typed", async () => {
    type("Typed", "before");

    await draft.setAmending(true);
    expect(loadCommitMessage).toHaveBeenCalledWith("HEAD");
    expect(draft.amending()).toBe(true);
    expect([draft.summary(), draft.description()]).toEqual(["Last commit", "Its details"]);
    // The message being amended is no name for a stash.
    expect(draft.stashName()).toBe("");

    await draft.setAmending(false);
    expect(draft.amending()).toBe(false);
    expect([draft.summary(), draft.description()]).toEqual(["Typed", "before"]);
  });

  it("does not amend before the first commit or while git is stopped in an operation", async () => {
    head.set({ sha: null, branch: "main" });
    expect(draft.canAmend()).toBe(false);
    await draft.setAmending(true);
    expect(draft.amending()).toBe(false);

    head.set({ sha: "abc123", branch: "main" });
    operation.set("rebase");
    expect(draft.canAmend()).toBe(false);
  });

  it("stops amending when an operation starts", async () => {
    type("Typed");
    await draft.setAmending(true);

    operation.set("merge");
    TestBed.tick();

    expect(draft.amending()).toBe(false);
    expect(draft.summary()).toBe("Typed");
  });

  it("stops amending when another commit is checked out", async () => {
    type("Typed");
    await draft.setAmending(true);
    TestBed.tick();
    expect(draft.amending()).toBe(true);

    head.set({ sha: "def456", branch: "other" });
    TestBed.tick();

    expect(draft.amending()).toBe(false);
    expect(draft.summary()).toBe("Typed");
  });

  it("keeps a changed message when amending ends by itself", async () => {
    await draft.setAmending(true);
    type("Reworded", "at length");

    head.set({ sha: "def456", branch: "main" });
    TestBed.tick();

    expect(draft.amending()).toBe(false);
    expect([draft.summary(), draft.description()]).toEqual(["Reworded", "at length"]);
  });

  it("goes on amending after a look at a terminal without a repository", async () => {
    type("Typed");
    await draft.setAmending(true);
    type("Reworded");

    root.set(null);
    head.set({ sha: null, branch: null });
    TestBed.tick();
    reading.set(true);
    root.set("/repo");
    TestBed.tick();
    head.set({ sha: "abc123", branch: "main" });
    reading.set(false);
    TestBed.tick();

    expect([draft.amending(), draft.summary()]).toEqual([true, "Reworded"]);
    await draft.setAmending(false);
    expect(draft.summary()).toBe("Typed");
  });

  it("empties the form after a commit", async () => {
    await draft.setAmending(true);

    draft.used("/repo");

    expect(draft.amending()).toBe(false);
    expect([draft.summary(), draft.description()]).toEqual(["", ""]);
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
