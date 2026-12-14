import { GitCommit } from "./git-model";

type GitRecentCommit = {
  readonly commit: GitCommit;
  /** Not in the upstream yet: pushing would bring it there. */
  readonly unpushed: boolean;
};

/**
 * The newest `limit` commits of HEAD's history, in the order the graph lists
 * them, from the commits loaded for the graph; other branches are left out.
 * A commit the upstream does not reach is unpushed; without an upstream none
 * is marked, as nothing says where it would go.
 *
 * One pass that stops at the limit: the log lists no parent before its
 * children (`--date-order`), so whether HEAD or the upstream reaches a commit
 * is known by the time it comes.
 */
export function recentCommits(
  commits: ReadonlyArray<GitCommit>,
  headSha: string | null,
  upstreamSha: string | null,
  limit: number,
): GitRecentCommit[] {
  if (!headSha) return [];
  const inHead = new Set([headSha]);
  const inUpstream = new Set(upstreamSha ? [upstreamSha] : []);
  const recent: GitRecentCommit[] = [];
  for (const commit of commits) {
    if (recent.length === limit) break;
    if (inUpstream.has(commit.sha)) for (const parent of commit.parents) inUpstream.add(parent);
    if (!inHead.has(commit.sha)) continue;
    for (const parent of commit.parents) inHead.add(parent);
    recent.push({ commit, unpushed: !!upstreamSha && !inUpstream.has(commit.sha) });
  }
  return recent;
}
