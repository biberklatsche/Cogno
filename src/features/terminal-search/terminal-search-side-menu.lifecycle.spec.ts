import { signal } from "@angular/core";
import type { SideMenuFeatureHandleContract } from "@cogno/core/api/contributions";
import type { TerminalSearchApi } from "@cogno/core/api/terminal-search-api";
import type { TerminalSearchPanelRequestContract } from "@cogno/shared/domain";
import { Subject } from "rxjs";
import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import type { TerminalSearchService } from "./terminal-search.service";
import { TerminalSearchSideMenuLifecycle } from "./terminal-search-side-menu.lifecycle";

describe("TerminalSearchSideMenuLifecycle", () => {
  let terminalSearchService: Pick<
    TerminalSearchService,
    | "handleSideMenuOpen"
    | "handleSideMenuClose"
    | "move"
    | "searchWithin"
    | "repeatSearch"
    | "selectedMatch"
    | "showSelectedMatch"
  >;
  let sideMenuFeatureHandle: SideMenuFeatureHandleContract;
  let registerKeybindListenerMock: Mock<SideMenuFeatureHandleContract["registerKeybindListener"]>;
  let dismissMock: Mock<SideMenuFeatureHandleContract["dismiss"]>;
  let panelRequests: Subject<TerminalSearchPanelRequestContract>;

  const createLifecycle = () =>
    new TerminalSearchSideMenuLifecycle(
      terminalSearchService as TerminalSearchService,
      {
        terminalSearchPanelRequest$: panelRequests,
      } as unknown as TerminalSearchApi,
    ).create(sideMenuFeatureHandle);

  beforeEach(() => {
    registerKeybindListenerMock = vi.fn();
    dismissMock = vi.fn();
    panelRequests = new Subject();

    terminalSearchService = {
      handleSideMenuOpen: vi.fn(),
      handleSideMenuClose: vi.fn(),
      move: vi.fn(),
      searchWithin: vi.fn(),
      repeatSearch: vi.fn(),
      showSelectedMatch: vi.fn(),
      selectedMatch: signal(undefined),
    };

    sideMenuFeatureHandle = {
      open: vi.fn(),
      dismiss: dismissMock,
      showBeside: vi.fn(),
      registerKeybindListener: registerKeybindListenerMock,
      updateBadgeColor: vi.fn(),
    };
  });

  it("opens and closes the side menu state", () => {
    const lifecycle = createLifecycle();

    lifecycle.onOpen?.();
    lifecycle.onModeChange?.("off");
    lifecycle.onClose?.();

    expect(terminalSearchService.handleSideMenuOpen).toHaveBeenCalledTimes(1);
    expect(terminalSearchService.handleSideMenuClose).toHaveBeenCalledTimes(2);
  });

  it("brings its panel up when a terminal asks for the search, while the feature is on", () => {
    const lifecycle = createLifecycle();

    panelRequests.next({ terminalId: "t1" });
    expect(sideMenuFeatureHandle.open).not.toHaveBeenCalled();

    lifecycle.onModeChange?.("on");
    panelRequests.next({ terminalId: "t1" });
    expect(terminalSearchService.searchWithin).toHaveBeenCalledExactlyOnceWith({
      terminalId: "t1",
    });
    expect(sideMenuFeatureHandle.open).toHaveBeenCalledOnce();

    lifecycle.onModeChange?.("off");
    panelRequests.next({ terminalId: "t1" });
    expect(sideMenuFeatureHandle.open).toHaveBeenCalledOnce();
  });

  it("repeats the search on Enter when there are no matches and leaves Escape to the host", () => {
    createLifecycle().onFocus?.();

    const [keys, keybindHandler] = registerKeybindListenerMock.mock.calls[0];
    expect(keys).not.toContain("Escape");

    keybindHandler({ key: "Enter" } as KeyboardEvent);

    expect(dismissMock).not.toHaveBeenCalled();
    expect(terminalSearchService.repeatSearch).toHaveBeenCalledTimes(1);
  });
});
