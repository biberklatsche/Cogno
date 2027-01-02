import { Injector, runInInjectionContext, signal } from "@angular/core";
import type { ConfigService } from "@cogno/core/infrastructure/config/config.service";
import type { Config } from "@cogno/core/infrastructure/config/models/config";
import type { ActionKeybindingPort } from "@cogno/core/infrastructure/keybindings/action-keybinding-port";
import type { TerminalBusyStateService } from "@cogno/core/workbench/terminal/terminal-busy-state.service";
import type { WorkspaceEntryContract } from "@cogno/core/workbench/workspace/workspace-entry";
import type { WorkspaceHostApplicationService } from "@cogno/core/workbench/workspace/workspace-host-application.service";
import { BehaviorSubject } from "rxjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspacesAdapterService } from "./workspaces.adapter.service";

describe("WorkspacesAdapterService", () => {
  const entries = signal<ReadonlyArray<WorkspaceEntryContract>>([]);
  const config$ = new BehaviorSubject<Config>({} as Config);
  let host: Record<
    | "restoreWorkspaceById"
    | "save"
    | "saveWorkspace"
    | "closeWorkspace"
    | "deleteWorkspace"
    | "reorderWorkspaces"
    | "persistWorkspaceOrder",
    ReturnType<typeof vi.fn>
  >;
  let mayProceed: ReturnType<typeof vi.fn>;
  let adapter: WorkspacesAdapterService;

  const restore = (enabled: boolean) =>
    config$.next({ general: { session_restore: { enabled } } } as Config);

  beforeEach(() => {
    entries.set([
      { id: "WS-DEFAULT", name: "Default Workspace", isActive: true, isOpen: true },
      { id: "WS-1", name: "Project One", color: "blue", isDirty: true },
    ]);
    restore(true);
    host = {
      restoreWorkspaceById: vi.fn().mockResolvedValue(undefined),
      save: vi.fn().mockResolvedValue("id"),
      saveWorkspace: vi.fn().mockResolvedValue(undefined),
      closeWorkspace: vi.fn().mockResolvedValue(undefined),
      deleteWorkspace: vi.fn().mockResolvedValue(undefined),
      reorderWorkspaces: vi.fn().mockResolvedValue(undefined),
      persistWorkspaceOrder: vi.fn().mockResolvedValue(undefined),
    };
    mayProceed = vi.fn().mockResolvedValue(true);
    adapter = runInInjectionContext(
      Injector.create({ providers: [] }),
      () =>
        new WorkspacesAdapterService(
          {
            workspaceEntries: entries,
            createWorkspaceDraft: () => ({
              id: "draft",
              name: "",
              grids: [],
              tabs: [],
              stacks: [],
            }),
            getWorkspaceById: (id: string) =>
              id === "WS-1" ? { id, name: "Project One", color: "blue", position: 1 } : undefined,
            ...host,
          } as unknown as WorkspaceHostApplicationService,
          {
            confirmProceedIfNoBusyTerminalsInWorkspace: mayProceed,
          } as unknown as TerminalBusyStateService,
          { getKeybindingLabel: (action: string) => `keys of ${action}` } as ActionKeybindingPort,
          { config$ } as unknown as ConfigService,
        ),
    );
  });

  it("lists the workspaces with what a manager shows of them", () => {
    expect(adapter.workspaces()).toEqual([
      expect.objectContaining({
        id: "WS-DEFAULT",
        isFixed: true,
        isActive: true,
        isOpen: true,
        canSave: false,
        shortcutLabel: "keys of select_workspace_default",
      }),
      expect.objectContaining({
        id: "WS-1",
        name: "Project One",
        color: "blue",
        isFixed: false,
        isActive: false,
        isOpen: false,
        shortcutLabel: "keys of select_workspace_1",
        badge: expect.objectContaining({ letter: "P", color: "var(--color-blue)" }),
      }),
    ]);
  });

  it("lets a changed workspace be saved only while workspaces do not save by themselves", () => {
    expect(adapter.workspaces()[1].canSave).toBe(false);

    restore(false);

    expect(adapter.workspaces()[1].canSave).toBe(true);
  });

  it("creates a workspace from a draft with the user's details", async () => {
    await adapter.create({ name: "New", color: "red" });

    expect(host.save).toHaveBeenCalledWith(
      expect.objectContaining({ id: "draft", name: "New", color: "red" }),
    );
  });

  it("edits a workspace and keeps the rest of it", async () => {
    await adapter.edit("WS-1", { name: "Renamed", color: undefined });
    await adapter.edit("WS-9", { name: "Gone" });

    expect(host.save).toHaveBeenCalledExactlyOnceWith({
      id: "WS-1",
      name: "Renamed",
      color: undefined,
      position: 1,
    });
  });

  it("closes and deletes unless the user keeps a workspace whose terminals are busy", async () => {
    await adapter.close("WS-1");
    expect(await adapter.delete("WS-1")).toBe(true);
    expect(host.closeWorkspace).toHaveBeenCalledWith("WS-1");
    expect(host.deleteWorkspace).toHaveBeenCalledWith("WS-1");

    mayProceed.mockResolvedValue(false);
    await adapter.close("WS-1");
    expect(await adapter.delete("WS-1")).toBe(false);
    expect(host.closeWorkspace).toHaveBeenCalledTimes(1);
    expect(host.deleteWorkspace).toHaveBeenCalledTimes(1);
  });

  it("hands showing, saving and the order to the workspaces", async () => {
    await adapter.show("WS-1");
    await adapter.save("WS-1");
    await adapter.reorder("WS-1", "WS-2");
    await adapter.keepOrder();

    expect(host.restoreWorkspaceById).toHaveBeenCalledWith("WS-1");
    expect(host.saveWorkspace).toHaveBeenCalledWith("WS-1");
    expect(host.reorderWorkspaces).toHaveBeenCalledWith("WS-1", "WS-2");
    expect(host.persistWorkspaceOrder).toHaveBeenCalledTimes(1);
  });
});
