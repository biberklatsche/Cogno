import type { CommandRunnerResultContract } from "@cogno/core/api/command-runner-port";
import type { NotificationCenterPort } from "@cogno/core/api/notification-center-port";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { type GitOperations, GitOperationsService } from "./git-operations.service";
import type { GitProcessPromptService } from "./git-process-prompt.service";
import type { GitRemoteAccessService } from "./git-remote-access.service";
import type { GitRepositoryService } from "./git-repository.service";
import type { GitBranch, GitRemoteBranch } from "./model/git-model";

describe("GitOperationsService", () => {
  let answer: CommandRunnerResultContract | null;
  let run: ReturnType<typeof vi.fn>;
  let runInCwd: ReturnType<typeof vi.fn>;
  let refresh: ReturnType<typeof vi.fn>;
  let dispatch: ReturnType<typeof vi.fn>;
  let backendOs: "linux" | "windows";
  let wslDistroName: string | undefined;
  let service: GitOperations;
  /** Who answers every operation's git. */
  const answers = { prompt: vi.fn(), credential: vi.fn(), credentialRejected: vi.fn() };
  /** The origin git reported its credential as rejected for during the run. */
  let rejectedFor: string | null;
  let asked: boolean;
  let forRun: ReturnType<typeof vi.fn>;
  let openAccess: ReturnType<typeof vi.fn>;
  /** Whether the person refused a prompt during the run. */
  let refused: boolean;
  /** The stages `ls-files -u` reports for a conflicted path. */
  let stages: Map<1 | 2 | 3, { mode: string; blob: string }>;
  /** The local branches and the one checked out. */
  let localBranches: Array<Pick<GitBranch, "name" | "upstream" | "ahead" | "behind">>;
  let headBranch: string | null;
  let headSha: string | null;
  /** The other machine the session runs on, as the person calls it. */
  let machine: string | null;

  /** The `key` of the repository the panel shows. */
  let shownKey: string;

  beforeEach(() => {
    shownKey = "/repo";
    machine = null;
    answer = { stdout: "", stderr: "", exitCode: 0 };
    run = vi.fn(() => Promise.resolve(answer));
    runInCwd = vi.fn(() => Promise.resolve(answer));
    refresh = vi.fn(() => Promise.resolve());
    dispatch = vi.fn();
    openAccess = vi.fn();
    backendOs = "linux";
    wslDistroName = undefined;
    refused = false;
    rejectedFor = null;
    asked = false;
    forRun = vi.fn(() => ({
      answers,
      refused: () => refused,
      asked: () => asked,
      rejectedFor: () => rejectedFor,
    }));
    stages = new Map();
    localBranches = [{ name: "main", upstream: "origin/main", ahead: 0, behind: 0 }];
    headBranch = "dev";
    headSha = null;
    const repository = {
      refresh,
      key: () => shownKey,
      here: () => ({
        key: "/repo",
        run,
        runInCwd,
        loadConflictStages: () => Promise.resolve(stages),
        get refs() {
          return { branches: localBranches, remoteBranches: [], tags: [] };
        },
        get head() {
          return { branch: headBranch, sha: headSha };
        },
      }),
      currentSession: () => ({
        shellContext: {
          shellType: "Bash",
          backendOs,
          ...(wslDistroName ? { wslDistroName } : {}),
        },
      }),
    } as unknown as GitRepositoryService;
    service = new GitOperationsService(
      repository,
      { dispatch } as unknown as NotificationCenterPort,
      { forRun } as unknown as GitProcessPromptService,
      {
        open: openAccess,
        machine: () => Promise.resolve(machine),
      } as unknown as GitRemoteAccessService,
    ).here();
  });

  const argsOfLastRun = () => run.mock.calls.at(-1)?.[0];
  const origin = (shortName: string): GitRemoteBranch => ({
    name: `origin/${shortName}`,
    remote: "origin",
    shortName,
    sha: "c1",
    lastCommitAt: 0,
  });
  const ran = (stdout: string, exitCode = 0, stderr = ""): CommandRunnerResultContract => ({
    stdout,
    stderr,
    exitCode,
  });

  it("commits summary and description as one message and re-reads the repository", async () => {
    await service.commit("Fix bug ", " Details\nmore ");

    expect(argsOfLastRun()).toEqual(["commit", "-m", "Fix bug\n\nDetails\nmore"]);
    expect(refresh).toHaveBeenCalled();
  });

  it("reads no repository again that git did not change", async () => {
    shownKey = "/other";

    expect(await service.stageAll()).toBe("ok");

    expect(refresh).not.toHaveBeenCalled();
  });

  it("amends the last commit with the new message", async () => {
    headSha = "a1";
    answer = ran("a1\nrefs/heads/dev\n");
    await service.amend("a1", "Fix bug", "");

    expect(argsOfLastRun()).toEqual(["commit", "--amend", "-m", "Fix bug"]);
  });

  it("amends no other commit than the one the message was written for", async () => {
    answer = ran("b2\nrefs/heads/dev\n");

    expect(await service.amend("a1", "Fix bug", "")).toBe("failed");
    expect(run).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it("rewords the last commit without what is staged", async () => {
    const heads = ["a1\nrefs/heads/dev", "new1"];
    run.mockImplementation((args: string[]) =>
      Promise.resolve(ran(args[0] === "rev-parse" ? `${heads.shift()}\n` : "")),
    );
    const rewrite = { kind: "amend", head: "a1", branch: "dev" } as never;

    expect(await service.rewriter.reword(rewrite, "Better ", "")).toBe("new1");
    expect(run.mock.calls[1]?.[0]).toEqual([
      "commit",
      "--amend",
      "--only",
      "--allow-empty",
      "-m",
      "Better",
    ]);
  });

  it.each([
    ["a commit made since", "b2\nrefs/heads/dev\n"],
    ["another branch on the same commit", "a1\nrefs/heads/main\n"],
    ["the commit without its branch", "a1\nHEAD\n"],
  ])("leaves %s alone", async (_, checkedOut) => {
    answer = ran(checkedOut);

    for (const kind of ["amend", "rewrite"]) {
      const rewrite = { kind, head: "a1", branch: "dev", commits: [] } as never;
      expect(await service.rewriter.reword(rewrite, "Better", "")).toBeNull();
    }
    expect(run.mock.calls.map(([args]) => args[0])).toEqual(["rev-parse", "rev-parse"]);
    expect(dispatch).toHaveBeenCalledTimes(2);
  });

  it("rewords nothing in a shallow clone that lacks the commit before", async () => {
    headSha = "b2";
    const raw = (parent: string) => `tree 7\nparent ${parent}\nauthor A\ncommitter A\n\nm\n`;
    const answers: Record<string, string> = {
      "rev-list": "b2\n",
      "cat-file commit": raw("a1"),
      "cat-file --batch": ["a1", "b2"]
        .map((sha, index) => {
          const text = raw(["00", "a1"][index] as string);
          return `${sha} commit ${text.length}\n${text}\n`;
        })
        .join(""),
      "rev-list --no-walk=unsorted": "a1\nb2\n",
    };
    run.mockImplementation((args: string[]) =>
      Promise.resolve(ran(answers[args.slice(0, 2).join(" ")] ?? answers[args[0] ?? ""] ?? "")),
    );

    for (const sha of ["a1", "b2"]) expect(await service.rewriter.read(sha)).toBeNull();
    expect(dispatch.mock.lastCall?.[0].body).toContain("shallow clone");
    answers["rev-list --no-walk=unsorted"] = "a1 00\nb2 a1\n";
    expect(await service.rewriter.read("a1")).toMatchObject({ kind: "rewrite", branch: "dev" });
    expect(await service.rewriter.read("b2")).toMatchObject({ kind: "amend", branch: "dev" });
  });

  it("says that the last commit loses its signature, unless git signs again", async () => {
    headSha = "a1";
    let signing = "";
    const raw = "tree 7\nauthor A\ncommitter A\ngpgsig x\n\nm\n";
    run.mockImplementation((args: string[]) =>
      Promise.resolve(ran(args[0] === "cat-file" ? raw : args[0] === "config" ? signing : "")),
    );

    expect(await service.rewriter.read("a1")).toMatchObject({ losesExtras: true, pushed: false });
    signing = "true\n";
    expect(await service.rewriter.read("a1")).toMatchObject({ losesExtras: false });
  });

  it("says once that a commit cannot be read, however many questions fail", async () => {
    headSha = "a1";
    run.mockResolvedValue(null);

    expect(await service.rewriter.read("a1")).toBeNull();
    expect(dispatch).toHaveBeenCalledTimes(1);
  });

  it("knows whether another branch or a tag has the commit, besides the checked-out one", async () => {
    headSha = "a1";
    let locals = "*refs/heads/dev\n";
    run.mockImplementation((args: string[]) =>
      Promise.resolve(ran(args.includes("refs/heads") ? locals : "")),
    );

    expect(await service.rewriter.read("a1")).toMatchObject({ keptElsewhere: false });
    locals = "*refs/heads/dev\n refs/tags/v1\n";
    expect(await service.rewriter.read("a1")).toMatchObject({ keptElsewhere: true, pushed: false });
  });

  it("moves the branch to the commits written anew only from where it was read", async () => {
    const commit = (sha: string, parents: string[]) => ({
      sha,
      parents,
      tree: "7",
      message: "m\n",
      author: "A <a@b> 1 +0100",
      committer: "A <a@b> 1 +0100",
    });
    const checkedOut = "b2\nrefs/heads/dev\n";
    const rewrite = {
      kind: "rewrite",
      head: "b2",
      branch: "dev",
      commits: [commit("a1", []), commit("b2", ["a1"])],
      pushed: false,
    } as never;
    run.mockImplementation((args: string[]) =>
      Promise.resolve(ran(args[0] === "fast-import" ? "new1\nnew2\n" : checkedOut)),
    );

    expect(await service.rewriter.reword(rewrite, "Better", "")).toBe("new1");
    expect(run.mock.lastCall?.[0]).toEqual(["update-ref", "-m", "reword", "--stdin"]);
    expect(run.mock.lastCall?.[2]).toMatchObject({
      stdin: "update refs/heads/dev new2 b2\ndelete refs/cogno/reword\n",
    });

    run.mockImplementation((args: string[]) =>
      Promise.resolve(
        args.includes("--stdin")
          ? ran("", 128, "is at c3")
          : ran(args[0] === "rev-parse" ? checkedOut : "new1\nnew2\n"),
      ),
    );
    expect(await service.rewriter.reword(rewrite, "Better", "")).toBeNull();
    expect(argsOfLastRun()).toEqual(["update-ref", "-d", "refs/cogno/reword"]);
  });

  it("stashes with a name, and without one under git's own", async () => {
    await service.stash(" Half done ");
    expect(argsOfLastRun()).toEqual(["stash", "push", "--include-untracked", "-m", "Half done"]);

    await service.stash("");
    expect(argsOfLastRun()).toEqual(["stash", "push", "--include-untracked"]);
  });

  describe("conflicts", () => {
    beforeEach(() => {
      stages = new Map([
        [1, { mode: "100644", blob: "b1" }],
        [2, { mode: "100755", blob: "b2" }],
        [3, { mode: "100644", blob: "b3" }],
      ]);
    });

    it("takes a side or the base by putting its version in the index and checking it out", async () => {
      await service.takeConflictSide("a.txt", "theirs");
      await service.takeConflictSide("a.txt", "base");

      expect(run.mock.calls.map((call) => call[0])).toEqual([
        ["update-index", "--cacheinfo", "100644,b3,a.txt"],
        ["checkout", "--", "a.txt"],
        ["update-index", "--cacheinfo", "100644,b1,a.txt"],
        ["checkout", "--", "a.txt"],
      ]);
    });

    it("deletes the file when the taken side deleted it", async () => {
      stages.delete(3);

      await service.takeConflictSide("a.txt", "theirs");

      expect(run.mock.calls.map((call) => call[0])).toEqual([["rm", "-q", "--", "a.txt"]]);
    });

    it("deletes nothing when git cannot say which versions there are", async () => {
      stages.clear();

      expect(await service.takeConflictSide("a.txt", "theirs")).toBe("failed");

      expect(run).not.toHaveBeenCalled();
    });

    it("writes a resolution as a blob through the file's filters, stages and checks it out", async () => {
      run.mockImplementationOnce(() => Promise.resolve(ran("abc123\n")));

      expect(await service.resolveConflict("a.txt", "merged\n")).toBe("ok");

      expect(run.mock.calls[0]?.[0]).toEqual(["hash-object", "-w", "--stdin", "--path=a.txt"]);
      expect(run.mock.calls[0]?.[2]).toEqual({ stdin: "merged\n" });
      expect(run.mock.calls.slice(1).map((call) => call[0])).toEqual([
        ["update-index", "--cacheinfo", "100755,abc123,a.txt"],
        ["checkout", "--", "a.txt"],
      ]);
    });

    it("writes nothing when the file is no longer conflicted", async () => {
      stages.clear();

      expect(await service.resolveConflict("a.txt", "merged\n")).toBe("failed");

      // The blob is written alongside the lookup; nothing is staged or checked out.
      expect(run.mock.calls.map((call) => call[0][0])).toEqual(["hash-object"]);
    });

    it("marks several files resolved in one run", async () => {
      await service.markResolved(["a.txt", "b.txt"]);

      expect(argsOfLastRun()).toEqual(["add", "--", "a.txt", "b.txt"]);
      expect(run).toHaveBeenCalledTimes(1);
    });

    it("stages nothing when the blob could not be written", async () => {
      run.mockImplementationOnce(() => Promise.resolve(ran("", 128, "fatal: no space")));

      expect(await service.resolveConflict("a.txt", "merged\n")).toBe("failed");

      expect(run).toHaveBeenCalledTimes(1);
      expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
    });
  });

  it("pushes to an explicit remote branch and publishes with -u", async () => {
    await service.push("feature", "origin", "feature", { setUpstream: true, force: false });

    expect(argsOfLastRun()).toEqual([
      "push",
      "--progress",
      "--porcelain",
      "-u",
      "origin",
      "refs/heads/feature:refs/heads/feature",
    ]);
  });

  it("returns a push git refused as rejected without an error toast, read from --porcelain", async () => {
    answer = {
      stdout: "To origin\n!\trefs/heads/main:refs/heads/main\t[rejected] (fetch first)\nDone\n",
      // The message is translated; only the porcelain line counts.
      stderr: "Fehler: Fehler beim Versenden einiger Referenzen",
      exitCode: 1,
    };

    const outcome = await service.push("main", "origin", "main", {
      setUpstream: false,
      force: false,
    });

    expect(argsOfLastRun()).toContain("--porcelain");
    expect(outcome).toBe("rejected");
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("toasts a successful push without the porcelain lines", async () => {
    answer = {
      stdout: "To origin\n \trefs/heads/main:refs/heads/main\tc1..c2\nDone\n",
      stderr: "",
      exitCode: 0,
    };

    await service.push("main", "origin", "main", { setUpstream: false, force: false });

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: "success", header: "Pushed main", body: "" }),
    );
  });

  it("reports a push a hook refused as a failure, not as something to force", async () => {
    answer = {
      stdout: "!\trefs/heads/main:refs/heads/main\t[remote rejected] (pre-receive hook declined)\n",
      stderr: "",
      exitCode: 1,
    };

    const outcome = await service.push("main", "origin", "main", {
      setUpstream: false,
      force: false,
    });

    expect(outcome).toBe("failed");
  });

  it("says where a login would have to be when a fetch fails on another machine", async () => {
    machine = "studio";
    answer = { stdout: "", stderr: "fatal: no", exitCode: 128 };

    await service.fetch("origin");

    expect(dispatch).toHaveBeenLastCalledWith({
      header: "Git ran on studio",
      body: "If it needs a login, sign in on studio.",
      type: "info",
      source: "git",
    });
  });

  it("says nothing about a login when a fetch fails on this machine", async () => {
    answer = { stdout: "", stderr: "fatal: no", exitCode: 128 };

    await service.fetch("origin");

    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0]?.[0].type).toBe("error");
  });

  it("reports a refused force push as a failure", async () => {
    answer = {
      stdout: "!\trefs/heads/main:refs/heads/main\t[rejected] (stale info)\n",
      stderr: "",
      exitCode: 1,
    };

    const outcome = await service.push("main", "origin", "main", {
      setUpstream: false,
      force: true,
    });

    expect(argsOfLastRun()).toContain("--force-with-lease");
    expect(outcome).toBe("failed");
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
  });

  it("finds unmerged branches from the merged ref list and the upstream's exit code", async () => {
    run.mockImplementation((args: string[]) => {
      if (args[0] === "for-each-ref") return Promise.resolve(ran("refs/heads/merged\n"));
      // `--is-ancestor` answers with its exit code: 0 in the upstream, 1 not.
      if (args[0] === "merge-base")
        return Promise.resolve(ran("", args[2] === "refs/heads/pushed" ? 0 : 1));
      return Promise.resolve(ran(""));
    });
    const branch = (name: string, upstream: string | null, upstreamGone = false) => ({
      name,
      sha: "c1",
      upstream,
      ahead: 0,
      behind: 0,
      upstreamGone,
      lastCommitAt: 0,
      tipIsMerge: false,
    });

    const unmerged = await service.unmergedBranches([
      branch("merged", null),
      branch("pushed", "origin/pushed"),
      branch("ahead", "origin/ahead"),
      branch("gone", "origin/gone", true),
      branch("local", null),
    ]);

    expect(unmerged).toEqual(["ahead", "gone", "local"]);
    expect(run).toHaveBeenCalledWith(
      ["merge-base", "--is-ancestor", "refs/heads/pushed", "origin/pushed"],
      expect.any(Number),
    );
  });

  it("does not count an upstream that is deleted along with its branch", async () => {
    run.mockImplementation((args: string[]) =>
      Promise.resolve(args[0] === "merge-base" ? ran("", 0) : ran("")),
    );
    const pushed = {
      name: "feature/x",
      sha: "c1",
      upstream: "origin/feature/x",
      ahead: 0,
      behind: 0,
      upstreamGone: false,
      lastCommitAt: 0,
      tipIsMerge: false,
    };

    expect(await service.unmergedBranches([pushed])).toEqual([]);
    expect(await service.unmergedBranches([pushed], ["origin/feature/x"])).toEqual(["feature/x"]);
  });

  it("deletes branches with -D and returns the ones still there, read back from the refs", async () => {
    run.mockImplementation((args: string[]) =>
      Promise.resolve(
        args[0] === "for-each-ref"
          ? // `refs/heads/b` also lists `b/x`; only exact names count.
            ran("refs/heads/b\nrefs/heads/b/x\n")
          : ran("", 1, "Fehler: Branch 'b' ist in einem anderen Worktree ausgecheckt"),
      ),
    );

    expect(await service.deleteBranches(["a", "b"])).toEqual(["b"]);
    expect(run).toHaveBeenCalledWith(["branch", "-D", "a", "b"], expect.any(Number));
    expect(run).toHaveBeenCalledWith(
      ["for-each-ref", "--format=%(refname)", "refs/heads/a", "refs/heads/b"],
      expect.any(Number),
    );
    // Git's message is shown as it is, not read.
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
        body: "Fehler: Branch 'b' ist in einem anderen Worktree ausgecheckt",
      }),
    );
    expect(refresh).toHaveBeenCalled();
  });

  it("counts no branch as deleted when git cannot list them", async () => {
    run.mockImplementation((args: string[]) =>
      Promise.resolve(args[0] === "for-each-ref" ? ran("", 128) : ran("")),
    );

    expect(await service.deleteBranches(["a"])).toEqual(["a"]);
  });

  it("prunes on a pull, so a branch deleted on the remote goes from the graph", async () => {
    await service.pull("merge");

    expect(argsOfLastRun()).toContain("--prune");
  });

  it("pulls a branch that is not checked out by fetching its upstream into it", async () => {
    await service.pullBranch("dev", {
      name: "origin/feature/dev",
      remote: "origin",
      shortName: "feature/dev",
      sha: "c1",
      lastCommitAt: 0,
    });

    expect(argsOfLastRun()).toEqual([
      "fetch",
      "--progress",
      "origin",
      "refs/heads/feature/dev:refs/heads/dev",
    ]);
  });

  it("deletes several remote branches in one push", async () => {
    await service.deleteRemoteBranches("origin", ["a", "b"]);

    expect(argsOfLastRun()).toEqual(["push", "--progress", "origin", "--delete", "a", "b"]);
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ type: "success", header: "Deleted 2 branches on origin" }),
    );
  });

  it("checks out an existing local branch for a remote branch of the same name", async () => {
    await service.checkoutRemoteBranch(origin("main"));
    expect(run.mock.calls.map(([args]) => args)).toEqual([["switch", "main"]]);

    await service.checkoutRemoteBranch(origin("dev"));
    expect(argsOfLastRun()).toEqual(["switch", "--track", "origin/dev"]);
  });

  it("moves the local branch forward to the remote branch it tracks and is behind", async () => {
    localBranches = [{ name: "main", upstream: "origin/main", ahead: 0, behind: 2 }];

    await service.checkoutRemoteBranch(origin("main"));

    expect(run.mock.calls.map(([args]) => args)).toEqual([
      ["switch", "main"],
      ["merge", "--ff-only", "origin/main"],
    ]);
  });

  it("moves the checked-out branch forward without switching", async () => {
    localBranches = [{ name: "main", upstream: "origin/main", ahead: 0, behind: 2 }];
    headBranch = "main";

    await service.checkoutRemoteBranch(origin("main"));

    expect(run.mock.calls.map(([args]) => args)).toEqual([["merge", "--ff-only", "origin/main"]]);
  });

  it("leaves the branch where it was when the checkout is refused", async () => {
    localBranches = [{ name: "main", upstream: "origin/main", ahead: 0, behind: 2 }];
    answer = ran("", 1, "error: your local changes would be overwritten");

    expect(await service.checkoutRemoteBranch(origin("main"))).toBe("failed");
    expect(run.mock.calls.map(([args]) => args)).toEqual([["switch", "main"]]);
  });

  it("only switches to a local branch that has commits of its own", async () => {
    localBranches = [{ name: "main", upstream: "origin/main", ahead: 1, behind: 2 }];

    await service.checkoutRemoteBranch(origin("main"));

    expect(run.mock.calls.map(([args]) => args)).toEqual([["switch", "main"]]);
  });

  it("continues an operation without waiting for an editor", async () => {
    await service.continueOperation("rebase");

    expect(argsOfLastRun()).toEqual(["-c", "core.editor=true", "rebase", "--continue"]);
  });

  it("discards tracked changes with restore and deletes untracked files with clean", async () => {
    await service.discard(["a.ts"], ["new.ts"]);

    expect(run.mock.calls.map(([args]) => args)).toEqual([
      ["restore", "--worktree", "--", "a.ts"],
      ["clean", "-f", "-d", "--", "new.ts"],
    ]);
  });

  it("clones in the terminal's cwd, not in a repository", async () => {
    await service.clone("https://x/y.git", "", "y");

    expect(runInCwd).toHaveBeenCalledWith(
      ["clone", "--progress", "https://x/y.git", "y"],
      300_000,
      { answers, maxOutputBytes: expect.any(Number) },
    );
    expect(run).not.toHaveBeenCalled();
  });

  it("clones into the chosen parent folder", async () => {
    await service.clone("https://x/y.git", " /home/me/projects ", "y");

    expect(runInCwd.mock.calls[0]?.[0]).toEqual([
      "-C",
      "/home/me/projects",
      "clone",
      "--progress",
      "https://x/y.git",
      "y",
    ]);
  });

  it("hands a patch to git apply on stdin", async () => {
    await service.applyPatch("diff --git a/x b/x\n", { cached: true, reverse: true });

    expect(run).toHaveBeenCalledWith(
      ["apply", "--cached", "--reverse", "--whitespace=nowarn", "--recount", "-"],
      30_000,
      { stdin: "diff --git a/x b/x\n", answers, maxOutputBytes: expect.any(Number) },
    );
  });

  it("adds a worktree with an existing ref or a new branch", async () => {
    await service.addWorktree("../app-x", "main");
    expect(argsOfLastRun()).toEqual(["worktree", "add", "--", "../app-x", "main"]);

    await service.addWorktree("../app-y", "c1", "feature/y");
    expect(argsOfLastRun()).toEqual(["worktree", "add", "-b", "feature/y", "--", "../app-y", "c1"]);
  });

  it("asks git for the full folder of a worktree given as a relative one", async () => {
    answer = ran("/c/app-x\n", 0);
    expect(await service.worktreeFolder("../app-x")).toBe("/c/app-x");
    expect(argsOfLastRun()).toEqual(["-C", "../app-x", "rev-parse", "--show-toplevel"]);

    answer = ran("", 128, "fatal: not a git repository");
    expect(await service.worktreeFolder("../app-x")).toBeNull();
  });

  it("removes a worktree, forced only when asked", async () => {
    await service.removeWorktree("C:/app-x", false);
    expect(argsOfLastRun()).toEqual(["worktree", "remove", "--", "C:/app-x"]);

    await service.removeWorktree("C:/app-x", true);
    expect(argsOfLastRun()).toEqual(["worktree", "remove", "--force", "--", "C:/app-x"]);
  });

  it("counts a worktree as changed when it has changes or git cannot tell", async () => {
    answer = ran("", 0);
    expect(await service.worktreeHasChanges("C:/app-x")).toBe(false);
    expect(argsOfLastRun()).toEqual(["-C", "C:/app-x", "status", "--porcelain", "-z"]);

    answer = ran("?? new.txt\0", 0);
    expect(await service.worktreeHasChanges("C:/app-x")).toBe(true);

    answer = ran("", 128, "fatal: not a git repository");
    expect(await service.worktreeHasChanges("C:/app-x")).toBe(true);
  });

  it("shows the ways in, not git's message, when a helper insists on a rejected login", async () => {
    answer = ran("", 128, "remote: HTTP Basic: Access denied.\nfatal: Authentication failed");
    rejectedFor = "https://gitlab.com";

    const outcome = await service.fetch("origin");

    expect(outcome).toBe("failed");
    expect(run).toHaveBeenCalledTimes(3);
    expect(openAccess).toHaveBeenCalledWith("https://gitlab.com", service.place, {
      rejected: true,
    });
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("asks again after each rejected login until one is accepted", async () => {
    asked = true;
    rejectedFor = "https://gitlab.com";
    const failed = ran("", 128, "fatal: Authentication failed");
    run.mockResolvedValueOnce(failed).mockResolvedValueOnce(failed);

    expect(await service.fetch("origin")).toBe("ok");

    expect(forRun.mock.calls.map(([, before]) => before)).toEqual([
      null,
      "https://gitlab.com",
      "https://gitlab.com",
    ]);
    expect(openAccess).not.toHaveBeenCalled();
  });

  it("does not run again once the repository it started in is out of reach", async () => {
    asked = true;
    rejectedFor = "https://gitlab.com";
    run
      .mockResolvedValueOnce(ran("", 128, "fatal: Authentication failed"))
      .mockResolvedValueOnce(null);

    expect(await service.push("main", "origin", "main", { setUpstream: false, force: true })).toBe(
      "failed",
    );

    expect(run).toHaveBeenCalledTimes(2);
  });

  it("shows no error for a run whose credential request the person dismissed", async () => {
    answer = ran("", 128, "fatal: credential helper told us to quit");
    refused = true;

    const outcome = await service.fetch("origin");

    expect(outcome).toBe("failed");
    expect(dispatch).not.toHaveBeenCalled();
    expect(refresh).toHaveBeenCalled();
  });

  it("explains a timeout instead of showing empty git output", async () => {
    answer = { stdout: "", stderr: "", exitCode: 124 };

    await service.fetch(null);

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
        body: expect.stringContaining("went silent for too long"),
      }),
    );
  });

  it("keeps the progress counters out of an error", async () => {
    answer = ran(
      "",
      1,
      "Enumerating objects: 5, done.\r\nCounting objects:  20% (1/5)\rCounting objects: 100% (5/5), done.\n" +
        "Writing objects: 100% (3/3), 300 bytes | 300.00 KiB/s, done.\n" +
        "error: failed to push some refs to 'origin'\n",
    );

    await service.push("main", "origin", "main", { setUpstream: false, force: true });

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "error",
        body: "error: failed to push some refs to 'origin'",
      }),
    );
  });

  it("tells the user when git could not run in the terminal", async () => {
    answer = null;

    expect(await service.stageAll()).toBe("failed");
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
  });

  it("names the machine the failed push ran on, wherever the focus is by then", async () => {
    machine = "office";
    run.mockImplementation(() => {
      machine = null;
      return Promise.resolve(ran("", 128, "denied"));
    });

    await service.pushTag("origin", "v1");

    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({ header: "Git ran on office", type: "info" }),
    );
  });
});
