import { sortBranches } from "./git-branch-sort";
import type { GitBranch, GitRefs, GitRemoteBranch } from "./git-model";

/** A branch to switch to. */
export type GitBranchChoice =
  | { readonly kind: "local"; readonly branch: GitBranch }
  | { readonly kind: "remote"; readonly branch: GitRemoteBranch };

/**
 * The branches to switch to whose name contains `filter`: the local ones, then
 * the remote ones no local branch stands for yet, each newest first.
 */
export function branchChoices(refs: GitRefs, filter: string): GitBranchChoice[] {
  const wanted = filter.trim().toLowerCase();
  const matches = (branch: { readonly name: string }) => branch.name.toLowerCase().includes(wanted);
  const local = new Set(refs.branches.map((branch) => branch.name));
  const remote = refs.remoteBranches.filter(
    (branch) => matches(branch) && !local.has(branch.shortName),
  );
  return [
    ...sortBranches(refs.branches.filter(matches), "date-desc", refs).map(
      (branch) => ({ kind: "local", branch }) as const,
    ),
    ...sortBranches(remote, "date-desc", refs).map(
      (branch) => ({ kind: "remote", branch }) as const,
    ),
  ];
}
