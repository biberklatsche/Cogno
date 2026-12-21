import type { AppBus } from "@cogno/core/workbench/bus/app-bus";
import type { FocusActiveTerminalAction } from "@cogno/core/workbench/bus/grid-list/actions";
import type {
  TabAddedEvent,
  TabRemovedEvent,
  TabSelectedEvent,
} from "@cogno/core/workbench/bus/tab-list/events";
import type { TerminalConfig } from "@cogno/core/workbench/grid-layout";
import type { PaneSessionManager } from "@cogno/core/workbench/grid-list/+state/pane-session-manager";
import { IdCreator } from "@cogno/core/workbench/id-creator";
import { defaultWorkspaceIdContract } from "@cogno/core/workbench/workspace/workspace-entry";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clear,
  emitSessionFact,
  getAppBus,
  getDestroyRef,
  getPaneSessionManager,
  getTerminalSessionRegistry,
} from "../../../../__test__/test-factory";
import type { Grid } from "../+model/model";
import { GridListService } from "./grid-list.service";

describe("GridListService", () => {
  let service: GridListService;
  let bus: AppBus;
  let paneSessionManager: PaneSessionManager;

  beforeEach(() => {
    bus = getAppBus();
    paneSessionManager = getPaneSessionManager();
    service = new GridListService(
      bus,
      paneSessionManager,
      getTerminalSessionRegistry(),
      getDestroyRef(),
    );
  });

  afterEach(() => {
    clear();
    vi.restoreAllMocks();
  });

  it("should be created", () => {
    expect(service).toBeTruthy();
  });

  describe("Tab Event Handling", () => {
    it("should handle TabAdded event and restore grid", () => {
      const tabId = "tab-1";
      const workingDir = "/test/dir";

      bus.publish({
        type: "TabAdded",
        payload: { tabId, pane: { workingDir }, isActive: true },
      } as TabAddedEvent);

      let grids: Grid[] = [];
      service.grids$.subscribe((g) => (grids = g));

      expect(grids.length).toBe(1);
      expect(grids[0].tabId).toBe(tabId);

      let activeTabId: string | undefined;
      service.activeTabId$.subscribe((id) => (activeTabId = id));
      expect(activeTabId).toBe(tabId);
    });

    it("tells the sessions that a tab opened to show a shell here takes it over", () => {
      bus.publish({
        type: "TabAdded",
        payload: { tabId: "tab-1", isActive: true, pane: { terminalId: "t1", host: "office" } },
      } as TabAddedEvent);
      expect(paneSessionManager.takeOverWhenOpened).not.toHaveBeenCalled();

      bus.publish({
        type: "TabAdded",
        payload: {
          tabId: "tab-2",
          isActive: true,
          pane: { terminalId: "t2", host: "office" },
          takeOver: true,
        },
      } as TabAddedEvent);
      expect(paneSessionManager.takeOverWhenOpened).toHaveBeenCalledWith("t2");
    });

    it("should handle TabRemoved event", () => {
      const tabId = "tab-1";
      bus.publish({
        type: "TabAdded",
        payload: { tabId, isActive: true },
      } as TabAddedEvent);

      bus.publish({
        type: "TabRemoved",
        payload: tabId,
      } as TabRemovedEvent);

      let grids: Grid[] = [];
      service.grids$.subscribe((g) => (grids = g));
      expect(grids.length).toBe(0);
    });

    it("should handle TabSelected event", () => {
      const tabId = "tab-1";
      bus.publish({
        type: "TabAdded",
        payload: { tabId, isActive: false },
      } as TabAddedEvent);

      bus.publish({
        type: "TabSelected",
        payload: tabId,
      } as TabSelectedEvent);

      let activeTabId: string | undefined;
      service.activeTabId$.subscribe((id) => (activeTabId = id));
      expect(activeTabId).toBe(tabId);
    });

    it("should publish VisibleTerminalsChanged with an empty list when no tab is active", () => {
      let visibleTerminalIds: string[] | undefined;
      bus
        .on$("VisibleTerminalsChanged")
        .subscribe((event) => (visibleTerminalIds = event.payload?.terminalIds));

      bus.publish({
        type: "TabAdded",
        payload: { tabId: "tab-1", isActive: false },
      } as TabAddedEvent);

      expect(visibleTerminalIds).toEqual([]);
    });

    it("should publish VisibleTerminalsChanged for the active tab including split panes", () => {
      let visibleTerminalIds: string[] | undefined;
      bus
        .on$("VisibleTerminalsChanged")
        .subscribe((event) => (visibleTerminalIds = event.payload?.terminalIds));

      vi.spyOn(IdCreator, "newTerminalId").mockReturnValue("term-2");
      const tabId = "tab-1";
      bus.publish({
        type: "TabAdded",
        payload: { tabId, isActive: true },
      } as TabAddedEvent);

      let grids: Grid[] = [];
      service.grids$.subscribe((g) => (grids = g));
      const initialTerminalId = grids[0].tree.root.data?.terminalId as string;

      service.split(initialTerminalId, "vertical", "r");

      expect(new Set(visibleTerminalIds)).toEqual(new Set([initialTerminalId, "term-2"]));
    });
  });

  describe("Split and Pane Management", () => {
    const tabId = "tab-1";
    let initialTerminalId: string;

    beforeEach(() => {
      vi.spyOn(IdCreator, "newTerminalId").mockReturnValue("term-1");
      bus.publish({
        type: "TabAdded",
        payload: { tabId, isActive: true },
      } as TabAddedEvent);

      let grids: Grid[] = [];
      service.grids$.subscribe((g) => (grids = g));
      initialTerminalId = grids[0].tree.root.data?.terminalId as string;
    });

    it("hands the keyboard to the new pane once the view is up", () => {
      vi.spyOn(IdCreator, "newTerminalId").mockReturnValue("term-2");
      vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
        callback(0);
        return 0;
      });
      try {
        const focused: unknown[] = [];
        bus.on$("FocusTerminal").subscribe((event) => focused.push(event.payload));

        service.split(initialTerminalId, "vertical", "r");

        expect(focused).toEqual(["term-2"]);
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it("says the way to a pane, split by split", () => {
      expect(service.findSplitsByTerminalId(initialTerminalId)).toEqual([]);
      vi.spyOn(IdCreator, "newTerminalId").mockReturnValue("term-2");
      service.split(initialTerminalId, "vertical", "r");
      vi.spyOn(IdCreator, "newTerminalId").mockReturnValue("term-3");
      service.split("term-2", "horizontal", "l");

      const half = (direction: string, second: boolean) => ({ direction, ratio: 0.5, second });
      expect(service.findSplitsByTerminalId(initialTerminalId)).toEqual([half("vertical", false)]);
      expect(service.findSplitsByTerminalId("term-3")).toEqual([
        half("vertical", true),
        half("horizontal", false),
      ]);
      expect(service.findSplitsByTerminalId("nobody")).toEqual([]);
    });

    it("should split pane right", () => {
      vi.spyOn(IdCreator, "newTerminalId").mockReturnValue("term-2");
      const publishSpy = vi.spyOn(bus, "publish");

      service.split(initialTerminalId, "vertical", "r");

      let grids: Grid[] = [];
      service.grids$.subscribe((g) => (grids = g));

      const root = grids[0].tree.root;
      expect(root.isLeaf).toBe(false);
      expect(root.data?.splitDirection).toBe("vertical");
      expect(root.left?.data?.terminalId).toBe(initialTerminalId);
      expect(root.right?.data?.terminalId).toBe("term-2");

      expect(publishSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "BlurTerminal",
          payload: initialTerminalId,
        }),
      );
    });

    it("should remove a pane", () => {
      vi.spyOn(IdCreator, "newTerminalId").mockReturnValue("term-2");
      // Split first so we have something to remove that isn't root
      service.split(initialTerminalId, "vertical", "r");

      const destroySpy = vi.spyOn(paneSessionManager, "destroy");

      service.removePane("term-2");

      let grids: Grid[] = [];
      service.grids$.subscribe((g) => (grids = g));

      expect(grids[0].tree.root.isLeaf).toBe(true);
      expect(grids[0].tree.root.data?.terminalId).toBe(initialTerminalId);
      expect(destroySpy).toHaveBeenCalledWith("term-2");
    });

    it("should publish RemoveTab if root pane is removed", () => {
      const publishSpy = vi.spyOn(bus, "publish");

      service.removePane(initialTerminalId);

      expect(publishSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "RemoveTab",
          payload: tabId,
        }),
      );
    });

    it("removes only the exited pane when the session exits and others remain", () => {
      vi.spyOn(IdCreator, "newTerminalId").mockReturnValue("term-2");
      service.split(initialTerminalId, "vertical", "r");
      const destroySpy = vi.spyOn(paneSessionManager, "destroy");

      emitSessionFact("term-2", { type: "exited", exit: { kind: "exited", code: 0 } });

      let grids: Grid[] = [];
      service.grids$.subscribe((g) => (grids = g));
      expect(grids[0].tree.root.isLeaf).toBe(true);
      expect(grids[0].tree.root.data?.terminalId).toBe(initialTerminalId);
      expect(destroySpy).toHaveBeenCalledWith("term-2");
    });

    it("removes the tab when the last pane's session exits", () => {
      const publishSpy = vi.spyOn(bus, "publish");

      emitSessionFact(initialTerminalId, { type: "exited", exit: { kind: "exited", code: 0 } });

      expect(publishSpy).toHaveBeenCalledWith(
        expect.objectContaining({ type: "RemoveTab", payload: tabId }),
      );
    });

    it("keeps the pane when its shell ended without the user, and when the user hung up removes it", () => {
      vi.spyOn(IdCreator, "newTerminalId").mockReturnValue("term-2");
      service.split(initialTerminalId, "vertical", "r");
      const destroySpy = vi.spyOn(paneSessionManager, "destroy");

      for (const kind of ["connectionLost", "killedByAnotherClient", "ptyFailed"] as const) {
        emitSessionFact("term-2", { type: "exited", exit: { kind } });
      }
      expect(destroySpy).not.toHaveBeenCalled();

      emitSessionFact("term-2", { type: "exited", exit: { kind: "hungUp" } });
      expect(destroySpy).toHaveBeenCalledWith("term-2");
    });

    it("should split pane down", () => {
      vi.spyOn(IdCreator, "newTerminalId").mockReturnValue("term-2");
      service.split(initialTerminalId, "horizontal", "r");

      let grids: Grid[] = [];
      service.grids$.subscribe((g) => (grids = g));

      const root = grids[0].tree.root;
      expect(root.isLeaf).toBe(false);
      expect(root.data?.splitDirection).toBe("horizontal");
      expect(root.left?.data?.terminalId).toBe(initialTerminalId);
      expect(root.right?.data?.terminalId).toBe("term-2");
    });

    it("should focus next pane on SelectNextPane", () => {
      vi.spyOn(IdCreator, "newTerminalId").mockReturnValue("term-2");
      service.split(initialTerminalId, "vertical", "r");

      const publishSpy = vi.spyOn(bus, "publish");
      service.focusAdjacentPane(initialTerminalId, 1);

      expect(publishSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "FocusTerminal",
          payload: "term-2",
        }),
      );
    });

    it("should focus previous pane on SelectPreviousPane", () => {
      vi.spyOn(IdCreator, "newTerminalId").mockReturnValue("term-2");
      service.split(initialTerminalId, "vertical", "r");

      const publishSpy = vi.spyOn(bus, "publish");
      service.focusAdjacentPane("term-2", -1);

      expect(publishSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "FocusTerminal",
          payload: initialTerminalId,
        }),
      );
    });

    it("should cycle all leaf panes in tree order for next/previous selection", () => {
      vi.spyOn(IdCreator, "newTerminalId")
        .mockReturnValueOnce("term-2")
        .mockReturnValueOnce("term-3");

      service.split(initialTerminalId, "vertical", "r");
      service.split(initialTerminalId, "vertical", "r");

      const publishSpy = vi.spyOn(bus, "publish");

      service.focusAdjacentPane(initialTerminalId, 1);
      service.focusAdjacentPane("term-3", 1);
      service.focusAdjacentPane("term-2", 1);
      service.focusAdjacentPane(initialTerminalId, -1);
      service.focusAdjacentPane("term-2", -1);
      service.focusAdjacentPane("term-3", -1);

      const focusedTerminals = publishSpy.mock.calls
        .map((call) => call[0])
        .filter((event) => event.type === "FocusTerminal")
        .map((event) => event.payload);

      expect(focusedTerminals).toEqual([
        "term-3",
        "term-2",
        initialTerminalId,
        "term-2",
        "term-3",
        initialTerminalId,
      ]);
    });

    it("should swap panes", () => {
      vi.spyOn(IdCreator, "newTerminalId").mockReturnValue("term-2");
      service.split(initialTerminalId, "vertical", "r");

      service.swapPanes(initialTerminalId, "term-2");

      let grids: Grid[] = [];
      service.grids$.subscribe((g) => (grids = g));
      const root = grids[0].tree.root;
      expect(root.left?.data?.terminalId).toBe("term-2");
      expect(root.right?.data?.terminalId).toBe(initialTerminalId);
    });

    it("swaps two panes of one grid", () => {
      vi.spyOn(IdCreator, "newTerminalId").mockReturnValue("term-2");
      service.split(initialTerminalId, "vertical", "r");

      service.swapPanes(initialTerminalId, "term-2");

      let grids: Grid[] = [];
      service.grids$.subscribe((g) => (grids = g));
      const root = grids[0].tree.root;
      expect(root.left?.data?.terminalId).toBe("term-2");
      expect(root.right?.data?.terminalId).toBe(initialTerminalId);
    });

    it("takes a pane out into a new tab of its own, keeping its session", () => {
      vi.spyOn(IdCreator, "newTerminalId").mockReturnValue("term-2");
      vi.spyOn(IdCreator, "newTabId").mockReturnValue("tab-moved");
      service.split(initialTerminalId, "vertical", "r");
      const publishSpy = vi.spyOn(bus, "publish");

      expect(service.movePaneToNewTab("term-2")).toBe("tab-moved");

      let grids: Grid[] = [];
      service.grids$.subscribe((g) => (grids = g));
      expect(grids.length).toBe(2);
      const sourceGrid = grids.find((g) => g.tabId === tabId)!;
      const movedGrid = grids.find((g) => g.tabId === "tab-moved")!;
      expect(sourceGrid.tree.root.isLeaf).toBe(true);
      expect(sourceGrid.tree.root.data?.terminalId).toBe(initialTerminalId);
      expect(movedGrid.tree.root.data?.terminalId).toBe("term-2");
      expect(publishSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "CreateTab",
          payload: expect.objectContaining({ tabId: "tab-moved", isActive: true }),
        }),
      );
      expect(paneSessionManager.destroy).not.toHaveBeenCalled();
    });

    it("leaves a tab's only pane where it is instead of making a new tab of it", () => {
      expect(service.movePaneToNewTab(initialTerminalId)).toBe("tab-1");
    });
    it("should handle titleChanged fact", () => {
      const publishSpy = vi.spyOn(bus, "publish");
      emitSessionFact(initialTerminalId, { type: "focusChanged", focused: true });

      emitSessionFact(initialTerminalId, { type: "titleChanged", title: "New Title" });

      expect(publishSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "ChangeTabTitle",
          payload: { tabId, title: "New Title" },
        }),
      );
    });

    it("falls back to the cwd when the program clears its title", () => {
      emitSessionFact(initialTerminalId, { type: "focusChanged", focused: true });
      emitSessionFact(initialTerminalId, { type: "cwdReported", cwd: "/home/me/project" });
      emitSessionFact(initialTerminalId, { type: "titleChanged", title: "vim" });
      const publishSpy = vi.spyOn(bus, "publish");

      emitSessionFact(initialTerminalId, { type: "titleChanged", title: undefined });

      expect(publishSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "ChangeTabTitle",
          payload: { tabId, title: "/home/me/project" },
        }),
      );
    });

    it("says where the pane is that the tab is called after, whatever its program is called", () => {
      const said: (string | undefined)[] = [];
      service.directoryOfTab$(tabId).subscribe((directory) => said.push(directory));
      emitSessionFact(initialTerminalId, { type: "focusChanged", focused: true });
      emitSessionFact(initialTerminalId, { type: "titleChanged", title: "vim" });
      emitSessionFact(initialTerminalId, { type: "cwdReported", cwd: "/home/me/project" });

      vi.spyOn(IdCreator, "newTerminalId").mockReturnValue("term-2");
      service.split(initialTerminalId, "vertical", "r");
      emitSessionFact("term-2", { type: "cwdReported", cwd: "/tmp" });
      emitSessionFact(initialTerminalId, { type: "focusChanged", focused: true });
      expect(said.at(-1)).toBe("/home/me/project");

      emitSessionFact("term-2", { type: "focusChanged", focused: true });
      expect(said.at(-1)).toBe("/tmp");
    });

    it("leaves the tab title when a pane it does not show is retitled", () => {
      vi.spyOn(IdCreator, "newTerminalId").mockReturnValue("term-2");
      service.split(initialTerminalId, "vertical", "r");
      emitSessionFact(initialTerminalId, { type: "focusChanged", focused: true });

      const publishSpy = vi.spyOn(bus, "publish");
      emitSessionFact("term-2", { type: "titleChanged", title: "Second Pane" });

      expect(publishSpy).not.toHaveBeenCalledWith(
        expect.objectContaining({
          type: "ChangeTabTitle",
          payload: { tabId, title: "Second Pane" },
        }),
      );
    });

    it("takes the pane a FocusTerminal command names for the active one, though it never reports the keyboard", () => {
      vi.spyOn(IdCreator, "newTerminalId").mockReturnValue("term-2");
      service.split(initialTerminalId, "vertical", "r");
      emitSessionFact(initialTerminalId, { type: "focusChanged", focused: true });

      bus.publish({ type: "FocusTerminal", payload: "term-2" });

      expect(service.getFocusedTerminalId()).toBe("term-2");
    });

    it("should publish focused pane title on pane focus change", () => {
      vi.spyOn(IdCreator, "newTerminalId").mockReturnValue("term-2");
      service.split(initialTerminalId, "vertical", "r");
      emitSessionFact(initialTerminalId, { type: "titleChanged", title: "First Pane" });
      emitSessionFact("term-2", { type: "titleChanged", title: "Second Pane" });

      const publishSpy = vi.spyOn(bus, "publish");
      emitSessionFact("term-2", { type: "focusChanged", focused: true });

      expect(publishSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "ChangeTabTitle",
          payload: { tabId, title: "Second Pane" },
        }),
      );
    });

    it("should publish FocusTerminal after pane removal if focused", async () => {
      vi.spyOn(IdCreator, "newTerminalId").mockReturnValue("term-2");
      service.split(initialTerminalId, "vertical", "r");

      // Focus term-2
      emitSessionFact("term-2", { type: "focusChanged", focused: true });

      const publishSpy = vi.spyOn(bus, "publish");

      service.removePane("term-2");

      await vi.waitFor(() => {
        expect(publishSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            type: "FocusTerminal",
            payload: initialTerminalId,
          }),
        );
      });
    });
  });

  describe("Config and Serialization", () => {
    it("should get and restore grid configs", () => {
      const tabId = "tab-1";
      bus.publish({
        type: "TabAdded",
        payload: { tabId, pane: { workingDir: "/home" }, isActive: true },
      } as TabAddedEvent);

      const configs = service.getGridConfigs();
      expect(configs.length).toBe(1);
      expect(configs[0].tabId).toBe(tabId);
      expect((configs[0].pane as TerminalConfig).workingDir).toBe("/home");

      service.removeGrid(tabId);
      service.restoreGridsForWorkspace(configs, defaultWorkspaceIdContract);

      let grids: Grid[] = [];
      service.grids$.subscribe((g) => (grids = g));
      expect(grids.length).toBe(1);
      expect(grids[0].tabId).toBe(tabId);
    });

    it("stores no program title", () => {
      vi.spyOn(IdCreator, "newTerminalId").mockReturnValue("term-1");
      bus.publish({
        type: "TabAdded",
        payload: { tabId: "tab-1", pane: { workingDir: "/home" }, isActive: true },
      } as TabAddedEvent);
      emitSessionFact("term-1", { type: "titleChanged", title: "vim" });

      expect(service.getGridConfigs()[0].pane).not.toHaveProperty("title");
    });

    it("names a restored tab after its first pane: no program runs there yet", () => {
      const publishSpy = vi.spyOn(bus, "publish");

      service.restoreGridsForWorkspace(
        [{ tabId: "tab-1", pane: { terminalId: "term-9", workingDir: "/home" } }],
        defaultWorkspaceIdContract,
      );

      expect(publishSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "ChangeTabTitle",
          payload: { tabId: "tab-1", title: "/home" },
        }),
      );
    });
  });

  describe("Focus Management", () => {
    it("should toggle the maximize state", () => {
      const tabId = "tab-1";
      vi.spyOn(IdCreator, "newTerminalId").mockReturnValue("term-1");
      bus.publish({
        type: "TabAdded",
        payload: { tabId, isActive: true },
      } as TabAddedEvent);

      let maximizedTerminalId: string | undefined;
      service.maximizedTerminalId$.subscribe((value) => (maximizedTerminalId = value));
      const deferFocusTo = vi.spyOn(service, "deferFocusTo");
      service.togglePaneMaximize("term-1");
      expect(maximizedTerminalId).toBe("term-1");
      expect(deferFocusTo).toHaveBeenCalledWith("term-1");

      service.togglePaneMaximize("term-1");
      expect(maximizedTerminalId).toBeUndefined();
    });

    it("should handle focusChanged fact", () => {
      const tabId = "tab-1";
      vi.spyOn(IdCreator, "newTerminalId").mockReturnValue("term-1");
      bus.publish({
        type: "TabAdded",
        payload: { tabId, isActive: true },
      } as TabAddedEvent);

      emitSessionFact("term-1", { type: "focusChanged", focused: true });

      let grids: Grid[] = [];
      service.grids$.subscribe((g) => (grids = g));
      expect(grids[0].tree.root.data?.isFocused).toBe(true);
    });

    it("should ignore focusChanged facts from inactive tabs", () => {
      vi.spyOn(IdCreator, "newTerminalId")
        .mockReturnValueOnce("term-1")
        .mockReturnValueOnce("term-2");

      bus.publish({
        type: "TabAdded",
        payload: { tabId: "tab-1", isActive: true },
      } as TabAddedEvent);
      bus.publish({
        type: "TabAdded",
        payload: { tabId: "tab-2", isActive: false },
      } as TabAddedEvent);

      emitSessionFact("term-1", { type: "focusChanged", focused: true });

      emitSessionFact("term-2", { type: "focusChanged", focused: true });

      let grids: Grid[] = [];
      service.grids$.subscribe((g) => (grids = g));
      const activeGrid = grids.find((g) => g.tabId === "tab-1")!;
      expect(activeGrid.tree.root.data?.isFocused).toBe(true);
    });

    it("should handle FocusActiveTerminal action", () => {
      const tabId = "tab-1";
      vi.spyOn(IdCreator, "newTerminalId").mockReturnValue("term-1");
      bus.publish({
        type: "TabAdded",
        payload: { tabId, isActive: true },
      } as TabAddedEvent);

      // Mock focused state
      let grids: Grid[] = [];
      service.grids$.subscribe((g) => (grids = g));
      grids[0].tree.root.data!.isFocused = true;

      const publishSpy = vi.spyOn(bus, "publish");
      bus.publish({
        type: "FocusActiveTerminal",
      } as FocusActiveTerminalAction);

      expect(publishSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "FocusTerminal",
          payload: "term-1",
        }),
      );
    });
  });

  describe("moving panes and tabs", () => {
    const leaf = (terminalId: string) => ({ terminalId });
    const split = (
      splitDirection: "vertical" | "horizontal",
      leftChild: object,
      rightChild: object,
    ) => ({ splitDirection, ratio: 0.5, leftChild, rightChild });

    /** `tab-1` (shown): t1 | t2. `tab-2`: t3 over t4. */
    beforeEach(() => {
      bus.publish({
        type: "TabAdded",
        payload: {
          tabId: "tab-2",
          isActive: false,
          pane: split("horizontal", leaf("t3"), leaf("t4")),
        },
      } as TabAddedEvent);
      bus.publish({
        type: "TabAdded",
        payload: {
          tabId: "tab-1",
          isActive: true,
          pane: split("vertical", leaf("t1"), leaf("t2")),
        },
      } as TabAddedEvent);
    });

    function grid(tabId: string): Grid | undefined {
      let grids: Grid[] = [];
      service.grids$.subscribe((g) => (grids = g));
      return grids.find((g) => g.tabId === tabId);
    }

    /** The grid as nested arrays: `[direction, first, second]` per split, the terminal per pane. */
    function shape(node: Grid["tree"]["root"] | undefined): unknown {
      if (!node) return undefined;
      if (node.isLeaf) return node.data?.terminalId;
      return [node.data?.splitDirection, shape(node.left), shape(node.right)];
    }

    it.each([
      ["left", ["vertical", "t1", "t2"]],
      ["right", ["vertical", "t2", "t1"]],
      ["top", ["horizontal", "t1", "t2"]],
      ["bottom", ["horizontal", "t2", "t1"]],
    ] as const)("splits the target pane on the %s and puts the pane there", (side, expected) => {
      service.movePane("t1", { terminalId: "t2", side });

      expect(shape(grid("tab-1")?.tree.root)).toEqual(expected);
    });

    it("moves a pane into a pane of another tab's grid, keeping its session", () => {
      service.movePane("t2", { terminalId: "t4", side: "right" });

      expect(shape(grid("tab-1")?.tree.root)).toBe("t1");
      expect(shape(grid("tab-2")?.tree.root)).toEqual([
        "horizontal",
        "t3",
        ["vertical", "t4", "t2"],
      ]);
      expect(paneSessionManager.destroy).not.toHaveBeenCalled();
    });

    it("puts a pane beside another tab's whole grid, on the right", () => {
      service.movePane("t2", { tabId: "tab-2" });

      expect(shape(grid("tab-2")?.tree.root)).toEqual([
        "vertical",
        ["horizontal", "t3", "t4"],
        "t2",
      ]);
    });

    it("brings a whole tab into a pane's split and takes the tab out of the bar", () => {
      const publishSpy = vi.spyOn(bus, "publish");

      service.moveTab("tab-2", { terminalId: "t1", side: "left" });

      expect(grid("tab-2")).toBeUndefined();
      expect(shape(grid("tab-1")?.tree.root)).toEqual([
        "vertical",
        ["vertical", ["horizontal", "t3", "t4"], "t1"],
        "t2",
      ]);
      expect(publishSpy).toHaveBeenCalledWith(
        expect.objectContaining({ type: "RemoveTab", payload: "tab-2" }),
      );
      expect(paneSessionManager.destroy).not.toHaveBeenCalled();
    });

    it("brings the tab along when its only pane is moved", () => {
      service.movePane("t2", { terminalId: "t4", side: "top" });
      service.movePane("t1", { terminalId: "t3", side: "bottom" });

      expect(grid("tab-1")).toBeUndefined();
      expect(shape(grid("tab-2")?.tree.root)).toEqual([
        "horizontal",
        ["horizontal", "t3", "t1"],
        ["horizontal", "t2", "t4"],
      ]);
    });

    it("ends the sessions of a removed tab, a pane moved into it included, and no others", () => {
      service.movePane("t2", { terminalId: "t4", side: "left" });

      bus.publish({ type: "TabRemoved", payload: "tab-2" } as TabRemovedEvent);

      expect(paneSessionManager.destroy).toHaveBeenCalledWith("t3");
      expect(paneSessionManager.destroy).toHaveBeenCalledWith("t4");
      expect(paneSessionManager.destroy).toHaveBeenCalledWith("t2");
      expect(paneSessionManager.destroy).not.toHaveBeenCalledWith("t1");
    });

    describe("the keyboard after a move", () => {
      let frames: FrameRequestCallback[];
      const nextFrame = () => {
        for (const frame of frames.splice(0)) frame(0);
      };
      const focusedIn = (tabId: string) =>
        grid(tabId)?.tree.first((node) => node.isLeaf && !!node.data?.isFocused)?.data?.terminalId;

      beforeEach(() => {
        frames = [];
        vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => frames.push(frame));
        bus.publish({ type: "FocusTerminal", payload: "t1" });
      });

      afterEach(() => {
        vi.unstubAllGlobals();
      });

      it("goes to a pane dropped on another tab, when that tab is shown", () => {
        service.movePane("t1", { tabId: "tab-2" });
        bus.publish({ type: "TabSelected", payload: "tab-2" } as TabSelectedEvent);
        nextFrame();

        expect(focusedIn("tab-2")).toBe("t1");
      });

      it("leaves the tab a focused pane was taken from one pane with the keyboard, and its title", () => {
        const publishSpy = vi.spyOn(bus, "publish");

        service.movePane("t1", { tabId: "tab-2" });

        expect(focusedIn("tab-1")).toBe("t2");
        expect(publishSpy).toHaveBeenCalledWith(
          expect.objectContaining({
            type: "ChangeTabTitle",
            payload: expect.objectContaining({ tabId: "tab-1" }),
          }),
        );
      });
    });

    it("does not move a pane onto itself, nor a tab into its own grid", () => {
      service.movePane("t1", { terminalId: "t1", side: "left" });
      service.moveTab("tab-1", { terminalId: "t2", side: "left" });

      expect(shape(grid("tab-1")?.tree.root)).toEqual(["vertical", "t1", "t2"]);
    });
  });
});
