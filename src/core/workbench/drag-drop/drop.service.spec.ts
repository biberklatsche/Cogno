import { ActionHandlers } from "@cogno/core/workbench/actions/action-handlers";
import type { PaneConfig } from "@cogno/core/workbench/grid-layout";
import { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import { afterDrop } from "@cogno/core/workbench/grid-list/drop-preview/drop-layout";
import type { SideMenuService } from "@cogno/core/workbench/side-menu/+state/side-menu.service";
import { isStack, type TabList } from "@cogno/core/workbench/tab-list/+model/tab";
import { TabListService } from "@cogno/core/workbench/tab-list/+state/tab-list.service";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import {
  clear,
  getActionKeybindingPortMock,
  getAppBus,
  getConfigService,
  getDestroyRef,
  getPaneSessionManager,
  getTerminalSessionRegistry,
} from "../../../__test__/test-factory";
import { DropService } from "./drop.service";
import type { Dragged, PaneDropTarget } from "./drop-target";

const leaf = (terminalId: string): PaneConfig => ({ terminalId });
const split = (
  splitDirection: "vertical" | "horizontal",
  leftChild: PaneConfig,
  rightChild: PaneConfig,
): PaneConfig => ({ splitDirection, ratio: 0.5, leftChild, rightChild });

/** A grid as nested arrays: `[direction, first, second]` per split, the terminal per pane. */
function shape(pane: PaneConfig | undefined): unknown {
  if (!pane?.splitDirection) return pane?.terminalId;
  return [pane.splitDirection, shape(pane.leftChild), shape(pane.rightChild)];
}

const pane = (terminalId: string): Dragged => ({ kind: "pane", terminalId, title: "" });

/**
 * Pins what a drop does, with the real tab bar and the real grids on one bus:
 * what the bar shows and how the grids are split afterwards.
 * The bar: `A` (shown): t1 | t2 - `B`: t3 over t4 - `C`: t5.
 */
describe("DropService", () => {
  let drops: DropService;
  let grids: GridListService;
  let tabs: TabListService;
  let placePanel: Mock<SideMenuService["placePanel"]>;

  const gridOf = (tabId: string) =>
    grids.getGridConfigs().find((grid) => grid.tabId === tabId)?.pane;
  /** The bar as ids; a stack as the list of its members. */
  function bar(): unknown[] {
    let slots: TabList = [];
    tabs.slots$.subscribe((each) => (slots = each)).unsubscribe();
    return slots.map((slot) => (isStack(slot) ? slot.tabs.map((tab) => tab.id) : slot.id));
  }
  function activeTab(): string | undefined {
    let slots: TabList = [];
    tabs.slots$.subscribe((each) => (slots = each)).unsubscribe();
    return slots.flatMap((slot) => (isStack(slot) ? slot.tabs : [slot])).find((tab) => tab.isActive)
      ?.id;
  }

  beforeEach(() => {
    const bus = getAppBus();
    grids = new GridListService(
      bus,
      getPaneSessionManager(),
      getTerminalSessionRegistry(),
      getDestroyRef(),
    );
    const config = getConfigService();
    config.setConfig({
      shell: {
        default: "test",
        profiles: {
          test: {
            shell_type: "PowerShell",
            path: "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe",
            inject_cogno_cli: true,
            enable_shell_integration: true,
            load_user_rc: true,
          },
        },
      },
    });
    tabs = new TabListService(
      bus,
      config,
      getActionKeybindingPortMock(),
      new ActionHandlers(bus, getDestroyRef()),
      getDestroyRef(),
    );
    grids.activateWorkspace("ws-1");
    tabs.activateWorkspace("ws-1");
    const tab = (id: string, isActive = false) =>
      ({ id, systemTitle: id, isActive, activeShellType: "unknown" }) as const;
    tabs.addTab(tab("B"), { pane: split("horizontal", leaf("t3"), leaf("t4")) });
    tabs.addTab(tab("C"), { pane: leaf("t5") });
    tabs.addTab(tab("A", true), { pane: split("vertical", leaf("t1"), leaf("t2")) });
    tabs.placeSlot("A", "B", "before");
    placePanel = vi.fn<SideMenuService["placePanel"]>();
    drops = new DropService(grids, tabs, { placePanel } as unknown as SideMenuService);
  });

  afterEach(() => clear());

  it("starts from the bar and the grids the tests below name", () => {
    expect(bar()).toEqual(["A", "B", "C"]);
    expect(activeTab()).toBe("A");
    expect(shape(gridOf("A"))).toEqual(["vertical", "t1", "t2"]);
  });

  describe("a pane", () => {
    it("swaps with a pane of its grid", () => {
      drops.drop(pane("t1"), { kind: "pane", terminalId: "t2", side: "swap" });

      expect(shape(gridOf("A"))).toEqual(["vertical", "t2", "t1"]);
    });

    it("goes into the grid of the tab it is dropped on, and that tab is shown", () => {
      drops.drop(pane("t2"), { kind: "slot", id: "B" });

      expect(shape(gridOf("A"))).toBe("t1");
      expect(shape(gridOf("B"))).toEqual(["vertical", ["horizontal", "t3", "t4"], "t2"]);
      expect(activeTab()).toBe("B");
      expect(bar()).toEqual(["A", "B", "C"]);
    });

    it("becomes a new, shown tab at the gap between two tabs", () => {
      drops.drop(pane("t2"), { kind: "gap", place: { kind: "slot", id: "C", side: "before" } });

      const [a, b, created, c] = bar() as string[];
      expect([a, b, c]).toEqual(["A", "B", "C"]);
      expect(shape(gridOf(created))).toBe("t2");
      expect(shape(gridOf("A"))).toBe("t1");
      expect(activeTab()).toBe(created);
    });

    it("becomes the last tab at the gap at the end of the bar", () => {
      drops.drop(pane("t2"), { kind: "gap" });

      expect(bar().slice(0, 3)).toEqual(["A", "B", "C"]);
      expect(shape(gridOf(bar()[3] as string))).toBe("t2");
    });

    it("becomes a member of a stack at a gap between its members", () => {
      tabs.stackTabs("C", "B");
      const stackId = tabs.stackOfTab("B")?.id ?? "";

      drops.drop(pane("t2"), {
        kind: "gap",
        place: { kind: "segment", id: "C", stackId, side: "before" },
      });

      const [, members] = bar() as [string, string[]];
      expect(members).toHaveLength(3);
      expect([members[0], members[2]]).toEqual(["B", "C"]);
      expect(shape(gridOf(members[1]))).toBe("t2");
    });
  });

  describe("a pane that is its tab's only one", () => {
    it("brings its tab into the grid of the tab it is dropped on", () => {
      drops.drop(pane("t5"), { kind: "slot", id: "B" });

      expect(bar()).toEqual(["A", "B"]);
      expect(shape(gridOf("B"))).toEqual(["vertical", ["horizontal", "t3", "t4"], "t5"]);
      expect(activeTab()).toBe("B");
      expect(getPaneSessionManager().destroy).not.toHaveBeenCalled();
    });

    it("brings its tab to the gap between two tabs, and that tab is shown", () => {
      drops.drop(pane("t5"), { kind: "gap", place: { kind: "slot", id: "B", side: "before" } });

      expect(bar()).toEqual(["A", "C", "B"]);
      expect(activeTab()).toBe("C");
    });

    it("brings its tab to the end of the bar", () => {
      tabs.placeSlot("C", "A", "before");

      drops.drop(pane("t5"), { kind: "gap" });

      expect(bar()).toEqual(["A", "B", "C"]);
    });

    it("stays where it is on its own tab", () => {
      drops.drop(pane("t5"), { kind: "slot", id: "C" });

      expect(bar()).toEqual(["A", "B", "C"]);
      expect(shape(gridOf("C"))).toBe("t5");
    });
  });

  describe("a tab", () => {
    it("is stacked with the tab it is dropped on", () => {
      drops.drop({ kind: "tab", tabId: "C" }, { kind: "slot", id: "B" });

      expect(bar()).toEqual(["A", ["B", "C"]]);
    });

    it("is appended to the stack it is dropped on", () => {
      tabs.stackTabs("C", "B");
      const stackId = tabs.stackOfTab("B")?.id ?? "";

      drops.drop({ kind: "tab", tabId: "A" }, { kind: "slot", id: stackId });

      expect(bar()).toEqual([["B", "C", "A"]]);
    });

    it("brings its whole grid into the pane it is dropped on and leaves the bar", () => {
      drops.drop({ kind: "tab", tabId: "B" }, { kind: "pane", terminalId: "t2", side: "bottom" });

      expect(bar()).toEqual(["A", "C"]);
      expect(gridOf("B")).toBeUndefined();
      expect(shape(gridOf("A"))).toEqual([
        "vertical",
        "t1",
        ["horizontal", "t2", ["horizontal", "t3", "t4"]],
      ]);
      expect(getPaneSessionManager().destroy).not.toHaveBeenCalled();
    });
  });

  /** The preview lays the grid out by its own rules (`afterDrop`); they must be the drop's. */
  describe("the preview", () => {
    const paneTargets: [string, PaneDropTarget][] = [
      ["t1", { kind: "pane", terminalId: "t2", side: "swap" }],
      ["t1", { kind: "pane", terminalId: "t2", side: "left" }],
      ["t1", { kind: "pane", terminalId: "t2", side: "right" }],
      ["t1", { kind: "pane", terminalId: "t2", side: "top" }],
      ["t1", { kind: "pane", terminalId: "t2", side: "bottom" }],
    ];

    it.each(paneTargets)("shows where pane %s lands on %o", (terminalId, target) => {
      const previewed = afterDrop(gridOf("A") ?? {}, leaf(terminalId), target);

      drops.drop(pane(terminalId), target);

      expect(shape(gridOf("A"))).toEqual(shape(previewed));
    });

    it("shows where a pane of another tab lands, once that tab is shown", () => {
      tabs.selectTab("B");
      const target: PaneDropTarget = { kind: "pane", terminalId: "t3", side: "right" };
      const previewed = afterDrop(gridOf("B") ?? {}, leaf("t1"), target);

      drops.drop(pane("t1"), target);

      expect(shape(gridOf("B"))).toEqual(shape(previewed));
    });

    it.each([
      "left",
      "right",
      "top",
      "bottom",
    ] as const)("shows where a whole tab lands on the %s of a pane", (side) => {
      const target: PaneDropTarget = { kind: "pane", terminalId: "t1", side };
      const previewed = afterDrop(gridOf("A") ?? {}, gridOf("B") ?? {}, target);

      drops.drop({ kind: "tab", tabId: "B" }, target);

      expect(shape(gridOf("A"))).toEqual(shape(previewed));
    });
  });

  it("places a side panel beside the one it is dropped at, and nowhere else", () => {
    drops.drop({ kind: "panel", label: "Git" }, { kind: "gap" });
    expect(placePanel).not.toHaveBeenCalled();

    drops.drop({ kind: "panel", label: "Git" }, { kind: "panel", label: "Agents", side: "after" });
    expect(placePanel).toHaveBeenCalledExactlyOnceWith("Git", "Agents", "after");
  });
});
