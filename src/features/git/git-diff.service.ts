import { Injectable } from "@angular/core";
import { isHostError } from "@cogno/platform/host-error";
import { SessionTextFile } from "@cogno/platform/session-files";
import { detectGitDiffLanguage, GitDiffLanguageLoader } from "./git-diff-languages";
import { GitRepositoryService } from "./git-repository.service";
import { conflictsOf, parseConflicts } from "./model/git-conflict";
import { GitFile } from "./model/git-model";
import { GitPatch, parseGitPatch } from "./model/git-patch";

export type GitDiffContent = {
  readonly original: string;
  readonly modified: string;
  /** How to highlight the file; undefined for plain text. */
  readonly language: GitDiffLanguageLoader | undefined;
};

export type GitConflictContent = {
  /** The working file, empty when it is not there or too large. */
  readonly text: string;
  /**
   * The file is longer than what can be read of it. It has no text then: a
   * part of it, saved as the resolution, would drop the rest.
   */
  readonly tooLarge: boolean;
  readonly hasBase: boolean;
  readonly hasOurs: boolean;
  readonly hasTheirs: boolean;
};

/** Where a file's two sides come from, for a diff. */
export type GitTextSource =
  | { readonly kind: "unstaged"; readonly file: GitFile }
  | { readonly kind: "staged"; readonly file: GitFile }
  | {
      readonly kind: "commit";
      readonly file: GitFile;
      readonly sha: string;
      readonly parent: string | null;
    };

/**
 * What the middle of the panel shows for a file: a diff, or for a file git
 * stopped on, the conflict to resolve (which has no two sides to diff).
 */
export type GitDiffSource = GitTextSource | { readonly kind: "conflicted"; readonly file: GitFile };

/**
 * No more of a file than this is read for a diff: huge strings never reach
 * CodeMirror, and of a file on another machine no more comes over the line.
 */
const TRUNCATE_THRESHOLD_BYTES = 500_000;
const TRUNCATED_MARK = "\n\n[... truncated — file too large ...]";
const NOTHING: SessionTextFile = { content: "", truncated: false };
const BLOB_TIMEOUT_MS = 10_000;
const FILES_AT_ONCE = 4;

@Injectable({ providedIn: "root" })
export class GitDiffService {
  constructor(private readonly repository: GitRepositoryService) {}

  /**
   * Both sides of a file, as git sees the change: unstaged is index against
   * working tree, staged is HEAD against index, a commit is its first parent
   * against the commit. A side the file does not exist on is empty.
   */
  async loadDiff(source: GitTextSource): Promise<GitDiffContent> {
    const { file } = source;
    const language = detectGitDiffLanguage(file.path);
    const before = file.oldPath ?? file.path;
    const added = file.status === "A" || file.status === "?";
    const deleted = file.status === "D";

    let original: string | null;
    let modified: () => Promise<SessionTextFile>;
    if (source.kind === "unstaged") {
      original = added ? null : `:0:${before}`;
      modified = () => this.readWorkingFile(file.path, TRUNCATE_THRESHOLD_BYTES);
    } else if (source.kind === "staged") {
      original = file.status === "A" ? null : `HEAD:${before}`;
      modified = () => this.readBlob(`:0:${file.path}`);
    } else {
      original = added || !source.parent ? null : `${source.parent}:${before}`;
      modified = () => this.readBlob(`${source.sha}:${file.path}`);
    }

    const [left, right] = await Promise.all([
      original === null ? NOTHING : this.readBlob(original),
      deleted ? NOTHING : modified(),
    ]);
    return { original: marked(left), modified: marked(right), language };
  }

  /**
   * The same change as git's own patch, hunk by hunk. An untracked file has
   * none: git knows no previous version to diff against.
   */
  async loadPatch(source: GitTextSource): Promise<GitPatch> {
    const { file } = source;
    if (file.status === "?") return { header: [], hunks: [], binary: false };
    const paths = file.oldPath ? [file.oldPath, file.path] : [file.path];
    const result = await this.repository.run(
      ["diff", "--no-color", "--no-ext-diff", "--find-renames", ...sidesOf(source), "--", ...paths],
      BLOB_TIMEOUT_MS,
    );
    const patch = parseGitPatch(result?.exitCode === 0 ? result.stdout : "");
    return result?.truncated ? { ...patch, tooLarge: true } : patch;
  }

  /**
   * A conflicted file as the working tree has it, with its conflict markers,
   * and which sides still have a version of it (one may have deleted it).
   */
  async loadConflict(path: string): Promise<GitConflictContent> {
    const [file, stages] = await Promise.all([
      this.readWorkingFile(path),
      this.repository.loadConflictStages(path),
    ]);
    return {
      text: file.truncated ? "" : file.content,
      tooLarge: file.truncated,
      hasBase: stages.has(1),
      hasOurs: stages.has(2),
      hasTheirs: stages.has(3),
    };
  }

  /**
   * Which of the files still hold conflict markers, or may: one read only in
   * part may hold them further down, and of one that could not be read (the
   * connection is gone, or another repository than `key` is shown) nobody
   * knows. Read a few at a time: whole files of a big merge at once would hold
   * up the terminals of the same connection.
   */
  async withConflictMarkers(key: string | null, paths: ReadonlyArray<string>): Promise<string[]> {
    const found: string[] = [];
    for (let start = 0; start < paths.length; start += FILES_AT_ONCE) {
      const some = paths.slice(start, start + FILES_AT_ONCE);
      const files = await Promise.all(
        some.map((path) => (key === this.repository.key() ? this.tryReadWorkingFile(path) : null)),
      );
      found.push(
        ...some.filter((_, index) => {
          const file = files[index];
          return !file || file.truncated || conflictsOf(parseConflicts(file.content)).length > 0;
        }),
      );
    }
    return found;
  }

  /** A git object read in the bound session; empty when it does not exist. */
  private async readBlob(revision: string): Promise<SessionTextFile> {
    const result = await this.repository.run(["cat-file", "-p", revision], BLOB_TIMEOUT_MS, {
      maxOutputBytes: TRUNCATE_THRESHOLD_BYTES,
    });
    if (result?.exitCode !== 0) return NOTHING;
    return { content: result.stdout, truncated: result.truncated === true };
  }

  /**
   * A file as the working tree has it, at most `maxBytes` of it; empty when
   * it is not there. Without a limit it still ends where a reply does, and
   * says so.
   */
  private async readWorkingFile(path: string, maxBytes?: number): Promise<SessionTextFile> {
    return (await this.tryReadWorkingFile(path, maxBytes)) ?? NOTHING;
  }

  /** Like `readWorkingFile`; null when nobody could look whether it is there. */
  private async tryReadWorkingFile(
    path: string,
    maxBytes?: number,
  ): Promise<SessionTextFile | null> {
    const session = this.repository.currentSession();
    const root = this.repository.root();
    if (!session || !root) return null;
    try {
      // git prints forward slashes on every platform; normalizePath handles both forms.
      return await session.fs.readTextFile(session.fs.normalizePath(`${root}/${path}`), maxBytes);
    } catch (error) {
      return isHostError(error, "io") ? NOTHING : null;
    }
  }
}

/** The side as it is shown: one that is longer says so at its end. */
function marked(side: SessionTextFile): string {
  return side.truncated ? `${side.content}${TRUNCATED_MARK}` : side.content;
}

/** What `git diff` compares for the source. */
function sidesOf(source: GitTextSource): string[] {
  if (source.kind === "commit") return [source.parent ?? "--root", source.sha];
  return source.kind === "staged" ? ["--cached"] : [];
}
