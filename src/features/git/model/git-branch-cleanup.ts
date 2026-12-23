import { isDefaultBranch, shortName } from "./git-branch-sort";
import { GitBranch, GitHead, GitRefs, GitRemoteBranch } from "./git-model";
import { folderName } from "./git-parsers";

/**
 * What a branch's age is measured against: the newest commit on any branch,
 * so in an old repository nobody works on any more not every branch looks old.
 */
export function ageReference(refs: GitRefs): number {
  let newest = 0;
  for (const branch of [...refs.branches, ...refs.remoteBranches]) {
    newest = Math.max(newest, branch.lastCommitAt);
  }
  return newest;
}

/** How much older a commit is than `reference`, short: "3 d", "5 mo", "2 y". */
export function formatAge(seconds: number, reference: number): string {
  const days = Math.max(0, Math.floor((reference - seconds) / (24 * 60 * 60)));
  if (days < 30) return `${days} d`;
  if (days < 365) return `${Math.floor(days / 30)} mo`;
  return `${Math.floor(days / 365)} y`;
}

/** Why a branch is never offered for a bulk delete, or null when it may go. */
export function keptReason(
  branch: GitBranch | GitRemoteBranch,
  refs: GitRefs,
  head: GitHead,
): string | null {
  if (!("remote" in branch)) {
    if (shortName(branch) === head.branch) return "checked out";
    // Git refuses to delete a branch another worktree has checked out.
    if (branch.worktree) return `in worktree ${folderName(branch.worktree)}`;
  }
  return isDefaultBranch(branch, refs) ? "default branch" : null;
}

/**
 * The remote branches to delete along with the local branches `names`: the
 * existing upstreams that may be deleted and that no other local branch still
 * tracks. Each one once, however many of the branches track it.
 */
export function remoteBranchesToDelete(
  names: ReadonlyArray<string>,
  refs: GitRefs,
  head: GitHead,
): GitRemoteBranch[] {
  const going = new Set(names);
  return refs.remoteBranches.filter((remoteBranch) => {
    const trackers = refs.branches.filter((branch) => branch.upstream === remoteBranch.name);
    return (
      trackers.some((branch) => going.has(branch.name)) &&
      trackers.every((branch) => going.has(branch.name)) &&
      !keptReason(remoteBranch, refs, head)
    );
  });
}

/** Remote branches grouped by their remote, one push each. */
export function byRemote(remoteBranches: ReadonlyArray<GitRemoteBranch>): Map<string, string[]> {
  const groups = new Map<string, string[]>();
  for (const branch of remoteBranches) {
    const group = groups.get(branch.remote) ?? [];
    group.push(branch.shortName);
    groups.set(branch.remote, group);
  }
  return groups;
}
