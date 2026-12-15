import { Injectable } from "@angular/core";
import { detectGitDiffLanguage, GitDiffLanguageLoader } from "./git-diff-languages";
import { GitRepositoryService } from "./git-repository.service";
import { GitFile } from "./model/git-model";
import { GitPatch, parseGitPatch } from "./model/git-patch";

export type GitDiffContent = {
  readonly original: string;
  readonly modified: string;
  /** How to highlight the file; undefined for plain text. */
  readonly language: GitDiffLanguageLoader | undefined;
};

export type GitConflictContent = {
  /** The working file, empty when it is not there. */
  readonly text: string;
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
const NOTHING: GitSide = { text: "", truncated: false };

/** A file's text as it was read, and whether the file is longer. */
type GitSide = { readonly text: string; readonly truncated: boolean };
const BLOB_TIMEOUT_MS = 10_000;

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

    let original = NOTHING;
    let modified = NOTHING;
    if (source.kind === "unstaged") {
      original = added ? NOTHING : await this.readBlob(`:0:${before}`);
      modified = deleted
        ? NOTHING
        : await this.readWorkingFile(file.path, TRUNCATE_THRESHOLD_BYTES);
    } else if (source.kind === "staged") {
      original = file.status === "A" ? NOTHING : await this.readBlob(`HEAD:${before}`);
      modified = deleted ? NOTHING : await this.readBlob(`:0:${file.path}`);
    } else {
      original =
        added || !source.parent ? NOTHING : await this.readBlob(`${source.parent}:${before}`);
      modified = deleted ? NOTHING : await this.readBlob(`${source.sha}:${file.path}`);
    }

    return { original: marked(original), modified: marked(modified), language };
  }

  /**
   * The same change as git's own patch, hunk by hunk. An untracked file has
   * none: git knows no previous version to diff against.
   */
  async loadPatch(source: GitTextSource): Promise<GitPatch> {
    const { file } = source;
    if (file.status === "?") return { header: [], hunks: [], binary: false };
    const args =
      source.kind === "commit"
        ? [...(source.parent ? [source.parent] : ["--root"]), source.sha]
        : source.kind === "staged"
          ? ["--cached"]
          : [];
    const paths = file.oldPath ? [file.oldPath, file.path] : [file.path];
    const result = await this.repository.run(
      ["diff", "--no-color", "--no-ext-diff", "--find-renames", ...args, "--", ...paths],
      BLOB_TIMEOUT_MS,
    );
    return parseGitPatch(result?.exitCode === 0 ? result.stdout : "");
  }

  /**
   * A conflicted file as the working tree has it, with its conflict markers,
   * and which sides still have a version of it (one may have deleted it).
   */
  async loadConflict(path: string): Promise<GitConflictContent> {
    const [text, stages] = await Promise.all([
      this.readWorkingText(path),
      this.repository.loadConflictStages(path),
    ]);
    return { text, hasBase: stages.has(1), hasOurs: stages.has(2), hasTheirs: stages.has(3) };
  }

  /** A git object read in the bound session; empty when it does not exist. */
  private async readBlob(revision: string): Promise<GitSide> {
    const result = await this.repository.run(
      ["cat-file", "-p", revision],
      BLOB_TIMEOUT_MS,
      undefined,
      undefined,
      TRUNCATE_THRESHOLD_BYTES,
    );
    if (result?.exitCode !== 0) return NOTHING;
    return { text: result.stdout, truncated: result.truncated === true };
  }

  /** A file as the working tree has it, to show; empty when it is not there. */
  private async readWorkingText(path: string): Promise<string> {
    return marked(await this.readWorkingFile(path));
  }

  /**
   * A file as the working tree has it, at most `maxBytes` of it; empty when
   * it is not there. Without a limit it still ends where a reply does, and
   * says so.
   */
  async readWorkingFile(path: string, maxBytes?: number): Promise<GitSide> {
    const session = this.repository.currentSession();
    const root = this.repository.root();
    if (!session || !root) return NOTHING;
    // git prints forward slashes on every platform; normalizePath handles both forms.
    return session.fs
      .readTextFile(session.fs.normalizePath(`${root}/${path}`), maxBytes)
      .then((file) => ({ text: file.content, truncated: file.truncated }))
      .catch(() => NOTHING);
  }
}

/** The side as it is shown: one that is longer says so at its end. */
function marked(side: GitSide): string {
  return side.truncated ? `${side.text}${TRUNCATED_MARK}` : side.text;
}
