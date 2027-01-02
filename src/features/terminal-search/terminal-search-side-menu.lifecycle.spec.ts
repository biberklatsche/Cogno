import { signal } from "@angular/core";
import type { SideMenuFeatureHandleContract } from "@cogno/core/api/contributions";
import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import type { TerminalSearchService } from "./terminal-search.service";
import { TerminalSearchSideMenuLifecycle } from "./terminal-search-side-menu.lifecycle";

describe("TerminalSearchSideMenuLifecycle", () => {
  let terminalSearchService: Pick<
    TerminalSearchService,
    | "handleSideMenuOpen"
    | "handleSideMenuClose"
    | "move"
    | "repeatSearch"
    | "selectedMatch"
    | "showSelectedMatch"
  >;
  let sideMenuFeatureHandle: SideMenuFeatureHandleContract;
  let registerKeybindListenerMock: Mock<SideMenuFeatureHandleContract["registerKeybindListener"]>;
  let dismissMock: Mock<SideMenuFeatureHandleContract["dismiss"]>;

  beforeEach(() => {
    registerKeybindListenerMock = vi.fn();
    dismissMock = vi.fn();

    terminalSearchService = {
      handleSideMenuOpen: vi.fn(),
      handleSideMenuClose: vi.fn(),
      move: vi.fn(),
      repeatSearch: vi.fn(),
      showSelectedMatch: vi.fn(),
      selectedMatch: signal(undefined),
    };

    sideMenuFeatureHandle = {
      dismiss: dismissMock,
      showBeside: vi.fn(),
      registerKeybindListener: registerKeybindListenerMock,
      updateBadgeColor: vi.fn(),
    };
  });

  it("opens and closes the side menu state", () => {
    const lifecycle = new TerminalSearchSideMenuLifecycle(
      terminalSearchService as TerminalSearchService,
    ).create(sideMenuFeatureHandle);

    lifecycle.onOpen?.();
    lifecycle.onModeChange?.("off");
    lifecycle.onClose?.();

    expect(terminalSearchService.handleSideMenuOpen).toHaveBeenCalledTimes(1);
    expect(terminalSearchService.handleSideMenuClose).toHaveBeenCalledTimes(2);
  });

  it("repeats the search on Enter when there are no matches and leaves Escape to the host", () => {
    const lifecycle = new TerminalSearchSideMenuLifecycle(
      terminalSearchService as TerminalSearchService,
    );
    lifecycle.create(sideMenuFeatureHandle).onFocus?.();

    const [keys, keybindHandler] = registerKeybindListenerMock.mock.calls[0];
    expect(keys).not.toContain("Escape");

    keybindHandler({ key: "Enter" } as KeyboardEvent);

    expect(dismissMock).not.toHaveBeenCalled();
    expect(terminalSearchService.repeatSearch).toHaveBeenCalledTimes(1);
  });
});
