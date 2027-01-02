import { signal, type WritableSignal } from "@angular/core";
import type { ManagedWorkspaceContract, WorkspacesPort } from "@cogno/core/api/workspaces-port";
import type { DialogService } from "@cogno/shared/ui";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceManagerService } from "./workspace-manager.service";

function workspace(
  id: string,
  name: string,
  overrides: Partial<ManagedWorkspaceContract> = {},
): ManagedWorkspaceContract {
  return {
    id,
    name,
    badge: { letter: name[0], color: "var(--color-green)" },
    shortcutLabel: "",
    isFixed: false,
    isActive: false,
    isOpen: false,
    canSave: false,
    ...overrides,
  };
}

describe("WorkspaceManagerService", () => {
  let service: WorkspaceManagerService;
  let workspaces: WritableSignal<ReadonlyArray<ManagedWorkspaceContract>>;
  let port: { [K in Exclude<keyof WorkspacesPort, "workspaces">]: ReturnType<typeof vi.fn> };
  let openDialog: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    workspaces = signal<ReadonlyArray<ManagedWorkspaceContract>>([
      workspace("WS-DEFAULT", "Default Workspace", { isActive: true, isFixed: true }),
      workspace("WS-1", "Project One", { color: "blue" }),
      workspace("WS-2", "Project Two", { color: "red" }),
    ]);
    port = {
      show: vi.fn().mockResolvedValue(undefined),
      create: vi.fn().mockResolvedValue(undefined),
      edit: vi.fn().mockResolvedValue(undefined),
      save: vi.fn().mockResolvedValue(undefined),
      close: vi.fn().mockResolvedValue(undefined),
      delete: vi.fn().mockResolvedValue(true),
      reorder: vi.fn().mockResolvedValue(undefined),
      keepOrder: vi.fn().mockResolvedValue(undefined),
    };
    openDialog = vi.fn();

    service = new WorkspaceManagerService(
      { workspaces, ...port } as unknown as WorkspacesPort,
      { open: openDialog } as unknown as DialogService,
    );
  });

  it("selects the active workspace until the user chooses another", () => {
    const entries = service.workspaceEntries();

    expect(entries.length).toBe(3);
    expect(entries[0].isSelected).toBe(true);
  });

  it("selects the next workspace in the panel's grid", () => {
    service.registerColumnCount(() => 2);

    service.selectNext("right");

    expect(service.workspaceEntries()[1].isSelected).toBe(true);
  });

  it("moves through the grid with the registered column count", () => {
    workspaces.set([...workspaces(), workspace("WS-3", "Project Three", { color: "yellow" })]);
    service.registerColumnCount(() => 2);

    service.selectNext("right");
    service.selectNext("down");

    expect(service.workspaceEntries()[3].isSelected).toBe(true);
  });

  it("falls back to one column when no panel is registered", () => {
    service.selectNext("right");
    service.selectNext("down");

    expect(service.workspaceEntries()[2].isSelected).toBe(true);
  });

  it("shows the selected workspace", async () => {
    service.selectNext("right");

    await service.restoreSelectedWorkspace();

    expect(port.show).toHaveBeenCalledWith("WS-1");
  });

  it("hands close, save, delete and the order to the workspaces", async () => {
    await service.closeWorkspace("WS-1");
    await service.reorderWorkspaces("WS-2", "WS-1");
    await service.persistWorkspaceOrder();
    await service.saveWorkspace("WS-1");

    expect(port.close).toHaveBeenCalledWith("WS-1");
    expect(port.reorder).toHaveBeenCalledWith("WS-2", "WS-1");
    expect(port.keepOrder).toHaveBeenCalledTimes(1);
    expect(port.save).toHaveBeenCalledWith("WS-1");
  });

  it("says whether the workspace was deleted, as the user may keep it", async () => {
    expect(await service.deleteWorkspace("WS-2")).toBe(true);

    port.delete.mockResolvedValue(false);
    expect(await service.deleteWorkspace("WS-2")).toBe(false);
  });

  it("knows the workspace that stays where it is", () => {
    expect(service.isFixed("WS-DEFAULT")).toBe(true);
    expect(service.isFixed("WS-1")).toBe(false);
  });

  it("opens the dialog empty to create a workspace", () => {
    service.openCreateWorkspaceDialog();

    expect(openDialog).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ title: "Create workspace", data: { name: "" } }),
    );
  });

  it("opens the dialog with the workspace to edit it", () => {
    service.openEditWorkspaceDialog("WS-1");

    expect(openDialog).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        title: "Edit Project One",
        data: { id: "WS-1", name: "Project One", color: "blue" },
      }),
    );
  });

  it("opens no dialog for a workspace that is gone", () => {
    service.openEditWorkspaceDialog("WS-9");

    expect(openDialog).not.toHaveBeenCalled();
  });
});
