import { type Signal, signal, type WritableSignal } from "@angular/core";
import type { ConfigService } from "@cogno/core/infrastructure/config/config.service";
import type { WorkspaceEntryContract } from "@cogno/core/workbench/workspace/workspace-entry";
import type { WorkspaceHostApplicationService } from "@cogno/core/workbench/workspace/workspace-host-application.service";
import type { ContextMenuOverlayService } from "@cogno/shared/ui";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConfigServiceMock } from "../../../__test__/mocks/config-service.mock";
import { getDestroyRef } from "../../../__test__/test-factory";
import { SelectedWorkspaceHeaderComponent } from "./selected-workspace-header.component";

type ContextMenuOverlayPort = Pick<ContextMenuOverlayService, "openAtElement">;

type SelectedWorkspaceHeaderInternals = {
  activeWorkspace: Signal<WorkspaceEntryContract | undefined>;
  openWorkspaceMenu: (event: Event) => void;
};

describe("SelectedWorkspaceHeaderComponent", () => {
  let workspaceEntries: WritableSignal<ReadonlyArray<WorkspaceEntryContract>>;
  let restoreWorkspaceMock: ReturnType<
    typeof vi.fn<WorkspaceHostApplicationService["restoreWorkspaceById"]>
  >;
  let openAtElementMock: ReturnType<typeof vi.fn<ContextMenuOverlayService["openAtElement"]>>;
  let component: SelectedWorkspaceHeaderComponent;

  beforeEach(() => {
    workspaceEntries = signal<ReadonlyArray<WorkspaceEntryContract>>([
      { id: "WS-1", name: "Workspace One", color: "blue", isActive: true, isOpen: true },
      { id: "WS-2", name: "Workspace Two", color: "red", isActive: false, isOpen: true },
      { id: "WS-3", name: "Workspace Three", isActive: false, isOpen: false },
    ]);
    restoreWorkspaceMock = vi
      .fn<WorkspaceHostApplicationService["restoreWorkspaceById"]>()
      .mockResolvedValue(undefined);
    openAtElementMock = vi.fn<ContextMenuOverlayService["openAtElement"]>();

    const workspaceHostPort = {
      workspaceEntries,
      restoreWorkspaceById: restoreWorkspaceMock,
      saveWorkspace: vi.fn().mockResolvedValue(undefined),
      closeWorkspace: vi.fn().mockResolvedValue(undefined),
      reorderWorkspaces: vi.fn().mockResolvedValue(undefined),
      persistWorkspaceOrder: vi.fn().mockResolvedValue(undefined),
      openCreateWorkspaceDialog: vi.fn(),
      openEditWorkspaceDialog: vi.fn(),
      deleteWorkspace: vi.fn().mockResolvedValue(undefined),
    } as unknown as WorkspaceHostApplicationService;
    const contextMenuOverlayService: ContextMenuOverlayPort = {
      openAtElement: openAtElementMock,
    };

    const configService = new ConfigServiceMock();
    configService.setConfig({ general: { session_restore: { enabled: true } } } as never);

    component = new SelectedWorkspaceHeaderComponent(
      workspaceHostPort,
      contextMenuOverlayService as ContextMenuOverlayService,
      configService as unknown as ConfigService,
      getDestroyRef(),
    );
  });

  it("enables the dropdown as soon as there is more than one workspace", () => {
    expect((component as any).hasWorkspaceMenu()).toBe(true);

    workspaceEntries.set([
      { id: "WS-1", name: "Workspace One", isActive: true, isOpen: true },
      { id: "WS-2", name: "Workspace Two", isActive: false, isOpen: false },
    ]);

    expect((component as any).hasWorkspaceMenu()).toBe(true);

    workspaceEntries.set([{ id: "WS-1", name: "Workspace One", isActive: true, isOpen: true }]);

    expect((component as any).hasWorkspaceMenu()).toBe(false);
  });

  it("opens a capped menu with the open workspaces first and the closed ones below", () => {
    const button = document.createElement("button");
    const preventDefault = vi.fn();
    const stopPropagation = vi.fn();

    (component as any).openWorkspaceMenu({
      currentTarget: button,
      preventDefault,
      stopPropagation,
    });

    expect(preventDefault).toHaveBeenCalledTimes(1);
    expect(stopPropagation).toHaveBeenCalledTimes(1);
    expect(openAtElementMock).toHaveBeenCalledTimes(1);

    const menuConfig = openAtElementMock.mock.calls[0][1] as {
      items: Array<{ label?: string; separator?: boolean; dimmed?: boolean; action?: () => void }>;
      maxHeight?: string;
    };
    // Closed workspaces are dimmed: "(name)".
    expect(
      menuConfig.items.map((item) =>
        item.separator ? "---" : item.dimmed ? `(${item.label})` : item.label,
      ),
    ).toEqual(["Workspace One", "Workspace Two", "---", "(Workspace Three)"]);
    expect(menuConfig.maxHeight).toBe("20rem");

    menuConfig.items[1].action?.();
    expect(restoreWorkspaceMock).toHaveBeenCalledWith("WS-2");

    menuConfig.items[3].action?.();
    expect(restoreWorkspaceMock).toHaveBeenCalledWith("WS-3");

    menuConfig.items[0].action?.();
    expect(restoreWorkspaceMock).toHaveBeenCalledTimes(2);
  });

  it("shows the default workspace with a menu when other workspaces exist, even closed ones", () => {
    workspaceEntries.set([
      { id: "WS-DEFAULT", name: "Default Workspace", isActive: true, isOpen: true },
      { id: "WS-1", name: "Workspace One", isActive: false, isOpen: false },
    ]);

    expect((component as unknown as SelectedWorkspaceHeaderInternals).activeWorkspace()?.name).toBe(
      "Default Workspace",
    );
    expect((component as any).hasWorkspaceMenu()).toBe(true);
  });

  it("hides the header when only the default workspace is active", () => {
    workspaceEntries.set([
      { id: "WS-DEFAULT", name: "Default Workspace", isActive: true, isOpen: true },
    ]);

    expect(
      (component as unknown as SelectedWorkspaceHeaderInternals).activeWorkspace(),
    ).toBeUndefined();
  });

  it("shows the default workspace when another workspace is open", () => {
    workspaceEntries.set([
      { id: "WS-DEFAULT", name: "Default Workspace", isActive: true, isOpen: true },
      { id: "WS-1", name: "Workspace One", isActive: false, isOpen: true },
    ]);

    expect((component as unknown as SelectedWorkspaceHeaderInternals).activeWorkspace()?.name).toBe(
      "Default Workspace",
    );
  });

  it("keeps the dirty marker state on the active workspace", () => {
    workspaceEntries.set([
      { id: "WS-1", name: "Workspace One", isActive: true, isOpen: true, isDirty: true },
    ]);

    expect(
      (component as unknown as SelectedWorkspaceHeaderInternals).activeWorkspace()?.isDirty,
    ).toBe(true);
  });

  it("includes the default workspace in the header menu when multiple workspaces are open", () => {
    workspaceEntries.set([
      { id: "WS-DEFAULT", name: "Default Workspace", isActive: false, isOpen: true },
      { id: "WS-1", name: "Workspace One", isActive: true, isOpen: true },
      { id: "WS-2", name: "Workspace Two", isActive: false, isOpen: true },
    ]);

    const button = document.createElement("button");
    (component as unknown as SelectedWorkspaceHeaderInternals).openWorkspaceMenu({
      currentTarget: button,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as Event);

    const menuConfig = openAtElementMock.mock.calls.at(-1)?.[1] as {
      items: Array<{ label: string }>;
    };
    expect(menuConfig.items.map((item) => item.label)).toEqual([
      "Default Workspace",
      "Workspace One",
      "Workspace Two",
    ]);
  });
});
