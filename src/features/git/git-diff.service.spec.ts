import type { CommandRunnerResultContract } from "@cogno/core/api/command-runner-port";
import type { BoundSessionHandle } from "@cogno/core/api/session-api";
import { HostError } from "@cogno/platform/host-error";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GitDiffService } from "./git-diff.service";
import { detectGitDiffLanguage } from "./git-diff-languages";
import type { GitRepositoryService } from "./git-repository.service";
import { GitFile } from "./model/git-model";

const file = (path: string, status: GitFile["status"], oldPath?: string): GitFile => ({
  path,
  status,
  isDirectory: false,
  ...(oldPath ? { oldPath } : {}),
});

describe("GitDiffService", () => {
  let run: ReturnType<typeof vi.fn>;
  let readTextFile: ReturnType<typeof vi.fn>;
  let service: GitDiffService;
  /** The repository shown. */
  let key: string;

  beforeEach(() => {
    key = "repo";
    // Every blob read answers with its revision, so the test sees which one was read.
    run = vi.fn(
      (args: string[]): Promise<CommandRunnerResultContract> =>
        Promise.resolve({ stdout: `blob ${args.at(-1)}`, stderr: "", exitCode: 0 }),
    );
    readTextFile = vi.fn().mockResolvedValue({ content: "working tree", truncated: false });
    const session = {
      fs: { readTextFile, normalizePath: (path: string) => `/normalized${path}` },
    } as unknown as BoundSessionHandle;
    const repository = {
      run,
      root: () => "/c/repo",
      key: () => key,
      currentSession: () => session,
      loadConflictStages: () => Promise.resolve(new Map([1, 2, 3].map((stage) => [stage, {}]))),
    } as unknown as GitRepositoryService;
    service = new GitDiffService(repository);
  });

  it("compares the index with the working tree for an unstaged file", async () => {
    const diff = await service.loadDiff({ kind: "unstaged", file: file("src/a.ts", "M") });

    expect(diff).toEqual({
      original: "blob :0:src/a.ts",
      modified: "working tree",
      language: detectGitDiffLanguage("a.ts"),
    });
    expect(readTextFile).toHaveBeenCalledWith("/normalized/c/repo/src/a.ts", 500_000);
  });

  it("compares HEAD with the index for a staged file and never reads the working tree", async () => {
    const diff = await service.loadDiff({ kind: "staged", file: file("src/a.ts", "M") });

    expect(diff.original).toBe("blob HEAD:src/a.ts");
    expect(diff.modified).toBe("blob :0:src/a.ts");
    expect(readTextFile).not.toHaveBeenCalled();
  });

  it("has an empty original for an untracked file", async () => {
    const diff = await service.loadDiff({ kind: "unstaged", file: file("new.ts", "?") });

    expect(diff.original).toBe("");
    expect(diff.modified).toBe("working tree");
  });

  it("compares a commit with its first parent and follows a rename", async () => {
    const diff = await service.loadDiff({
      kind: "commit",
      file: file("new.ts", "R", "old.ts"),
      sha: "c2",
      parent: "c1",
    });

    expect(diff.original).toBe("blob c1:old.ts");
    expect(diff.modified).toBe("blob c2:new.ts");
  });

  it("has an empty original for a file of the root commit and an empty side for a deletion", async () => {
    const root = await service.loadDiff({
      kind: "commit",
      file: file("a.ts", "M"),
      sha: "c1",
      parent: null,
    });
    const deleted = await service.loadDiff({
      kind: "commit",
      file: file("a.ts", "D"),
      sha: "c2",
      parent: "c1",
    });

    expect(root.original).toBe("");
    expect(deleted.modified).toBe("");
  });

  it("asks for no more of a side than it shows, and says where one was cut", async () => {
    run.mockResolvedValue({ stdout: "start of a blob", stderr: "", exitCode: 0, truncated: true });
    readTextFile.mockResolvedValue({ content: "start of a file", truncated: true });

    const diff = await service.loadDiff({ kind: "unstaged", file: file("big.txt", "M") });

    expect(run).toHaveBeenCalledWith(["cat-file", "-p", ":0:big.txt"], expect.any(Number), {
      maxOutputBytes: 500_000,
    });
    expect(diff.original).toBe("start of a blob\n\n[... truncated — file too large ...]");
    expect(diff.modified).toBe("start of a file\n\n[... truncated — file too large ...]");
  });

  it("reads a conflicted file as a whole", async () => {
    expect(await service.loadConflict("a.txt")).toEqual({
      text: "working tree",
      tooLarge: false,
      hasBase: true,
      hasOurs: true,
      hasTheirs: true,
    });
  });

  it("hands out no part of a conflicted file that is too large: saved, it would drop the rest", async () => {
    readTextFile.mockResolvedValue({ content: "<<<<<<< start of a file", truncated: true });

    const conflict = await service.loadConflict("big.txt");

    expect(conflict.text).toBe("");
    expect(conflict.tooLarge).toBe(true);
  });

  it("finds the files with conflict markers, reading only a few at a time", async () => {
    let reading = 0;
    let most = 0;
    readTextFile.mockImplementation(async (path: string) => {
      most = Math.max(most, ++reading);
      await Promise.resolve();
      reading--;
      if (path.endsWith("/3")) {
        return { content: "<<<<<<< a\n1\n=======\n2\n>>>>>>> b\n", truncated: false };
      }
      return { content: "done", truncated: path.endsWith("/7") };
    });

    const paths = Array.from({ length: 10 }, (_, index) => `${index}`);

    expect(await service.withConflictMarkers(key, paths)).toEqual(["3", "7"]);
    expect(most).toBeLessThanOrEqual(4);
  });

  it("counts a file nobody could read as one that may hold markers, a deleted one not", async () => {
    readTextFile.mockImplementation((path: string) =>
      Promise.reject(new HostError(path.endsWith("/gone") ? "io" : "connectionLost", "no")),
    );

    expect(await service.withConflictMarkers(key, ["gone", "unread"])).toEqual(["unread"]);
  });

  it("reads no file of the repository that is shown next", async () => {
    readTextFile.mockImplementation(async () => {
      await Promise.resolve();
      key = "other";
      return { content: "done", truncated: false };
    });
    const paths = ["1", "2", "3", "4", "5"];

    expect(await service.withConflictMarkers(key, paths)).toEqual(["5"]);
    expect(readTextFile).toHaveBeenCalledTimes(4);
  });

  it("offers no hunks of a patch that was cut", async () => {
    run.mockResolvedValue({ stdout: "", stderr: "", exitCode: 1, truncated: true });

    const patch = await service.loadPatch({ kind: "unstaged", file: file("big.txt", "M") });

    expect(patch).toEqual({ header: [], hunks: [], binary: false, tooLarge: true });
  });
});
