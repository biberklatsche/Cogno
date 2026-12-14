import { describe, expect, it } from "vitest";
import { GitCommit } from "./git-model";
import { recentCommits } from "./git-recent-commits";

const commit = (sha: string, ...parents: string[]): GitCommit => ({
  sha,
  parents,
  author: "Ada",
  email: "ada@example.com",
  timestamp: 0,
  subject: sha,
});

/** As the graph lists them, newest first: `f` on another branch, `c2` and `c1` ahead of `b`. */
const commits = [
  commit("f", "b"),
  commit("c2", "c1"),
  commit("c1", "b"),
  commit("b", "a"),
  commit("a"),
];
const shas = (list: ReturnType<typeof recentCommits>) =>
  list.map(({ commit, unpushed }) => `${commit.sha}${unpushed ? "*" : ""}`);

describe("recentCommits", () => {
  it("lists HEAD's history only and marks what the upstream does not have", () => {
    expect(shas(recentCommits(commits, "c2", "b", 10))).toEqual(["c2*", "c1*", "b", "a"]);
  });

  it("stops at the limit", () => {
    expect(shas(recentCommits(commits, "c2", "b", 2))).toEqual(["c2*", "c1*"]);
  });

  it("marks nothing without an upstream, and lists nothing without a commit", () => {
    expect(shas(recentCommits(commits, "c2", null, 10))).toEqual(["c2", "c1", "b", "a"]);
    expect(recentCommits(commits, null, null, 10)).toEqual([]);
  });

  it("follows every parent of a merge", () => {
    const merged = [commit("m", "c1", "f"), ...commits];

    expect(shas(recentCommits(merged, "m", null, 10))).toEqual(["m", "f", "c1", "b", "a"]);
  });
});
