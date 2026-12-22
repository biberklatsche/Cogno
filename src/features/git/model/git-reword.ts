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
  /** It has more than the above, lost when it is written anew: a signature, or that of a merged tag. */
  readonly hasExtras: boolean;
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

const REWRITTEN_HEADERS = /^(tree|parent|author|committer) /;

/** Whether the commit in `raw`, as `git cat-file commit` prints it, is signed. */
export function isSigned(raw: string): boolean {
  return headersOf(raw).some((line) => line.startsWith("gpgsig"));
}

/** The parents of the commit in `raw`, also those a shallow clone does not have. */
export function parentsOf(raw: string): string[] {
  return valuesOf(headersOf(raw), "parent");
}

function valuesOf(headers: ReadonlyArray<string>, name: string): string[] {
  return headers
    .filter((line) => line.startsWith(`${name} `))
    .map((line) => line.slice(name.length + 1));
}

/** The header lines of a commit; one that starts with a space continues the one before. */
function headersOf(raw: string): string[] {
  const end = raw.indexOf("\n\n");
  return (end === -1 ? raw : raw.slice(0, end)).split("\n");
}

/**
 * The commits in the output of `git cat-file --batch`. Null when one of them
 * would not come out the same again: its text is not UTF-8.
 */
export function parseRawCommits(output: string): GitRawCommit[] | null {
  // What could not be decoded, even where it happens to be as long as before.
  if (output.includes("\uFFFD")) return null;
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
  const headers = headersOf(text);
  const [tree] = valuesOf(headers, "tree");
  const [author] = valuesOf(headers, "author");
  const [committer] = valuesOf(headers, "committer");
  if (!tree || !author || !committer || valuesOf(headers, "encoding").length > 0) return null;
  return {
    sha,
    tree,
    parents: valuesOf(headers, "parent"),
    author,
    committer,
    message: split === -1 ? "" : text.slice(split + 2),
    hasExtras: headers.some((line) => !line.startsWith(" ") && !REWRITTEN_HEADERS.test(line)),
  };
}

/** A time zone `git fast-import` takes as it is: up to 14 hours. */
const COMMON_ZONE = / [+-](0\d{3}|1[0-3]\d{2}|1400)$/;

/**
 * How `git fast-import` is to read the times of `commits`. The format that
 * takes any time zone is only known to git 2.28 and later, so it is asked for
 * only where a commit needs it.
 */
export function importDateFormat(commits: ReadonlyArray<GitRawCommit>): string {
  const isCommon = commits.every(
    ({ author, committer }) => COMMON_ZONE.test(author) && COMMON_ZONE.test(committer),
  );
  return isCommon ? "raw" : "raw-permissive";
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
