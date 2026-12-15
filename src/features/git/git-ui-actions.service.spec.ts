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
      { here: () => ({}) } as never,
      unused,
      unused,
      { openAtPoint: openMenu } as never,
      unused,
      unused,
      unused,
      unused,
      unused,
      navigator as never,
      overview as never,
      unused,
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
});
