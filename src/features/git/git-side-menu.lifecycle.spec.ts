import type { SideMenuFeatureHandleContract } from "@cogno/core/api/contributions";
import { describe, expect, it, vi } from "vitest";
import type { GitArrowKeys } from "./git-arrow-keys.service";
import { GitPanelHost } from "./git-panel-host.service";
import type { GitRepositoriesOverviewService } from "./git-repositories-overview.service";
import type { GitRepositoryService } from "./git-repository.service";
import { GitSideMenuLifecycle } from "./git-side-menu.lifecycle";
import type { GitViewState } from "./git-view-state.service";

describe("GitSideMenuLifecycle", () => {
  function setUp(steps: number, layout = "compact") {
    let onEscape: () => void = () => {};
    const handle = {
      registerKeybindListener: (keys: string[], handler: () => void) => {
        if (keys.includes("Escape")) onEscape = handler;
      },
      dismiss: vi.fn(),
      expand: vi.fn(),
      showBeside: vi.fn(),
    } as unknown as SideMenuFeatureHandleContract;
    let left = steps;
    const view = { back: vi.fn(() => left-- > 0), layout: () => layout, closeDiff: vi.fn() };
    const host = new GitPanelHost();
    const lifecycle = new GitSideMenuLifecycle(
      {} as GitRepositoryService,
      {} as GitRepositoriesOverviewService,
      view as unknown as GitViewState,
      {} as GitArrowKeys,
      host,
    ).create(handle);
    lifecycle.onFocus?.();
    return { pressEscape: () => onEscape(), lifecycle, view, handle, host };
  }

  it("lets Escape undo what the view has open, then dismiss the panel", () => {
    const { pressEscape, view, handle } = setUp(1);

    pressEscape();
    expect(view.back).toHaveBeenCalledTimes(1);
    expect(handle.dismiss).not.toHaveBeenCalled();

    pressEscape();
    expect(handle.dismiss).toHaveBeenCalled();
  });

  it("gives the git view its panel to spread", () => {
    const { handle, host } = setUp(0);

    host.expand();

    expect(handle.expand).toHaveBeenCalled();
  });

  it("closes the diff beside the compact panel with the keyboard, not the one in the wide panel", () => {
    const compact = setUp(0);
    compact.lifecycle.onBlur?.();
    expect(compact.view.closeDiff).toHaveBeenCalled();

    const full = setUp(0, "full");
    full.lifecycle.onBlur?.();
    expect(full.view.closeDiff).not.toHaveBeenCalled();
  });
});
