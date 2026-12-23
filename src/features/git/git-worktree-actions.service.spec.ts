import { beforeEach, describe, expect, it, vi } from "vitest";
import { GitWorktreeActions } from "./git-worktree-actions.service";

describe("GitWorktreeActions", () => {
  let onThisMachine: boolean;
  /** The terminal that stands in the worktree. */
  let open: string | undefined;
  const dispatch = vi.fn();
  const navigator = { showTerminal: vi.fn(), openTabAt: vi.fn() };
  let worktrees: GitWorktreeActions;

  beforeEach(() => {
    vi.clearAllMocks();
    onThisMachine = true;
    open = undefined;
    const repository = {
      get onThisMachine() {
        return onThisMachine;
      },
      currentSession: () => ({ identity: { terminalId: "t1" } }),
    };
    worktrees = new GitWorktreeActions(
      repository as never,
      {} as never,
      navigator as never,
      { knownIn: () => open, terminalIn: () => Promise.resolve(open) } as never,
      { dispatch } as never,
    );
  });

  it("goes to a worktree on another machine only where a terminal is open in it", () => {
    expect(worktrees.canGoToWorktree("/r/fix")).toBe(true);
    onThisMachine = false;
    expect(worktrees.canGoToWorktree("/r/fix")).toBe(false);
    open = "t2";
    expect(worktrees.canGoToWorktree("/r/fix")).toBe(true);
  });

  it("opens a tab in a worktree here, and says why it cannot on another machine", async () => {
    worktrees.goToWorktree("/r/fix");
    await vi.waitFor(() => expect(navigator.openTabAt).toHaveBeenCalledWith("/r/fix", "t1"));
    expect(dispatch).not.toHaveBeenCalled();

    onThisMachine = false;
    worktrees.goToWorktree("/r/fix");
    await vi.waitFor(() =>
      expect(dispatch).toHaveBeenCalledWith(
        expect.objectContaining({ header: "No terminal is open in fix" }),
      ),
    );
    expect(navigator.openTabAt).toHaveBeenCalledTimes(1);
  });
});
