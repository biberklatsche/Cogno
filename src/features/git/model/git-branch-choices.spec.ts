import { describe, expect, it } from "vitest";
import { branchChoices } from "./git-branch-choices";
import type { GitRefs } from "./git-model";

const refs = {
  branches: [
    { name: "old", lastCommitAt: 1 },
    { name: "Feature/new", lastCommitAt: 3 },
    { name: "main", lastCommitAt: 2 },
  ],
  remoteBranches: [
    { name: "origin/main", shortName: "main", remote: "origin", lastCommitAt: 2 },
    {
      name: "origin/feature/theirs",
      shortName: "feature/theirs",
      remote: "origin",
      lastCommitAt: 9,
    },
  ],
  tags: [],
  defaultBranches: [],
} as unknown as GitRefs;
const names = (filter: string) => branchChoices(refs, filter).map(({ branch }) => branch.name);

describe("branchChoices", () => {
  it("lists local branches, then remote ones without a local branch", () => {
    expect(names("")).toEqual(["main", "Feature/new", "old", "origin/feature/theirs"]);
  });

  it("filters by any part of the name, whatever its case", () => {
    expect(names(" feature ")).toEqual(["Feature/new", "origin/feature/theirs"]);
  });
});
