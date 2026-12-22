import type { ContextMenuItem } from "@cogno/shared/ui";
import { expect, it, vi } from "vitest";
import { GitContextMenus } from "./git-context-menus.service";
import type { GitWorktree } from "./model/git-model";

it("offers to go to a worktree only where that is possible", () => {
  let possible = true;
  const openMenu = vi.fn();
  const unused = {} as never;
  const menus = new GitContextMenus(
    unused,
    { here: () => ({}) } as never,
    unused,
    { openAtPoint: openMenu } as never,
    unused,
    unused,
    { canGoToWorktree: () => possible } as never,
    unused,
    unused,
  );
  const worktree = { path: "/r/fix", isCurrent: false, prunable: false } as GitWorktree;
  const isOffered = () => {
    menus.openWorktreeMenu(new MouseEvent("contextmenu"), worktree);
    const items: ContextMenuItem[] = openMenu.mock.lastCall?.[1].items;
    return items.find((entry) => entry.label === "Go to worktree")?.disabled === false;
  };

  expect(isOffered()).toBe(true);
  possible = false;
  expect(isOffered()).toBe(false);
});
