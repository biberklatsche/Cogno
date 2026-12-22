import type { ContextMenuItem } from "@cogno/shared/ui";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GitUiActions } from "./git-ui-actions.service";
import type { GitWorktree } from "./model/git-model";

describe("GitUiActions", () => {
  let host: string | undefined;
  /** The terminal that stands in the worktree. */
  let open: string | undefined;
  const openMenu = vi.fn();
  const dispatch = vi.fn();
  const navigator = { showTerminal: vi.fn(), openTabAt: vi.fn() };
  const git = { readRewrite: vi.fn(), reword: vi.fn(), createBranch: vi.fn(), isShown: () => true };
  const view = { selection: vi.fn(), revealCommit: vi.fn() };
  const openDialog = vi.fn();
  /** What the person answers the next dialog; undefined when they dismiss it. */
  const answer = (result: unknown) =>
    openDialog.mockReturnValue({ result: Promise.resolve(result) });
  let actions: GitUiActions;

  beforeEach(() => {
    vi.clearAllMocks();
    host = undefined;
    open = undefined;
    const repository = {
      currentSession: () => ({
        identity: { terminalId: "t1" },
        shellContext: { shellType: "Bash", backendOs: "linux", ...(host ? { host } : {}) },
      }),
    };
    const overview = { knownIn: () => open, terminalIn: () => Promise.resolve(open) };
    const unused = {} as never;
    actions = new GitUiActions(
      repository as never,
      { here: () => git } as never,
      view as never,
      { open: openDialog } as never,
      { openAtPoint: openMenu } as never,
      unused,
      unused,
      unused,
      unused,
      unused,
      navigator as never,
      overview as never,
      unused,
      { dispatch } as never,
    );
  });

  const worktree = { path: "/r/fix", isCurrent: false, prunable: false } as GitWorktree;
  const goesToWorktree = () => {
    actions.openWorktreeMenu(new MouseEvent("contextmenu"), worktree);
    const items: ContextMenuItem[] = openMenu.mock.lastCall?.[1].items;
    return items.find((entry) => entry.label === "Go to worktree")?.disabled === false;
  };

  it("offers a worktree on another machine only where a terminal is open in it", () => {
    expect(goesToWorktree()).toBe(true);
    host = "office";
    expect(goesToWorktree()).toBe(false);
    open = "t2";
    expect(goesToWorktree()).toBe(true);
  });

  it("opens a tab in a worktree here, and says why it cannot on another machine", async () => {
    actions.goToWorktree("/r/fix");
    await vi.waitFor(() => expect(navigator.openTabAt).toHaveBeenCalledWith("/r/fix", "t1"));
    expect(dispatch).not.toHaveBeenCalled();

    host = "office";
    actions.goToWorktree("/r/fix");
    await vi.waitFor(() =>
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({ header: "No terminal is open in fix" }),
      ),
    );
    expect(navigator.openTabAt).toHaveBeenCalledTimes(1);
  });

  describe("reword", () => {
    const free = {
      head: "a1",
      commits: [],
      losesExtras: false,
      pushed: false,
      keptElsewhere: false,
    };

    beforeEach(() => {
      git.reword.mockResolvedValue("new1");
      view.selection.mockReturnValue({ kind: "commit", sha: "a1" });
    });

    it("does not ask when it costs nothing, and selects the commit under its new sha", async () => {
      git.readRewrite.mockResolvedValue(free);

      expect(await actions.reword("a1", "Better", "Why")).toBe(true);
      expect(openDialog).not.toHaveBeenCalled();
      expect(git.reword).toHaveBeenCalledWith(free, "Better", "Why");
      expect(view.revealCommit).toHaveBeenCalledWith("new1");
    });

    it.each([
      [{ pushed: true }, "force push"],
      [{ keptElsewhere: true }, "Other branches or tags"],
      [{ losesExtras: true }, "loses its signature"],
    ])("asks first with %o, and writes nothing unless confirmed", async (cost, said) => {
      git.readRewrite.mockResolvedValue({ ...free, ...cost });

      for (const refusal of [false, undefined]) {
        answer(refusal);
        expect(await actions.reword("a1", "Better", "")).toBe(false);
      }
      expect(openDialog.mock.lastCall?.[1].data.message).toContain(said);
      expect(git.reword).not.toHaveBeenCalled();

      answer(true);
      expect(await actions.reword("a1", "Better", "")).toBe(true);
      expect(git.reword).toHaveBeenCalledTimes(1);
    });

    it("leaves the selection alone when another commit is selected by then", async () => {
      git.readRewrite.mockResolvedValue(free);
      view.selection.mockReturnValue({ kind: "commit", sha: "b2" });

      expect(await actions.reword("a1", "Better", "")).toBe(true);
      expect(view.revealCommit).not.toHaveBeenCalled();
    });
  });

  it("creates the branch named in the dialog at HEAD, and none when it is dismissed", async () => {
    answer(undefined);
    await actions.newBranch("fix");
    expect(openDialog.mock.lastCall?.[1].data.fields[0].value).toBe("fix");
    expect(git.createBranch).not.toHaveBeenCalled();

    answer({ values: { name: " fix-2 " } });
    await actions.newBranch("fix");
    expect(git.createBranch).toHaveBeenCalledWith("fix-2", "HEAD");
  });
});
