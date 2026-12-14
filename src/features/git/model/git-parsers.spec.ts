import { describe, expect, it } from "vitest";
import { GitFile, GitFileStatus } from "./git-model";
import {
  buildRefLabels,
  cloneDirectoryName,
  isPushRejected,
  mergeSourceOf,
  parseCommitDetail,
  parseGitStatus,
  parseLog,
  parseNameStatus,
  parseRefs,
  parseStashes,
  parseTrack,
  parseUnmergedStages,
  parseWorktrees,
  splitCommitMessage,
  withWorktrees,
} from "./git-parsers";

function file(path: string, status: GitFileStatus, isDirectory = false): GitFile {
  return { path, status, isDirectory };
}

/** NUL-terminated entries, as git prints them with `-z`. */
const z = (...entries: string[]) => entries.map((entry) => `${entry}\0`).join("");
const f = (...fields: string[]) => fields.join("\x1f");

describe("parseGitStatus", () => {
  it("returns empty lists for empty input", () => {
    expect(parseGitStatus("")).toEqual({ staged: [], unstaged: [], untracked: [], conflicted: [] });
  });

  it("classifies staged, unstaged and untracked files", () => {
    const result = parseGitStatus(
      z("M  staged-modified.ts", " M unstaged-modified.ts", "A  staged-added.ts", "?? new.ts"),
    );
    expect(result.staged).toEqual([file("staged-modified.ts", "M"), file("staged-added.ts", "A")]);
    expect(result.unstaged).toEqual([file("unstaged-modified.ts", "M")]);
    expect(result.untracked).toEqual([file("new.ts", "?")]);
  });

  it("lists a file that is staged and changed again in both lists (AM)", () => {
    const result = parseGitStatus(z("AM src/foo.ts"));
    expect(result.staged).toEqual([file("src/foo.ts", "A")]);
    expect(result.unstaged).toEqual([file("src/foo.ts", "M")]);
  });

  it("keeps the source of a rename and skips its entry", () => {
    // Real output of `git mv "old name.txt" "new name.txt"` next to a modified file.
    const result = parseGitStatus(z("R  new name.txt", "old name.txt", " M plain.txt"));
    expect(result.staged).toEqual([{ ...file("new name.txt", "R"), oldPath: "old name.txt" }]);
    expect(result.unstaged).toEqual([file("plain.txt", "M")]);
  });

  it("keeps spaces and non-ASCII characters in paths as they are", () => {
    const result = parseGitStatus(z("?? neu ä.txt", " M my file.txt"));
    expect(result.untracked).toEqual([file("neu ä.txt", "?")]);
    expect(result.unstaged).toEqual([file("my file.txt", "M")]);
  });

  it("puts unmerged paths only into the conflict list", () => {
    const result = parseGitStatus(z("UU both.ts", "AA added.ts", "DU deleted.ts"));
    expect(result.conflicted).toEqual([
      file("both.ts", "U"),
      file("added.ts", "U"),
      file("deleted.ts", "U"),
    ]);
    expect(result.staged).toEqual([]);
    expect(result.unstaged).toEqual([]);
  });

  it("marks an untracked directory", () => {
    expect(parseGitStatus(z("?? build/")).untracked).toEqual([file("build", "?", true)]);
  });
});

describe("parseRefs", () => {
  it("splits heads, remote branches and tags and reads the remote HEAD as default branch", () => {
    const raw = [
      f("refs/heads/main", "c1", "", "origin/main", "ahead 2, behind 1", "100", "", "2"),
      f("refs/heads/feature/x", "c2", "", "", "", "200", "", "1"),
      f("refs/remotes/origin/HEAD", "c1", "", "", "", "100", "refs/remotes/origin/main"),
      f("refs/remotes/origin/feature/x", "c3", "", "", "", "300", ""),
      f("refs/tags/v1", "tagobj", "c4", "", "", "", ""),
      f("refs/tags/light", "c5", "", "", "", "400", ""),
    ].join("\n");

    expect(parseRefs(raw)).toEqual({
      branches: [
        {
          name: "main",
          sha: "c1",
          upstream: "origin/main",
          ahead: 2,
          behind: 1,
          upstreamGone: false,
          lastCommitAt: 100,
          tipIsMerge: true,
        },
        {
          name: "feature/x",
          sha: "c2",
          upstream: null,
          ahead: 0,
          behind: 0,
          upstreamGone: false,
          lastCommitAt: 200,
          tipIsMerge: false,
        },
      ],
      remoteBranches: [
        {
          name: "origin/feature/x",
          remote: "origin",
          shortName: "feature/x",
          sha: "c3",
          lastCommitAt: 300,
        },
      ],
      tags: [
        { name: "v1", sha: "c4" },
        { name: "light", sha: "c5" },
      ],
      defaultBranches: ["main"],
    });
  });

  it("reads a gone upstream", () => {
    expect(parseTrack("gone")).toEqual({ ahead: 0, behind: 0, upstreamGone: true });
  });
});

describe("isPushRejected", () => {
  it("is true for a ref git refused to push, not for a hook's refusal or a success", () => {
    const line = (flag: string, summary: string) =>
      `${flag}\trefs/heads/x:refs/heads/x\t${summary}`;

    expect(
      isPushRejected(["To origin", line("!", "[rejected] (non-fast-forward)"), "Done"].join("\n")),
    ).toBe(true);
    expect(isPushRejected(line("!", "[rejected] (stale info)"))).toBe(true);
    expect(isPushRejected(line("!", "[remote rejected] (pre-receive hook declined)"))).toBe(false);
    expect(isPushRejected(line(" ", "c1..c2"))).toBe(false);
    expect(isPushRejected("")).toBe(false);
  });
});

describe("parseStashes", () => {
  it("reads index, ref and message", () => {
    const raw = [
      f("s0", "stash@{0}", "100", "WIP on main: abc msg"),
      f("s1", "stash@{1}", "50", "On dev: x"),
    ].join("\n");

    expect(parseStashes(raw)).toEqual([
      { index: 0, ref: "stash@{0}", sha: "s0", message: "WIP on main: abc msg", timestamp: 100 },
      { index: 1, ref: "stash@{1}", sha: "s1", message: "On dev: x", timestamp: 50 },
    ]);
  });
});

describe("parseLog", () => {
  it("reads records with parents and keeps separators inside fields apart", () => {
    const raw = `${f("c2", "c1 m1", "Ana", "ana@x", "200", "Merge: a | b")}\x1e\n${f("c1", "", "Bo", "bo@x", "100", "init")}\x1e\n`;

    expect(parseLog(raw)).toEqual([
      {
        sha: "c2",
        parents: ["c1", "m1"],
        author: "Ana",
        email: "ana@x",
        timestamp: 200,
        subject: "Merge: a | b",
      },
      { sha: "c1", parents: [], author: "Bo", email: "bo@x", timestamp: 100, subject: "init" },
    ]);
  });
});

describe("parseNameStatus", () => {
  it("reads plain entries and renames with their source", () => {
    const raw = z("M", "a.ts", "R087", "old.ts", "new.ts", "D", "gone.ts", "A", "neu ä.ts");

    expect(parseNameStatus(raw)).toEqual([
      file("a.ts", "M"),
      { ...file("new.ts", "R"), oldPath: "old.ts" },
      file("gone.ts", "D"),
      file("neu ä.ts", "A"),
    ]);
  });
});

describe("parseCommitDetail", () => {
  it("keeps the full multi-line message", () => {
    const raw = f("c1", "p1", "Ana", "ana@x", "10", "Bo", "20", "Subject\n\nBody line\n");

    expect(parseCommitDetail(raw, [])).toEqual({
      sha: "c1",
      parents: ["p1"],
      author: "Ana",
      email: "ana@x",
      authorTime: 10,
      committer: "Bo",
      commitTime: 20,
      message: "Subject\n\nBody line",
      files: [],
    });
  });

  it("returns null for unexpected output", () => {
    expect(parseCommitDetail("garbage", [])).toBeNull();
  });
});

describe("buildRefLabels", () => {
  it("groups labels by commit, marks the checked-out branch and folds its remote in", () => {
    const labels = buildRefLabels(
      {
        branches: [
          {
            name: "main",
            sha: "c1",
            upstream: null,
            ahead: 0,
            behind: 0,
            upstreamGone: false,
            lastCommitAt: 0,
            tipIsMerge: false,
          },
        ],
        remoteBranches: [
          { name: "origin/main", remote: "origin", shortName: "main", sha: "c1", lastCommitAt: 0 },
          { name: "origin/dev", remote: "origin", shortName: "dev", sha: "c1", lastCommitAt: 0 },
        ],
        tags: [{ name: "v1", sha: "c2" }],
        defaultBranches: [],
      },
      { sha: "c1", branch: "main" },
    );

    expect(labels.get("c1")).toEqual([
      { kind: "branch", name: "main", isHead: true, remotes: ["origin/main"] },
      { kind: "remote", name: "origin/dev", isHead: false, remotes: [] },
    ]);
    expect(labels.get("c2")).toEqual([{ kind: "tag", name: "v1", isHead: false, remotes: [] }]);
  });

  it("keeps a remote branch apart when it is on another commit than the local one", () => {
    const labels = buildRefLabels(
      {
        branches: [
          {
            name: "main",
            sha: "c2",
            upstream: null,
            ahead: 1,
            behind: 0,
            upstreamGone: false,
            lastCommitAt: 0,
            tipIsMerge: false,
          },
        ],
        remoteBranches: [
          { name: "origin/main", remote: "origin", shortName: "main", sha: "c1", lastCommitAt: 0 },
        ],
        tags: [],
        defaultBranches: [],
      },
      { sha: "c2", branch: "main" },
    );

    expect(labels.get("c1")).toEqual([
      { kind: "remote", name: "origin/main", isHead: false, remotes: [] },
    ]);
    expect(labels.get("c2")?.[0]?.remotes).toEqual([]);
  });
});

describe("cloneDirectoryName", () => {
  it.each([
    ["https://github.com/morluto/rea.git", "rea"],
    ["git@github.com:a/b.git", "b"],
    ["https://host/x/y/", "y"],
    ["git@host:repo", "repo"],
  ])("derives the folder of %s", (url, expected) => {
    expect(cloneDirectoryName(url)).toBe(expected);
  });
});

describe("parseUnmergedStages", () => {
  it("maps each stage git holds to its mode and blob", () => {
    const raw = z(
      "100644 587be6b4c3f93f93c489c0111bba5596147a26cb 1\tdel file.txt",
      "100755 b77b4eb1d946f923f61785536da9ca5af6909f06 2\tdel file.txt",
    );
    expect(parseUnmergedStages(raw)).toEqual(
      new Map([
        [1, { mode: "100644", blob: "587be6b4c3f93f93c489c0111bba5596147a26cb" }],
        [2, { mode: "100755", blob: "b77b4eb1d946f923f61785536da9ca5af6909f06" }],
      ]),
    );
  });

  it("reads nothing from an empty answer", () => {
    expect(parseUnmergedStages("").size).toBe(0);
  });
});

describe("mergeSourceOf", () => {
  it("names what the merge brings in", () => {
    expect(mergeSourceOf("Merge branch 'feature'\n\n# Conflicts:")).toBe("feature");
    expect(mergeSourceOf("Merge branch 'feature' into develop")).toBe("feature");
    expect(mergeSourceOf("Merge remote-tracking branch 'origin/x'")).toBe("origin/x");
    expect(mergeSourceOf("Merge tag 'v1.0'")).toBe("v1.0");
  });

  it("lists every branch an octopus merge brings in", () => {
    expect(mergeSourceOf("Merge branches 'a', 'b' and 'c' into main")).toBe("a, b, c");
  });

  it("names nothing in another message", () => {
    expect(mergeSourceOf('Revert "x"')).toBeNull();
  });
});

describe("parseWorktrees", () => {
  const raw = [
    "worktree C:/dev/app",
    "HEAD a1",
    "branch refs/heads/main",
    "",
    "worktree C:/dev/app-feature",
    "HEAD b2",
    "branch refs/heads/feature/x",
    "locked on a stick",
    "",
    "worktree C:/dev/app-old",
    "HEAD c3",
    "detached",
    "prunable gitdir file points to non-existent location",
    "",
    "",
  ].join("\0");

  it("reads each worktree, the first as the main one", () => {
    expect(parseWorktrees(raw, "C:/dev/app-feature")).toEqual([
      {
        path: "C:/dev/app",
        head: "a1",
        branch: "main",
        isMain: true,
        isCurrent: false,
        locked: false,
        prunable: false,
      },
      {
        path: "C:/dev/app-feature",
        head: "b2",
        branch: "feature/x",
        isMain: false,
        isCurrent: true,
        locked: true,
        prunable: false,
      },
      {
        path: "C:/dev/app-old",
        head: "c3",
        branch: null,
        isMain: false,
        isCurrent: false,
        locked: false,
        prunable: true,
      },
    ]);
  });

  it("finds the current one whatever the separators and the drive letter's case", () => {
    const current = parseWorktrees(raw, "c:\\dev\\app\\").filter((w) => w.isCurrent);
    expect(current.map((w) => w.path)).toEqual(["C:/dev/app"]);
  });

  it("has no HEAD before the first commit", () => {
    const [worktree] = parseWorktrees(
      ["worktree /repo", `HEAD ${"0".repeat(40)}`, "branch refs/heads/main", "", ""].join("\0"),
      "/repo",
    );
    expect(worktree?.head).toBeNull();
  });
});

describe("withWorktrees", () => {
  const branch = (name: string) => ({
    name,
    sha: "c1",
    upstream: null,
    ahead: 0,
    behind: 0,
    upstreamGone: false,
    lastCommitAt: 0,
    tipIsMerge: false,
  });
  const worktree = (
    path: string,
    branchName: string | null,
    isCurrent: boolean,
    prunable = false,
  ) => ({
    path,
    head: "c1",
    branch: branchName,
    isMain: false,
    isCurrent,
    locked: false,
    prunable,
  });
  const refsOf = (...names: string[]) => ({
    branches: names.map(branch),
    remoteBranches: [],
    tags: [],
    defaultBranches: [],
  });

  it("marks branches checked out in another worktree, not the one here", () => {
    const refs = withWorktrees(
      refsOf("main", "feature", "free"),
      [worktree("/app", "main", false), worktree("/app-feature", "feature", true)],
      "feature",
    );

    expect(refs.branches.map((b) => [b.name, b.worktree])).toEqual([
      ["main", "/app"],
      ["feature", undefined],
      ["free", undefined],
    ]);
    expect(buildRefLabels(refs, { sha: "c1", branch: "feature" }).get("c1")?.[0]?.worktree).toBe(
      "/app",
    );
  });

  it("never marks the branch checked out here, even when no worktree reads as this one", () => {
    // The root and git's list spell the folder differently: no worktree is current.
    const refs = withWorktrees(
      refsOf("main", "feature"),
      [worktree("C:/Dev/App", "main", false), worktree("/app-feature", "feature", false)],
      "main",
    );

    expect(refs.branches.map((b) => [b.name, b.worktree])).toEqual([
      ["main", undefined],
      ["feature", "/app-feature"],
    ]);
  });

  it("does not mark the branch of a worktree whose folder is gone", () => {
    const refs = withWorktrees(
      refsOf("main", "old"),
      [worktree("/app", "main", true), worktree("/app-old", "old", false, true)],
      "main",
    );

    expect(refs.branches.every((b) => b.worktree === undefined)).toBe(true);
  });
});

describe("splitCommitMessage", () => {
  it("takes the first line as summary and the rest, without blank lines around it, as description", () => {
    expect(splitCommitMessage("Fix bug\n\nDetails\nmore\n\n")).toEqual({
      summary: "Fix bug",
      description: "Details\nmore",
    });
    expect(splitCommitMessage("Only a summary\n")).toEqual({
      summary: "Only a summary",
      description: "",
    });
  });
});
