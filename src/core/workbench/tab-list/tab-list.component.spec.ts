import { ElementRef, Injector, provideZonelessChangeDetection } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { BrowserTestingModule, platformBrowserTesting } from "@angular/platform-browser/testing";
import { ActionHandlers } from "@cogno/core/workbench/actions/action-handlers";
import { BusyIndicatorService } from "@cogno/core/workbench/busy-indicator/busy-indicator.service";
import { DragDropService } from "@cogno/core/workbench/drag-drop/drag-drop.service";
import { DragPreviewService } from "@cogno/core/workbench/drag-drop/drag-preview.service";
import { flatTabs } from "@cogno/core/workbench/tab-list/+model/tab";
import { TabListService } from "@cogno/core/workbench/tab-list/+state/tab-list.service";
import { ContextMenuOverlayService } from "@cogno/shared/ui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clear,
  getActionKeybindingPortMock,
  getAppBus,
  getConfigService,
  getDestroyRef,
} from "../../../__test__/test-factory";
import type { Tab } from "./+model/tab";
import { TabListComponent } from "./tab-list.component";

TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());

describe("TabListComponent", () => {
  let tabListService: TabListService;

  function createComponent(): TabListComponent {
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: TabListService, useValue: tabListService },
        { provide: ContextMenuOverlayService, useValue: { openAtElement: vi.fn() } },
        { provide: DragPreviewService, useValue: { stopDragPreview: vi.fn() } },
        { provide: BusyIndicatorService, useValue: { forTab$: vi.fn() } },
      ],
    });

    return TestBed.runInInjectionContext(
      () =>
        new TabListComponent(
          TestBed.inject(TabListService),
          TestBed.inject(ContextMenuOverlayService),
          new DragDropService(TestBed.inject(DragPreviewService), {} as never),
          TestBed.inject(BusyIndicatorService),
          { forTab$: vi.fn() } as never,
          {} as never,
          new ElementRef(document.createElement("app-tab-list")),
          TestBed.inject(Injector),
        ),
    );
  }

  function fakeContextMenuEvent(): MouseEvent {
    return {
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      currentTarget: document.createElement("button"),
    } as unknown as MouseEvent;
  }

  beforeEach(() => {
    tabListService = new TabListService(
      getAppBus(),
      getConfigService(),
      getActionKeybindingPortMock(),
      new ActionHandlers(getAppBus(), getDestroyRef()),
      getDestroyRef(),
    );
    tabListService.activateWorkspace("ws-1");
    tabListService.addTab({
      id: "t1",
      systemTitle: "T1",
      isActive: true,
      activeShellType: "unknown",
    });
  });

  afterEach(() => {
    clear();
  });

  it("says a tab's directory in its tooltip, its title until that is known", () => {
    const component = createComponent();
    const tab: Tab = { id: "t", systemTitle: "vim", isActive: true, activeShellType: "unknown" };

    expect(component.tooltipOf(tab, "/dev/api", undefined)).toBe("/dev/api");
    expect(component.tooltipOf(tab, undefined, undefined)).toBe("vim");
    expect(component.tooltipOf(tab, "/dev/api", undefined, "Not connected to office")).toBe(
      "/dev/api - Not connected to office",
    );
    expect(component.badgesOf(undefined, undefined)).toEqual([]);
    expect(
      component.badgesOf({ running: "nas", missing: "office", why: "" }, { by: "", all: false }),
    ).toEqual([
      { kind: "runs", name: "nas" },
      { kind: "missing", name: "office" },
      { kind: "shows", name: "" },
    ]);
    expect(component.tooltipOf(tab, "/dev/api", { by: "office", all: true })).toBe(
      "/dev/api - shown on office",
    );
  });

  describe("colorVariable", () => {
    it("resolves the css variable from the color name", () => {
      const component = createComponent();

      expect(component.colorVariable("red")).toBe("var(--color-red)");
    });

    it("returns undefined without a color", () => {
      const component = createComponent();

      expect(component.colorVariable(undefined)).toBeUndefined();
    });
  });

  describe("context menu color picker", () => {
    it("reflects the tab's current color as soon as the menu is built", () => {
      tabListService.setColor("t1", "blue");
      const component = createComponent();

      component.buildContextMenu(fakeContextMenuEvent(), "t1");

      expect(component.contextMenuSelectedColor()).toBe("blue");
    });

    it("updates the selected color immediately after picking, without reopening the menu", () => {
      const component = createComponent();
      component.buildContextMenu(fakeContextMenuEvent(), "t1");
      expect(component.contextMenuSelectedColor()).toBeUndefined();

      component.onTabColorPick("green");

      expect(component.contextMenuSelectedColor()).toBe("green");
    });

    it("colours the stack whose menu is open, not a member", () => {
      tabListService.addTab({
        id: "t2",
        systemTitle: "T2",
        isActive: false,
        activeShellType: "unknown",
      });
      tabListService.stackTabs("t2", "t1");
      const stackId = tabListService.stackOfTab("t1")?.id ?? "";
      const component = createComponent();
      component.buildStackContextMenu(fakeContextMenuEvent(), stackId);
      expect(component.contextMenuSelectedColor()).toBeUndefined();

      component.onTabColorPick("red");

      expect(component.contextMenuSelectedColor()).toBe("red");
      expect(tabListService.getTabStackConfigs()[0].color).toBe("red");
      expect(tabListService.getTabConfigs().every((tab) => tab.color === undefined)).toBe(true);
    });

    it("delegates the picked color to TabListService", () => {
      const component = createComponent();
      component.buildContextMenu(fakeContextMenuEvent(), "t1");

      component.onTabColorPick("magenta");

      let currentColor: string | undefined;
      tabListService.slots$.subscribe((slots) => {
        currentColor = flatTabs(slots).find((tab) => tab.id === "t1")?.color;
      });
      expect(currentColor).toBe("magenta");
    });

    it("does nothing when no tab context menu is open", () => {
      const component = createComponent();

      component.onTabColorPick("red");

      let currentColor: string | undefined;
      tabListService.slots$.subscribe((slots) => {
        currentColor = flatTabs(slots).find((tab) => tab.id === "t1")?.color;
      });
      expect(currentColor).toBeUndefined();
    });
  });
});
