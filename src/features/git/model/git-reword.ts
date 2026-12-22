import type { GitCommit } from "./git-model";

/** A commit as git stores it, as far as writing it anew needs it. */
export type GitRawCommit = {
  readonly sha: string;
  readonly tree: string;
  readonly parents: ReadonlyArray<string>;
  /** Name, address and time as in the commit, not taken apart. */
  readonly author: string;
  readonly committer: string;
  readonly message: string;
  /** Written anew, it loses its signature. */
  readonly signed: boolean;
};

/** Where the commits written anew are kept until HEAD moves to them. */
export const REWORD_REF = "refs/cogno/reword";

/** Whether `sha` is `head` or a commit before it, as far as `commits` (newest first) reach. */
export function isInHistory(
  commits: ReadonlyArray<Pick<GitCommit, "sha" | "parents">>,
  head: string | null,
  sha: string,
): boolean {
  if (head === null) return false;
  const reached = new Set([head]);
  for (const commit of commits) {
    if (!reached.has(commit.sha)) continue;
    if (commit.sha === sha) return true;
    for (const parent of commit.parents) reached.add(parent);
  }
  return reached.has(sha);
}

/**
 * The commits in the output of `git cat-file --batch`. Null when one of them
 * would not come out the same again: its text is not UTF-8.
 */
export function parseRawCommits(output: string): GitRawCommit[] | null {
  // Git counts in bytes. Text that was not UTF-8 has other lengths by now, so
  // the next header is not where it should be.
  const bytes = new TextEncoder().encode(output);
  const decoder = new TextDecoder();
  const commits: GitRawCommit[] = [];
  let position = 0;
  while (position < bytes.length) {
    const lineEnd = bytes.indexOf(10, position);
    if (lineEnd === -1) return null;
    const header = /^([0-9a-f]+) commit (\d+)$/.exec(
      decoder.decode(bytes.subarray(position, lineEnd)),
    );
    if (!header) return null;
    const end = lineEnd + 1 + Number(header[2]);
    if (bytes[end] !== 10) return null;
    const commit = parseRawCommit(
      header[1] as string,
      decoder.decode(bytes.subarray(lineEnd + 1, end)),
    );
    if (!commit) return null;
    commits.push(commit);
    position = end + 1;
  }
  return commits;
}

function parseRawCommit(sha: string, text: string): GitRawCommit | null {
  const split = text.indexOf("\n\n");
  const headers = (split === -1 ? text : text.slice(0, split)).split("\n");
  const valuesOf = (name: string) =>
    headers
      .filter((line) => line.startsWith(`${name} `))
      .map((line) => line.slice(name.length + 1));
  const [tree] = valuesOf("tree");
  const [author] = valuesOf("author");
  const [committer] = valuesOf("committer");
  if (!tree || !author || !committer || valuesOf("encoding").length > 0) return null;
  return {
    sha,
    tree,
    parents: valuesOf("parent"),
    author,
    committer,
    message: split === -1 ? "" : text.slice(split + 2),
    signed: headers.some((line) => line.startsWith("gpgsig")),
  };
}

/**
 * The input for `git fast-import` that writes `commits` anew, the first one
 * with `message`: the same files, authors and times, each on the new version
 * of its parents. Parents come before their children. Git answers with the
 * new sha of the first commit and of the last.
 */
export function buildRewordImport(commits: ReadonlyArray<GitRawCommit>, message: string): string {
  const marks = new Map(commits.map((commit, index) => [commit.sha, `:${index + 1}`]));
  const encoder = new TextEncoder();
  const written = commits.map((commit, index) => {
    const text = index === 0 ? `${message}\n` : commit.message;
    return [
      `commit ${REWORD_REF}`,
      `mark :${index + 1}`,
      `author ${commit.author}`,
      `committer ${commit.committer}`,
      `data ${encoder.encode(text).length}`,
      text,
      ...commit.parents.map(
        (parent, at) => `${at === 0 ? "from" : "merge"} ${marks.get(parent) ?? parent}`,
      ),
      `M 040000 ${commit.tree} ""`,
      "",
    ].join("\n");
  });
  return `feature done\n${written.join("")}get-mark :1\nget-mark :${commits.length}\ndone\n`;
}
