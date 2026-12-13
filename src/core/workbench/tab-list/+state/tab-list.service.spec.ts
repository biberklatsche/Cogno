import type { WritableSignal } from "@angular/core";
import { ActionHandlers } from "@cogno/core/workbench/actions/action-handlers";
import { ActionFired, type ActionFiredEvent } from "@cogno/core/workbench/bus/action.models";
import type { AppBus } from "@cogno/core/workbench/bus/app-bus";
import type { ChangeTabTitleEvent } from "@cogno/core/workbench/bus/grid-list/events";
import type {
  CreateTabAction,
  RemoveTabAction,
  SelectTabAction,
} from "@cogno/core/workbench/bus/tab-list/actions";
import { IdCreator } from "@cogno/core/workbench/id-creator";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ConfigServiceMock } from "../../../../__test__/mocks/config-service.mock";
import {
  clear,
  getActionKeybindingPortMock,
  getAppBus,
  getConfigService,
  getDestroyRef,
} from "../../../../__test__/test-factory";
import { flatTabs, type Tab } from "../+model/tab";
import { TabListService } from "./tab-list.service";

describe("TabListService", () => {
  let service: TabListService;
  let bus: AppBus;
  let configService: ConfigServiceMock;

  beforeEach(() => {
    bus = getAppBus();
    configService = getConfigService();
    configService.setConfig({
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

    service = new TabListService(
      bus,
      configService,
      getActionKeybindingPortMock(),
      new ActionHandlers(bus, getDestroyRef()),
      getDestroyRef(),
    );
  });

  afterEach(() => {
    clear();
  });

  function createActionEvent(
    actionName: string,
    options?: { args?: string[]; triggerAll?: boolean },
  ): ActionFiredEvent {
    return ActionFired.create(
      actionName,
      options?.triggerAll
        ? {
            broadcast: true,
            workspace: false,
            unconsumed: false,
            performable: false,
            always: false,
          }
        : {
            broadcast: false,
            workspace: false,
            unconsumed: false,
            performable: false,
            always: false,
          },
      options?.args,
    );
  }

  it("should be created", () => {
    expect(service).toBeTruthy();
  });

  describe("Event Handling", () => {
    it("should handle CreateTab event", () => {
      const event: CreateTabAction = {
        type: "CreateTab",
        payload: { tabId: "created-tab", systemTitle: "Moved Pane", isActive: true },
      };
      bus.publish(event);

      let currentTabs: Tab[] = [];
      service.slots$.subscribe((slots) => (currentTabs = flatTabs(slots)));
      expect(currentTabs.length).toBe(1);
      expect(currentTabs[0].id).toBe("created-tab");
      expect(currentTabs[0].systemTitle).toBe("Moved Pane");
      expect(currentTabs[0].isActive).toBe(true);
    });

    it("passes on what a created tab's pane shows, and that it takes the shell over", () => {
      const added: unknown[] = [];
      bus.on$("TabAdded").subscribe((event) => added.push(event.payload));

      bus.publish({
        type: "CreateTab",
        payload: {
          tabId: "remote-tab",
          pane: { terminalId: "t1", host: "office" },
          takeOver: true,
        },
      });

      expect(added).toEqual([
        expect.objectContaining({
          tabId: "remote-tab",
          pane: { terminalId: "t1", host: "office" },
          takeOver: true,
        }),
      ]);
    });

    it("should handle SelectTab event", () => {
      const tab: Tab = { id: "t1", systemTitle: "T1", isActive: false, activeShellType: "unknown" };
      service.addTab(tab);

      const spy = vi.spyOn(service, "selectTab");
      const event: SelectTabAction = { type: "SelectTab", payload: "t1" };
      bus.publish(event);

      expect(spy).toHaveBeenCalledWith("t1");
    });

    it("should handle RemoveTab event", () => {
      const tab: Tab = { id: "t1", systemTitle: "T1", isActive: true, activeShellType: "unknown" };
      service.addTab(tab);

      const spy = vi.spyOn(service, "removeTab");
      const event: RemoveTabAction = { type: "RemoveTab", payload: "t1" };
      bus.publish(event);

      expect(spy).toHaveBeenCalledWith("t1");
    });

    it("should handle ChangeTabTitle event", () => {
      const tab: Tab = {
        id: "t1",
        systemTitle: "Old Title",
        isActive: true,
        activeShellType: "unknown",
      };
      service.addTab(tab);

      const event: ChangeTabTitleEvent = {
        type: "ChangeTabTitle",
        payload: { tabId: "t1", title: "New Title" },
      };
      bus.publish(event);

      let currentTabs: Tab[] = [];
      service.slots$.subscribe((slots) => (currentTabs = flatTabs(slots)));
      expect(currentTabs[0].systemTitle).toBe("New Title");
    });
  });

  describe("ActionFired events", () => {
    it("should handle new_tab action", () => {
      vi.spyOn(IdCreator, "newTabId").mockReturnValue("new-t");
      const spy = vi.spyOn(service, "addTab");

      const event = createActionEvent("new_tab");
      bus.publish(event);

      expect(spy).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "new-t",
          systemTitle: "Shell",
          activeShellType: "PowerShell",
        }),
        { pane: { shellName: "test" } },
      );
      expect(event.performed).toBe(true);
      expect(event.defaultPrevented).toBe(true);
    });

    it("should handle new_tab action with a specific shell profile", () => {
      vi.spyOn(IdCreator, "newTabId").mockReturnValue("new-shell-tab");
      const publishSpy = vi.spyOn(bus, "publish");

      const event = createActionEvent("new_tab", { args: ["test"] });
      bus.publish(event);

      expect(publishSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "TabAdded",
          payload: expect.objectContaining({
            tabId: "new-shell-tab",
            pane: { shellName: "test" },
          }),
        }),
      );
    });

    it("should handle open_shell_1 like new_tab with the first shell profile", () => {
      vi.spyOn(IdCreator, "newTabId").mockReturnValue("slot-1-tab");
      const publishSpy = vi.spyOn(bus, "publish");

      const event = createActionEvent("open_shell_1");
      bus.publish(event);

      expect(publishSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "TabAdded",
          payload: expect.objectContaining({
            tabId: "slot-1-tab",
            pane: { shellName: "test" },
          }),
        }),
      );
      expect(event.performed).toBe(true);
      expect(event.defaultPrevented).toBe(true);
    });

    it("should do nothing for open_shell_2 when no second shell profile exists", () => {
      const publishSpy = vi.spyOn(bus, "publish");

      const event = createActionEvent("open_shell_2");
      bus.publish(event);

      expect(publishSpy).not.toHaveBeenCalledWith(
        expect.objectContaining({
          type: "TabAdded",
        }),
      );
      expect(event.performed).toBe(true);
      expect(event.defaultPrevented).toBe(true);
    });

    it("should handle close_tab action", () => {
      const tab: Tab = { id: "t1", systemTitle: "T1", isActive: true, activeShellType: "unknown" };
      service.addTab(tab);
      const spy = vi.spyOn(service, "removeTab");

      const event = createActionEvent("close_tab");
      bus.publish(event);

      expect(spy).toHaveBeenCalledWith("t1");
      expect(event.performed).toBe(true);
    });

    it("should handle select_next_tab action", () => {
      service.addTab({ id: "t1", systemTitle: "T1", isActive: true, activeShellType: "unknown" });
      service.addTab({ id: "t2", systemTitle: "T2", isActive: false, activeShellType: "unknown" });

      const event = createActionEvent("select_next_tab");
      bus.publish(event);

      let currentTabs: Tab[] = [];
      service.slots$.subscribe((slots) => (currentTabs = flatTabs(slots)));
      expect(currentTabs.find((t) => t.id === "t2")?.isActive).toBe(true);
      expect(event.performed).toBe(true);
      expect(event.defaultPrevented).toBe(true);
    });

    it("should handle select_previous_tab action", () => {
      service.addTab({ id: "t1", systemTitle: "T1", isActive: true, activeShellType: "unknown" });
      service.addTab({ id: "t2", systemTitle: "T2", isActive: false, activeShellType: "unknown" });

      service.selectTab("t2");

      const event = createActionEvent("select_previous_tab");
      bus.publish(event);

      let currentTabs: Tab[] = [];
      service.slots$.subscribe((slots) => (currentTabs = flatTabs(slots)));
      expect(currentTabs.find((t) => t.id === "t1")?.isActive).toBe(true);
      expect(event.performed).toBe(true);
      expect(event.defaultPrevented).toBe(true);
    });

    it("should handle select_tab_2 action by selecting the second tab", () => {
      service.addTab({ id: "t1", systemTitle: "T1", isActive: true, activeShellType: "unknown" });
      service.addTab({ id: "t2", systemTitle: "T2", isActive: false, activeShellType: "unknown" });
      service.addTab({ id: "t3", systemTitle: "T3", isActive: false, activeShellType: "unknown" });

      const event = createActionEvent("select_tab_2");
      bus.publish(event);

      let currentTabs: Tab[] = [];
      service.slots$.subscribe((slots) => (currentTabs = flatTabs(slots)));
      expect(currentTabs.find((t) => t.id === "t2")?.isActive).toBe(true);
      expect(currentTabs.find((t) => t.id === "t1")?.isActive).toBe(false);
      expect(event.performed).toBe(true);
      expect(event.defaultPrevented).toBe(true);
    });

    it("should keep the current tab when select_tab_9 exceeds the tab count", () => {
      service.addTab({ id: "t1", systemTitle: "T1", isActive: true, activeShellType: "unknown" });
      service.addTab({ id: "t2", systemTitle: "T2", isActive: false, activeShellType: "unknown" });

      const event = createActionEvent("select_tab_9");
      bus.publish(event);

      let currentTabs: Tab[] = [];
      service.slots$.subscribe((slots) => (currentTabs = flatTabs(slots)));
      expect(currentTabs.find((t) => t.id === "t1")?.isActive).toBe(true);
      expect(currentTabs.find((t) => t.id === "t2")?.isActive).toBe(false);
      expect(event.performed).toBe(true);
      expect(event.defaultPrevented).toBe(true);
    });

    it("should handle close_other_tabs action", () => {
      service.addTab({ id: "t1", systemTitle: "T1", isActive: false, activeShellType: "unknown" });
      service.addTab({ id: "t2", systemTitle: "T2", isActive: true, activeShellType: "unknown" });
      const spy = vi.spyOn(service, "removeAllTabs");

      const event = createActionEvent("close_other_tabs");
      bus.publish(event);

      expect(spy).toHaveBeenCalledWith("t2");
      expect(event.performed).toBe(true);
    });

    it("should handle close_all_tabs action", () => {
      const spy = vi.spyOn(service, "removeAllTabs");

      const event = createActionEvent("close_all_tabs");
      bus.publish(event);

      expect(spy).toHaveBeenCalled();
      expect(event.performed).toBe(true);
    });
  });

  describe("Tab Management", () => {
    it("should add a tab and publish TabAdded", () => {
      const publishSpy = vi.spyOn(bus, "publish");
      const tab: Tab = { id: "t1", systemTitle: "T1", isActive: true, activeShellType: "unknown" };

      service.addTab(tab);

      let currentTabs: Tab[] = [];
      service.slots$.subscribe((slots) => (currentTabs = flatTabs(slots)));
      expect(currentTabs.length).toBe(1);
      expect(publishSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "TabAdded",
          payload: { tabId: "t1", isActive: true },
        }),
      );
    });

    it("should not add duplicate tab", () => {
      const tab: Tab = { id: "t1", systemTitle: "T1", isActive: true, activeShellType: "unknown" };
      service.addTab(tab);
      service.addTab(tab);

      let currentTabs: Tab[] = [];
      service.slots$.subscribe((slots) => (currentTabs = flatTabs(slots)));
      expect(currentTabs.length).toBe(1);
    });

    it("should deactivate other tabs when adding an active tab", () => {
      service.addTab({ id: "t1", systemTitle: "T1", isActive: true, activeShellType: "unknown" });
      service.addTab({ id: "t2", systemTitle: "T2", isActive: true, activeShellType: "unknown" });

      let currentTabs: Tab[] = [];
      service.slots$.subscribe((slots) => (currentTabs = flatTabs(slots)));
      expect(currentTabs.find((t) => t.id === "t1")?.isActive).toBe(false);
      expect(currentTabs.find((t) => t.id === "t2")?.isActive).toBe(true);
    });

    it("should remove a tab and publish TabRemoved", () => {
      const publishSpy = vi.spyOn(bus, "publish");
      service.addTab({ id: "t1", systemTitle: "T1", isActive: true, activeShellType: "unknown" });

      service.removeTab("t1");

      let currentTabs: Tab[] = [];
      service.slots$.subscribe((slots) => (currentTabs = flatTabs(slots)));
      expect(currentTabs.length).toBe(0);
      expect(publishSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "TabRemoved",
          payload: "t1",
        }),
      );
    });

    it("should select next tab when active tab is removed", () => {
      service.addTab({ id: "t1", systemTitle: "T1", isActive: false, activeShellType: "unknown" });
      service.addTab({ id: "t2", systemTitle: "T2", isActive: true, activeShellType: "unknown" });

      service.removeTab("t2");

      let currentTabs: Tab[] = [];
      service.slots$.subscribe((slots) => (currentTabs = flatTabs(slots)));
      expect(currentTabs[0].isActive).toBe(true);
    });

    it("should select a tab", () => {
      service.addTab({ id: "t1", systemTitle: "T1", isActive: true, activeShellType: "unknown" });
      service.addTab({ id: "t2", systemTitle: "T2", isActive: false, activeShellType: "unknown" });

      service.selectTab("t2");

      let currentTabs: Tab[] = [];
      service.slots$.subscribe((slots) => (currentTabs = flatTabs(slots)));
      expect(currentTabs.find((t) => t.id === "t1")?.isActive).toBe(false);
      expect(currentTabs.find((t) => t.id === "t2")?.isActive).toBe(true);
    });

    it("should remove all tabs except one", () => {
      service.addTab({ id: "t1", systemTitle: "T1", isActive: true, activeShellType: "unknown" });
      service.addTab({ id: "t2", systemTitle: "T2", isActive: false, activeShellType: "unknown" });

      service.removeAllTabs("t1");

      let currentTabs: Tab[] = [];
      service.slots$.subscribe((slots) => (currentTabs = flatTabs(slots)));
      expect(currentTabs.length).toBe(1);
      expect(currentTabs[0].id).toBe("t1");
    });

    it("should reorder tabs", () => {
      service.addTab({ id: "t1", systemTitle: "T1", isActive: true, activeShellType: "unknown" });
      service.addTab({ id: "t2", systemTitle: "T2", isActive: false, activeShellType: "unknown" });
      service.addTab({ id: "t3", systemTitle: "T3", isActive: false, activeShellType: "unknown" });

      service.placeSlot("t1", "t3", "after");

      let currentTabs: Tab[] = [];
      service.slots$.subscribe((slots) => (currentTabs = flatTabs(slots)));
      expect(currentTabs.map((tab) => tab.id)).toEqual(["t2", "t3", "t1"]);
    });
  });

  describe("Rename Logic", () => {
    it("should commit rename", () => {
      service.addTab({ id: "t1", systemTitle: "Old", isActive: true, activeShellType: "unknown" });
      (service as unknown as { _showRename: WritableSignal<string | undefined> })._showRename.set(
        "t1",
      );

      service.commitRename("New Name");

      let currentTabs: Tab[] = [];
      service.slots$.subscribe((slots) => (currentTabs = flatTabs(slots)));
      expect(currentTabs[0].systemTitle).toBe("Old");
      expect(currentTabs[0].userTitle).toBe("New Name");
      expect(service.showRename$()).toBeUndefined();
    });

    it("should close rename and focus terminal", () => {
      const publishSpy = vi.spyOn(bus, "publish");
      service.addTab({ id: "t1", systemTitle: "T1", isActive: true, activeShellType: "unknown" });
      (service as unknown as { _showRename: WritableSignal<string | undefined> })._showRename.set(
        "t1",
      );

      service.closeRename();

      expect(service.showRename$()).toBeUndefined();
      expect(publishSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "FocusActiveTerminal",
        }),
      );
    });

    it("should reset a renamed tab", () => {
      service.addTab({
        id: "t1",
        systemTitle: "C:\\repo",
        userTitle: "Custom Name",
        isActive: true,
        activeShellType: "unknown",
      });

      service.resetTabName("t1");

      let currentTabs: Tab[] = [];
      service.slots$.subscribe((slots) => (currentTabs = flatTabs(slots)));
      expect(currentTabs[0].systemTitle).toBe("C:\\repo");
      expect(currentTabs[0].userTitle).toBeUndefined();
    });
  });

  describe("Context Menu", () => {
    it("should build context menu", () => {
      service.addTab({ id: "t1", systemTitle: "T1", isActive: true, activeShellType: "unknown" });
      service.addTab({ id: "t2", systemTitle: "T2", isActive: false, activeShellType: "unknown" });

      const menu = service.buildContextMenu("t1");

      expect(menu.find((i) => i.label === "Close Tab")).toBeTruthy();
      expect(menu.find((i) => i.label === "Close Other Tabs")).toBeTruthy();
      expect(menu.find((i) => i.label === "Rename tab")).toBeTruthy();
      expect(menu.find((i) => i.custom)).toBeTruthy();
    });

    it("should show reset tab name only for renamed tabs", () => {
      service.addTab({ id: "t1", systemTitle: "T1", isActive: true, activeShellType: "unknown" });
      service.addTab({
        id: "t2",
        systemTitle: "T2",
        userTitle: "Custom Name",
        isActive: false,
        activeShellType: "unknown",
      });

      const unlockedMenu = service.buildContextMenu("t1");
      const lockedMenu = service.buildContextMenu("t2");

      expect(unlockedMenu.find((i) => i.label === "Reset Tab Name")).toBeUndefined();
      expect(lockedMenu.find((i) => i.label === "Reset Tab Name")).toBeTruthy();
    });

    it("should reset tab name from context menu", () => {
      service.addTab({
        id: "t1",
        systemTitle: "C:\\repo",
        userTitle: "Custom Name",
        isActive: true,
        activeShellType: "unknown",
      });
      const menu = service.buildContextMenu("t1");

      menu.find((i) => i.label === "Reset Tab Name")?.action?.();

      let currentTabs: Tab[] = [];
      service.slots$.subscribe((slots) => (currentTabs = flatTabs(slots)));
      expect(currentTabs[0].systemTitle).toBe("C:\\repo");
      expect(currentTabs[0].userTitle).toBeUndefined();
    });

    it("should set color from context menu", () => {
      service.addTab({ id: "t1", systemTitle: "T1", isActive: true, activeShellType: "unknown" });
      const menu = service.buildContextMenu("t1");
      expect(menu.find((i) => i.custom)).toBeTruthy();

      service.setColor("t1", "red");

      let currentTabs: Tab[] = [];
      service.slots$.subscribe((slots) => (currentTabs = flatTabs(slots)));
      expect(currentTabs[0].color).toBe("red");
    });
  });

  describe("Workspace Integration", () => {
    it("should restore tabs from config", () => {
      const configs = [
        {
          tabId: "c1",
          userTitle: "Conf 1",
          isActive: true,
          color: "blue" as const,
        },
      ];

      service.restoreTabs(configs, []);

      let currentTabs: Tab[] = [];
      service.slots$.subscribe((slots) => (currentTabs = flatTabs(slots)));
      expect(currentTabs.length).toBe(1);
      expect(currentTabs[0].id).toBe("c1");
      expect(currentTabs[0].color).toBe("blue");
      // Named by its focused pane once the grid is restored; nothing stored.
      expect(currentTabs[0].systemTitle).toBe("Shell");
      expect(currentTabs[0].userTitle).toBe("Conf 1");
    });

    it("should return tab configs", () => {
      service.addTab({
        id: "t1",
        systemTitle: "C:\\repo",
        userTitle: "T1",
        isActive: true,
        color: "green",
        activeShellType: "unknown",
      });

      const configs = service.getTabConfigs();

      expect(configs.length).toBe(1);
      expect(configs[0].tabId).toBe("t1");
      expect(configs[0].color).toBe("green");
      expect(configs[0]).not.toHaveProperty("systemTitle");
      expect(configs[0].userTitle).toBe("T1");
    });
  });
});
