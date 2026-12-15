import { computed, DestroyRef, Injectable, signal } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { CommandRunnerResultContract } from "@cogno/core/api/command-runner-port";
import { BoundSessionHandle, SessionApi, SessionHandle } from "@cogno/core/api/session-api";
import { TerminalMonitorPort } from "@cogno/core/api/terminal-monitor-port";
import { AppWindow } from "@cogno/platform";
import { ShellContextContract } from "@cogno/shared/domain";
import { catchError, EMPTY, filter, merge, Observable, Subject, Subscription } from "rxjs";
import { GitAvailability } from "./git-availability";
import {
  answerOf,
  classifyRootFailure,
  GitError,
  GitRunOptions,
  READ_TIMEOUT_MS,
  runGit,
} from "./git-run";
import { countChanges } from "./model/git-change-counts";
import { layoutGraph } from "./model/git-graph";
import {
  GitCommit,
  GitCommitDetail,
  GitHead,
  GitIncoming,
  GitOperation,
  GitRecentCommit,
  GitRefs,
  GitRemote,
  GitStash,
  GitStatus,
  GitWorktree,
} from "./model/git-model";
import {
  branchOfRef,
  buildRefLabels,
  COMMIT_DETAIL_FORMAT,
  GitConflictStages,
  LOG_FORMAT,
  mergeSourceOf,
  parseCommitDetail,
  parseCutLog,
  parseGitStatus,
  parseLog,
  parseNameStatus,
  parseRefs,
  parseStashes,
  parseUnmergedStages,
  parseWorktrees,
  REF_FORMAT,
  STASH_FORMAT,
  withWorktrees,
} from "./model/git-parsers";
import { machineKey } from "./model/machine-key";

type StoppedOperation = {
  readonly operation: GitOperation;
  readonly incoming: GitIncoming | null;
  /** The branch a rebase moves: until it is done, HEAD is on none. */
  readonly rebasing: string | null;
};

/** The commit count the graph loads first and adds per "load more". */
const GIT_LOG_PAGE_SIZE = 1000;

const EMPTY_STATUS: GitStatus = { staged: [], unstaged: [], untracked: [], conflicted: [] };
const EMPTY_REFS: GitRefs = { branches: [], remoteBranches: [], tags: [], defaultBranches: [] };

/** Files in the git dir that say which operation git stopped in. */
const OPERATION_MARKERS: ReadonlyArray<readonly [string, GitOperation]> = [
  ["rebase-merge/head-name", "rebase"],
  ["rebase-apply/head-name", "rebase"],
  ["MERGE_HEAD", "merge"],
  ["CHERRY_PICK_HEAD", "cherry-pick"],
  ["REVERT_HEAD", "revert"],
];

/**
 * The most that is read of the log, the changes and the refs: what a reply
 * holds, some ten thousand of each. The rest is left out and said.
 */
const LIST_OUTPUT_BYTES = 2 * 1024 * 1024;

type GitRunner = (
  args: ReadonlyArray<string>,
  timeoutMs?: number,
  options?: GitRunOptions,
) => Promise<CommandRunnerResultContract | null>;

/**
 * The repository an action was started in and the terminal its git runs from.
 * An action of several steps holds on to it, so a later step never lands in
 * the repository the panel shows by then.
 */
export interface GitPlace {
  /** The repository's `key`; null without one. */
  readonly key: string | null;
  readonly root: string | null;
  /** Where git runs; undefined without a terminal. */
  readonly shellContext: ShellContextContract | undefined;
  /** What was known of it when the action started. */
  readonly refs: GitRefs;
  readonly head: GitHead;
  readonly remotes: ReadonlyArray<GitRemote>;
  /** Git in the repository root; null when there is none or its terminal is gone. */
  readonly run: GitRunner;
  /** Git in the terminal's cwd, without a repository (clone, init). */
  readonly runInCwd: GitRunner;
  loadConflictStages(path: string): Promise<GitConflictStages>;
}

/**
 * The repository of the terminal the panel is bound to (the focused one,
 * ARCHITECTURE.md 3): its root, HEAD, working tree, refs, stashes and commit
 * graph. Everything is read with git in the bound session, so it is correct in
 * the session's own shell context, and re-read when the binding moves, the
 * session's cwd changes, a command in it finishes, the window regains focus or
 * the git dir changes on disk (a commit, fetch or checkout from another
 * terminal, an editor or another git client). The working tree is not watched:
 * that would cost a watch per directory on Linux; the focus change covers it.
 */
@Injectable({ providedIn: "root" })
export class GitRepositoryService {
  /** The repository shown: its root, and the machine (`machineKey`) it lies on. */
  private readonly shownSignal = signal<{ root: string; machine: string } | null>(null);
  private readonly headSignal = signal<GitHead>({ sha: null, branch: null });
  private readonly statusSignal = signal<GitStatus>(EMPTY_STATUS);
  private readonly statusCutSignal = signal(false);
  private readonly refsSignal = signal<GitRefs>(EMPTY_REFS);
  private readonly refsCutSignal = signal(false);
  private readonly remotesSignal = signal<ReadonlyArray<GitRemote>>([]);
  private readonly stashesSignal = signal<ReadonlyArray<GitStash>>([]);
  private readonly worktreesSignal = signal<ReadonlyArray<GitWorktree>>([]);
  private readonly worktreeChangesSignal = signal<ReadonlyMap<string, number>>(new Map());
  /** The read of the other worktrees' changes asked for while one runs; only it runs next. */
  private worktreeChangesNext: (() => Promise<void>) | null = null;
  private worktreeChangesReading = false;
  private readonly commitsSignal = signal<ReadonlyArray<GitCommit>>([]);
  private readonly stoppedSignal = signal<StoppedOperation | null>(null);
  private readonly errorSignal = signal<GitError | null>(null);
  private readonly errorDetailSignal = signal<string | null>(null);
  private readonly logErrorSignal = signal<string | null>(null);
  private readonly loadingSignal = signal(false);
  /** The repository at the root was read once; a refresh after that is not a first read. */
  private readonly readOnceSignal = signal(false);
  private readonly logLimitSignal = signal(GIT_LOG_PAGE_SIZE);
  private readonly hasMoreCommitsSignal = signal(false);

  readonly root = computed(() => this.shownSignal()?.root ?? null);
  /** Tells repositories apart: the same root on another machine is another one. */
  readonly key = computed(() => {
    const shown = this.shownSignal();
    return shown && keyOf(shown);
  });
  readonly head = this.headSignal.asReadonly();
  readonly status = this.statusSignal.asReadonly();
  /** There are more changes than `status` holds. */
  readonly statusCut = this.statusCutSignal.asReadonly();
  readonly refs = this.refsSignal.asReadonly();
  /** There are more refs than `refs` holds; git lists branches first and tags last. */
  readonly refsCut = this.refsCutSignal.asReadonly();
  readonly remotes = this.remotesSignal.asReadonly();
  readonly stashes = this.stashesSignal.asReadonly();
  /** All worktrees of the repository, the main one first; this one is `isCurrent`. */
  readonly worktrees = this.worktreesSignal.asReadonly();
  /** How many files differ in each other worktree that has changes, by its path. */
  readonly worktreeChanges = this.worktreeChangesSignal.asReadonly();
  readonly commits = this.commitsSignal.asReadonly();
  readonly operation = computed(() => this.stoppedSignal()?.operation ?? null);
  readonly incoming = computed(() => this.stoppedSignal()?.incoming ?? null);
  /** What is checked out, to show: the branch, also while it is rebased, or else the commit. */
  readonly headName = computed(() => {
    const { branch, sha } = this.headSignal();
    return branch ?? this.stoppedSignal()?.rebasing ?? `HEAD ${sha?.slice(0, 7) ?? ""}`.trim();
  });
  readonly error = this.errorSignal.asReadonly();
  /** What git said when it failed: shown with the error, so the user can act on it. */
  readonly errorDetail = this.errorDetailSignal.asReadonly();
  /** Why the commit graph could not be read, while the rest of the repository could. */
  readonly logError = this.logErrorSignal.asReadonly();
  readonly loading = this.loadingSignal.asReadonly();
  /** The repository is read for the first time: nothing of it is there to show yet. */
  readonly reading = computed(() => this.loadingSignal() && !this.readOnceSignal());
  readonly hasMoreCommits = this.hasMoreCommitsSignal.asReadonly();

  readonly refLabels = computed(() => buildRefLabels(this.refsSignal(), this.headSignal()));
  readonly graph = computed(() => layoutGraph(this.commitsSignal(), this.headSignal().sha));
  readonly changeCount = computed(() => {
    const status = this.statusSignal();
    return (
      status.staged.length +
      status.unstaged.length +
      status.untracked.length +
      status.conflicted.length
    );
  });
  /** The checked-out branch with its upstream, when HEAD is on a branch. */
  readonly currentBranch = computed(() => {
    const branch = this.headSignal().branch;
    return branch ? (this.refsSignal().branches.find((b) => b.name === branch) ?? null) : null;
  });

  private boundSession: BoundSessionHandle | null = null;
  private sessions: ReadonlyArray<SessionHandle> = [];
  private gitDir: string | null = null;
  private gitDirWatch: Subscription | null = null;
  private active = false;
  private refreshInFlight = false;
  private refreshPending = false;
  private contextPending = false;
  private readonly explicitRefreshes = new Subject<void>();
  /**
   * The panel asked for a re-read itself - after a commit, a stash, the
   * Refresh button - rather than because of something in the terminal.
   * Anything else that reads this repository has no terminal event to go by
   * then and follows this.
   */
  readonly explicitRefreshes$: Observable<void> = this.explicitRefreshes.asObservable();

  constructor(
    sessionApi: SessionApi,
    terminalMonitor: TerminalMonitorPort,
    appWindow: AppWindow,
    private readonly availability: GitAvailability,
    destroyRef: DestroyRef,
  ) {
    sessionApi.boundSession$.pipe(takeUntilDestroyed(destroyRef)).subscribe((boundSession) => {
      this.boundSession = boundSession.status === "active" ? boundSession.session : null;
      // What is shown stays until the next repository is read, but never
      // across machines: what is clicked there would happen on the new one.
      if (this.boundSession && this.root() && !this.isOnRootsMachine(this.boundSession)) {
        this.clear(null);
      }
      this.requestAutomaticRefresh(true);
    });
    sessionApi.sessions$.pipe(takeUntilDestroyed(destroyRef)).subscribe((sessions) => {
      this.sessions = sessions;
    });
    sessionApi.cwdChanges$.pipe(takeUntilDestroyed(destroyRef)).subscribe(() => {
      this.requestAutomaticRefresh(true);
    });
    // A command that finished in the bound terminal (a `git commit` typed there) may have
    // changed the repository.
    terminalMonitor.activity$
      .pipe(
        filter(
          (event) => !event.isBusy && event.terminalId === this.boundSession?.identity.terminalId,
        ),
        takeUntilDestroyed(destroyRef),
      )
      .subscribe(() => {
        this.requestAutomaticRefresh(false);
      });
    appWindow.onFocusChanged$
      .pipe(
        filter((focused) => focused),
        takeUntilDestroyed(destroyRef),
      )
      .subscribe(() => {
        this.requestAutomaticRefresh(false);
      });
    destroyRef.onDestroy(() => this.stop());
  }

  start(): void {
    if (this.active) return;
    this.active = true;
    this.availability.reset();
    this.requestRefresh(true);
  }

  stop(): void {
    this.active = false;
    this.unwatchGitDir();
  }

  refresh(): Promise<void> {
    this.availability.reset();
    this.explicitRefreshes.next();
    return this.requestRefresh(false);
  }

  loadMoreCommits(): Promise<void> {
    this.logLimitSignal.update((limit) => limit + GIT_LOG_PAGE_SIZE);
    return this.requestRefresh(false);
  }

  /** The repository shown right now, to act on (`GitPlace`). */
  here(): GitPlace {
    const shown = this.shownSignal();
    const terminalId = this.boundSession?.identity.terminalId;
    // From the directory: the bound handle refuses once the focus moved on.
    const session = this.sessions.find((each) => each.terminalId === terminalId);
    const runInCwd: GitRunner = async (args, timeoutMs = READ_TIMEOUT_MS, options) =>
      session ? runGit(session, args, timeoutMs, options) : null;
    const run: GitRunner = async (args, timeoutMs, options) => {
      // The terminal may have gone to another machine meanwhile (`ssh`, WSL).
      if (!shown || !session || machineKey(session.shellContext) !== shown.machine) return null;
      return runInCwd(["-C", shown.root, ...args], timeoutMs, options);
    };
    return {
      key: this.key(),
      root: shown?.root ?? null,
      shellContext: session?.shellContext,
      refs: this.refsSignal(),
      head: this.headSignal(),
      remotes: this.remotesSignal(),
      run,
      runInCwd,
      loadConflictStages: (path) => conflictStagesOf(run, path),
    };
  }

  /** The session git runs in right now; null without a bound session. */
  currentSession(): BoundSessionHandle | null {
    return this.boundSession;
  }

  /**
   * Run git in the repository root of the bound session. Null when there is no
   * repository, when it lies on another machine than the session runs on now,
   * or when the session refused (focus moved, unknown context).
   */
  async run(
    args: ReadonlyArray<string>,
    timeoutMs = READ_TIMEOUT_MS,
    options?: GitRunOptions,
  ): Promise<CommandRunnerResultContract | null> {
    const root = this.root();
    const session = this.boundSession;
    if (!session || !root || !this.isOnRootsMachine(session)) return null;
    return runGit(session, ["-C", root, ...args], timeoutMs, options);
  }

  private isOnRootsMachine(session: BoundSessionHandle): boolean {
    return machineKey(session.shellContext) === this.shownSignal()?.machine;
  }

  /** The full message of a commit, as written; null when git cannot say. */
  async loadCommitMessage(ref: string): Promise<string | null> {
    const result = await this.run(["log", "-1", "--format=%B", ref]);
    return result?.exitCode === 0 ? result.stdout.trimEnd() : null;
  }

  /**
   * The newest `limit` commits of HEAD, each marked when `upstreamSha` does not
   * reach it. Asked of git, not taken from the graph: its log is shared by all
   * branches and may not reach back to HEAD or the upstream. Null when git
   * could not tell.
   */
  async loadRecentCommits(
    upstreamSha: string | null,
    limit: number,
  ): Promise<GitRecentCommit[] | null> {
    const [log, unpushed] = await Promise.all([
      this.run(["log", `-n${limit}`, `--format=${LOG_FORMAT}`, "HEAD"]),
      // Both lists come newest first, so an unpushed commit among the first
      // `limit` of HEAD is among the first `limit` unpushed ones too.
      upstreamSha ? this.run(["rev-list", `-n${limit}`, `${upstreamSha}..HEAD`]) : null,
    ]);
    if (log?.exitCode !== 0 || (unpushed && unpushed.exitCode !== 0)) return null;
    const notPushed = new Set(unpushed?.stdout.split("\n").filter(Boolean) ?? []);
    return parseLog(log.stdout).map((commit) => ({
      commit,
      unpushed: notPushed.has(commit.sha),
    }));
  }

  async loadCommitDetail(sha: string): Promise<GitCommitDetail | null> {
    const show = await this.run(["show", "-s", `--format=${COMMIT_DETAIL_FORMAT}`, sha]);
    if (!show || show.exitCode !== 0) return null;
    const firstParent = show.stdout.split("\x1f")[1]?.split(" ")[0] ?? "";
    // Diff against the first parent, so a merge shows what it brought into the branch.
    const diffArgs = firstParent
      ? ["diff-tree", "-r", "-z", "--name-status", "-M", firstParent, sha]
      : ["diff-tree", "-r", "-z", "--name-status", "--root", "--no-commit-id", sha];
    return withFiles(parseCommitDetail(show.stdout), await this.run(diffArgs));
  }

  /** The versions of a conflicted path in the index; empty when git cannot say. */
  async loadConflictStages(path: string): Promise<GitConflictStages> {
    return conflictStagesOf((args) => this.run(args), path);
  }

  private requestAutomaticRefresh(resolveContext: boolean): void {
    if (!this.active) return;
    const session = this.boundSession;
    if (session && this.availability.isMissing(machineKey(session.shellContext))) {
      // Not asked again, but said: what is shown may be of another machine.
      if (!this.root()) this.clear("not_installed");
      return;
    }
    this.requestRefresh(resolveContext);
  }

  /**
   * Coalesces requests: one that comes in while a refresh runs - a focus
   * switch, a cd, a finished command - is not dropped but runs once the
   * current one is done. `resolveContext` re-derives the repository root.
   */
  private async requestRefresh(resolveContext: boolean): Promise<void> {
    if (resolveContext) this.contextPending = true;
    if (this.refreshInFlight) {
      this.refreshPending = true;
      return;
    }
    this.refreshInFlight = true;
    try {
      do {
        this.refreshPending = false;
        const withContext = this.contextPending;
        this.contextPending = false;
        await this.load(withContext);
      } while (this.refreshPending);
    } finally {
      this.refreshInFlight = false;
    }
  }

  private async load(resolveContext: boolean): Promise<void> {
    const session = this.boundSession;
    if (!session) {
      this.clear(null);
      return;
    }
    this.loadingSignal.set(true);
    try {
      if (resolveContext || !this.root()) {
        const resolved = await this.resolveRoot(session);
        if (!resolved || session !== this.boundSession) return;
      }
      await this.loadRepository(session);
    } finally {
      this.loadingSignal.set(false);
    }
  }

  private async resolveRoot(session: BoundSessionHandle): Promise<boolean> {
    // Runs in the session's cwd to find the repository it is in.
    const outcome = await session.run({
      executable: "git",
      args: ["rev-parse", "--show-toplevel", "--absolute-git-dir", "--git-common-dir"],
      contextRevision: session.contextRevision,
      timeoutMs: READ_TIMEOUT_MS,
    });
    // Another terminal took focus meanwhile; the pending refresh resolves its repository.
    if (session !== this.boundSession) return false;
    if (outcome.status === "rejected") {
      // Git runs neither in an unknown context nor in a session no host
      // serves; a stale binding just retries.
      const unavailable = outcome.reason === "unknown-context" || outcome.reason === "unreachable";
      this.clear(unavailable ? "unavailable" : null);
      return false;
    }
    const machine = machineKey(session.shellContext);
    const { exitCode, stdout, stderr } = outcome.result;
    const [root, gitDir, commonDir] = stdout.split("\n").map((line) => line.trim());
    if (exitCode !== 0 || !root || !gitDir) {
      const error = classifyRootFailure(exitCode, stderr);
      if (error === "not_installed") this.availability.markMissing(machine);
      this.clear(error, error === "no_repo" ? null : stderr.trim() || null);
      return false;
    }
    const resolved = { root, machine };
    if (keyOf(resolved) !== this.key()) {
      this.logLimitSignal.set(GIT_LOG_PAGE_SIZE);
      this.commitsSignal.set([]);
      this.readOnceSignal.set(false);
    }
    this.shownSignal.set(resolved);
    this.gitDir = gitDir;
    this.watchGitDirs(session, dirsToWatch(gitDir, commonDir ?? ""));
    return true;
  }

  /**
   * Follow the git dirs of the bound session while the panel is open. Rebound
   * on every context resolution: the dirs or the session they are read in may
   * have changed. A session that refuses to watch (remote) just goes unwatched.
   */
  private watchGitDirs(session: BoundSessionHandle, dirs: ReadonlyArray<string>): void {
    this.unwatchGitDir();
    if (!this.active) return;
    this.gitDirWatch = merge(
      ...dirs.map((dir) => session.fs.watch$(dir).pipe(catchError(() => EMPTY))),
    ).subscribe(() => {
      if (this.active) this.requestRefresh(false);
    });
  }

  private unwatchGitDir(): void {
    this.gitDirWatch?.unsubscribe();
    this.gitDirWatch = null;
  }

  private async loadRepository(session: BoundSessionHandle): Promise<void> {
    const root = this.root();
    if (!root) return;
    const key = this.key();
    const git = (args: ReadonlyArray<string>, options?: GitRunOptions) =>
      runGit(session, ["-C", root, ...args], READ_TIMEOUT_MS, options);

    const [status, sha, branch, refs, remotes, stashes, stopped, listed] = await Promise.all([
      // Untracked directories as one entry each, as git shows them: listing
      // every file under an untracked build output took longer than the rest.
      git(["status", "--porcelain=v1", "-z", "--untracked-files=normal"], {
        maxOutputBytes: LIST_OUTPUT_BYTES,
      }),
      git(["rev-parse", "-q", "--verify", "HEAD"]),
      git(["symbolic-ref", "-q", "--short", "HEAD"]),
      git(["for-each-ref", `--format=${REF_FORMAT}`, "refs/heads", "refs/remotes", "refs/tags"], {
        maxOutputBytes: LIST_OUTPUT_BYTES,
      }),
      this.loadRemotes(git),
      git(["stash", "list", `--format=${STASH_FORMAT}`]),
      this.readOperation(session),
      listWorktrees(git, root),
    ]);
    // A rejection (focus moved, remote) keeps the last state; the refresh that the binding
    // change triggered reads the new one.
    if (session !== this.boundSession || !status || !sha || !branch || !refs) return;
    if (status.exitCode !== 0) {
      this.errorSignal.set("status_failed");
      this.errorDetailSignal.set(status.stderr.trim() || null);
      return;
    }

    const head: GitHead = { sha: answerOf(sha), branch: answerOf(branch) };
    const worktrees = listed ?? [];
    const parsedRefs =
      refs.exitCode === 0
        ? withWorktrees(parseRefs(wholeEntries(refs, "\n")), worktrees, head.branch)
        : EMPTY_REFS;
    this.readWorktreeChanges(async () => {
      const changes = await this.loadWorktreeChanges(git, worktrees);
      // A newer read waiting, another repository or another session: this one is out of date.
      if (this.worktreeChangesNext || session !== this.boundSession || this.key() !== key) {
        return;
      }
      this.worktreeChangesSignal.set(changes);
    });
    const log = await this.loadLog(git, head, parsedRefs);
    if (session !== this.boundSession) return;

    this.errorSignal.set(null);
    this.errorDetailSignal.set(null);
    this.statusSignal.set(parseGitStatus(wholeEntries(status, "\0")));
    this.statusCutSignal.set(status.truncated === true);
    this.headSignal.set(head);
    this.refsSignal.set(parsedRefs);
    this.refsCutSignal.set(refs.truncated === true);
    this.remotesSignal.set(remotes);
    this.stashesSignal.set(stashes?.exitCode === 0 ? parseStashes(stashes.stdout) : []);
    this.worktreesSignal.set(worktrees);
    this.stoppedSignal.set(stopped);
    if (log) {
      this.commitsSignal.set(log.commits);
      this.hasMoreCommitsSignal.set(log.hasMore);
    }
    this.readOnceSignal.set(true);
  }

  /**
   * Each remote once, with the url git fetches from: `git remote` lists the
   * names, `git remote get-url` gives the first url with `insteadOf` applied.
   */
  private async loadRemotes(
    git: (args: ReadonlyArray<string>) => Promise<CommandRunnerResultContract | null>,
  ): Promise<GitRemote[]> {
    const listed = await git(["remote"]);
    if (listed?.exitCode !== 0) return [];
    const names = listed.stdout
      .split("\n")
      .map((name) => name.trim())
      .filter(Boolean);
    const urls = await Promise.all(names.map((name) => git(["remote", "get-url", name])));
    return names.map((name, index) => {
      const url = urls[index];
      return { name, url: url?.exitCode === 0 ? url.stdout.trim() : "" };
    });
  }

  /**
   * Reads the other worktrees' changes beside the refresh, not waited for:
   * another worktree with a large tree must hold up neither the view nor an
   * operation waiting for the refresh. One read at a time; asked again
   * meanwhile, only the latest runs next, so frequent refreshes cannot pile
   * reads up.
   */
  private readWorktreeChanges(read: () => Promise<void>): void {
    this.worktreeChangesNext = read;
    if (this.worktreeChangesReading) return;
    this.worktreeChangesReading = true;
    void (async () => {
      while (this.worktreeChangesNext) {
        const next = this.worktreeChangesNext;
        this.worktreeChangesNext = null;
        await next().catch(() => undefined);
      }
      this.worktreeChangesReading = false;
    })();
  }

  /**
   * The uncommitted changes of every other worktree whose folder is there,
   * for its work in progress row in the graph; one without any is left out.
   * `--no-optional-locks` keeps git from refreshing that worktree's index: it
   * lies in the watched git dir, and a write there would start the next
   * refresh.
   */
  private async loadWorktreeChanges(
    git: (args: ReadonlyArray<string>) => Promise<CommandRunnerResultContract | null>,
    worktrees: ReadonlyArray<GitWorktree>,
  ): Promise<Map<string, number>> {
    const others = worktrees.filter((worktree) => !worktree.isCurrent && !worktree.prunable);
    const results = await Promise.all(
      others.map((worktree) =>
        git([
          "--no-optional-locks",
          "-C",
          worktree.path,
          "status",
          "--porcelain=v1",
          "-z",
          "--untracked-files=normal",
        ]),
      ),
    );
    const changes = new Map<string, number>();
    others.forEach((worktree, index) => {
      const result = results[index];
      if (result?.exitCode !== 0) return;
      const counts = countChanges(parseGitStatus(result.stdout));
      const total = counts.added + counts.modified + counts.deleted;
      if (total > 0) changes.set(worktree.path, total);
    });
    return changes;
  }

  private async loadLog(
    git: (
      args: ReadonlyArray<string>,
      options?: GitRunOptions,
    ) => Promise<CommandRunnerResultContract | null>,
    head: GitHead,
    refs: GitRefs,
  ): Promise<{ commits: GitCommit[]; hasMore: boolean } | null> {
    const hasRefs = refs.branches.length + refs.remoteBranches.length + refs.tags.length > 0;
    // Before the first commit there is nothing to log; `git log` would fail on HEAD.
    if (!head.sha && !hasRefs) return { commits: [], hasMore: false };
    const limit = this.logLimitSignal();
    const args = [
      "log",
      "--branches",
      "--remotes",
      "--tags",
      ...(head.sha ? ["HEAD"] : []),
      "--date-order",
      `-n${limit}`,
      `--format=${LOG_FORMAT}`,
    ];
    const result = await git(args, { maxOutputBytes: LIST_OUTPUT_BYTES });
    if (!result) return null;
    if (result.exitCode !== 0) {
      // Said, not shown as an empty graph: a graph with no commits in a
      // repository that has them would be read as a broken repository.
      this.logErrorSignal.set(result.stderr.trim() || "git log failed");
      return null;
    }
    this.logErrorSignal.set(null);
    // Newest first, so a log that was cut ends early but has no gaps: the
    // graph ends there, with the last whole commit.
    if (result.truncated) return { commits: parseCutLog(result.stdout), hasMore: false };
    const commits = parseLog(result.stdout);
    return { commits, hasMore: commits.length >= limit };
  }

  /** The operation git stopped in, with the commit it brings in or, for a rebase, the branch it moves. */
  private async readOperation(session: BoundSessionHandle): Promise<StoppedOperation | null> {
    const gitDir = this.gitDir;
    if (!gitDir) return null;
    const read = (name: string) =>
      session.fs
        .readTextFile(session.fs.normalizePath(`${gitDir}/${name}`))
        .then((file) => file.content)
        .catch(() => null);
    const contents = await Promise.all(OPERATION_MARKERS.map(([marker]) => read(marker)));
    for (const [index, [, operation]] of OPERATION_MARKERS.entries()) {
      const content = contents[index] ?? null;
      if (content === null) continue;
      if (operation === "rebase") {
        // The full ref; "detached HEAD" when the rebase started without a branch.
        return { operation, incoming: null, rebasing: branchOfRef(content.trim()) };
      }
      // An octopus merge lists one commit per line; the first stands for them.
      const sha = content.trim().split(/\s+/)[0] ?? "";
      const message = withoutComments((await read("MERGE_MSG")) ?? "");
      const name = operation === "merge" ? mergeSourceOf(message ?? "") : null;
      return { operation, incoming: sha ? { sha, name, message } : null, rebasing: null };
    }
    return null;
  }

  private clear(error: GitError | null, detail: string | null = null): void {
    this.unwatchGitDir();
    this.shownSignal.set(null);
    this.gitDir = null;
    this.headSignal.set({ sha: null, branch: null });
    this.statusSignal.set(EMPTY_STATUS);
    this.statusCutSignal.set(false);
    this.refsSignal.set(EMPTY_REFS);
    this.refsCutSignal.set(false);
    this.remotesSignal.set([]);
    this.stashesSignal.set([]);
    this.worktreesSignal.set([]);
    this.worktreeChangesNext = null;
    this.worktreeChangesSignal.set(new Map());
    this.commitsSignal.set([]);
    this.readOnceSignal.set(false);
    this.stoppedSignal.set(null);
    this.hasMoreCommitsSignal.set(false);
    this.logLimitSignal.set(GIT_LOG_PAGE_SIZE);
    this.logErrorSignal.set(null);
    this.errorSignal.set(error);
    this.errorDetailSignal.set(detail);
  }
}

/**
 * What to watch for changes. In a linked worktree the git dir is only that
 * worktree's slice (HEAD, index, a stopped rebase); branches, remote refs
 * and objects live in the common dir, so a commit or fetch from the main
 * worktree would go unseen. Git prints the common dir relative to the cwd
 * only when it is the worktree's own .git, so a relative one adds nothing.
 */
/** A message git prepared, without the comment lines it adds for the editor; null when empty. */
function withoutComments(text: string): string | null {
  const message = text
    .split(/\r?\n/)
    .filter((line) => !line.startsWith("#"))
    .join("\n")
    .trim();
  return message || null;
}

function dirsToWatch(gitDir: string, commonDir: string): string[] {
  const isAbsolute = commonDir.startsWith("/") || /^[A-Za-z]:[\\/]/.test(commonDir);
  if (!isAbsolute || commonDir === gitDir) return [gitDir];
  if (gitDir.startsWith(`${commonDir}/`)) return [commonDir];
  return [gitDir, commonDir];
}

/** All worktrees of the repository at `root`, as `git` lists them; null without an answer. */
async function listWorktrees(
  git: (args: ReadonlyArray<string>) => Promise<CommandRunnerResultContract | null>,
  root: string,
): Promise<GitWorktree[] | null> {
  const listed = await git(["worktree", "list", "--porcelain", "-z"]);
  return listed?.exitCode === 0 ? parseWorktrees(listed.stdout, root) : null;
}

/** The commit with the files git listed, or with why it did not: never as one without files. */
function withFiles(
  detail: GitCommitDetail | null,
  listed: CommandRunnerResultContract | null,
): GitCommitDetail | null {
  if (!detail) return null;
  if (listed?.exitCode === 0) return { ...detail, files: parseNameStatus(listed.stdout) };
  return { ...detail, filesError: listed?.stderr.trim() || "The files could not be read" };
}

async function conflictStagesOf(run: GitRunner, path: string): Promise<GitConflictStages> {
  const result = await run(["ls-files", "-u", "-z", "--", path]);
  return parseUnmergedStages(result?.exitCode === 0 ? result.stdout : "");
}

/** The output up to its last whole entry; a cut one ends in the middle of the next. */
function wholeEntries(result: CommandRunnerResultContract, end: "\n" | "\0"): string {
  if (!result.truncated) return result.stdout;
  return result.stdout.slice(0, result.stdout.lastIndexOf(end) + 1);
}

function keyOf({ root, machine }: { root: string; machine: string }): string {
  return `${machine}\0${root}`;
}
