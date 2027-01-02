import { computed, Injectable, Signal } from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import {
  ManagedWorkspaceContract,
  WorkspaceDetailsContract,
  WorkspacesPort,
} from "@cogno/core/api/workspaces-port";
import { ConfigService } from "@cogno/core/infrastructure/config/config.service";
import { ActionKeybindingPort } from "@cogno/core/infrastructure/keybindings/action-keybinding-port";
import { TerminalBusyStateService } from "@cogno/core/workbench/terminal/terminal-busy-state.service";
import { workspaceBadge } from "@cogno/core/workbench/workspace/workspace-badge";
import { defaultWorkspaceIdContract } from "@cogno/core/workbench/workspace/workspace-entry";
import { WorkspaceHostApplicationService } from "@cogno/core/workbench/workspace/workspace-host-application.service";
import { workspaceShortcutAction } from "@cogno/core/workbench/workspace/workspace-shortcut-action.service";

/** The workspaces as a feature that manages them sees them. */
@Injectable({ providedIn: "root" })
export class WorkspacesAdapterService extends WorkspacesPort {
  readonly workspaces: Signal<ReadonlyArray<ManagedWorkspaceContract>>;

  constructor(
    private readonly host: WorkspaceHostApplicationService,
    private readonly terminalBusyState: TerminalBusyStateService,
    actionKeybinding: ActionKeybindingPort,
    configService: ConfigService,
  ) {
    super();
    // Read in the list below: it also changes what is saved by itself and the keybindings.
    const config = toSignal(configService.config$, { initialValue: undefined });
    this.workspaces = computed(() => {
      // When session restore is on, workspaces save by themselves.
      const restoreEnabled = config()?.general?.session_restore?.enabled ?? true;
      return this.host.workspaceEntries().map((entry, index) => {
        const shortcut = workspaceShortcutAction(index);
        return {
          id: entry.id,
          name: entry.name,
          color: entry.color,
          badge: workspaceBadge(entry, restoreEnabled),
          shortcutLabel: shortcut ? actionKeybinding.getKeybindingLabel(shortcut) : "",
          isFixed: entry.id === defaultWorkspaceIdContract,
          isActive: entry.isActive ?? false,
          isOpen: entry.isOpen ?? false,
          canSave: !restoreEnabled && (entry.isDirty ?? false),
        };
      });
    });
  }

  show(workspaceId: string): Promise<void> {
    return this.host.restoreWorkspaceById(workspaceId);
  }

  async create(details: WorkspaceDetailsContract): Promise<void> {
    await this.host.save({ ...this.host.createWorkspaceDraft(), ...details });
  }

  async edit(workspaceId: string, details: WorkspaceDetailsContract): Promise<void> {
    const workspace = this.host.getWorkspaceById(workspaceId);
    if (workspace) {
      await this.host.save({ ...workspace, ...details });
    }
  }

  save(workspaceId: string): Promise<void> {
    return this.host.saveWorkspace(workspaceId);
  }

  async close(workspaceId: string): Promise<void> {
    if (await this.mayEnd("close this workspace", workspaceId)) {
      await this.host.closeWorkspace(workspaceId);
    }
  }

  async delete(workspaceId: string): Promise<boolean> {
    if (!(await this.mayEnd("delete this workspace", workspaceId))) return false;
    await this.host.deleteWorkspace(workspaceId);
    return true;
  }

  reorder(sourceWorkspaceId: string, targetWorkspaceId: string): Promise<void> {
    return this.host.reorderWorkspaces(sourceWorkspaceId, targetWorkspaceId);
  }

  keepOrder(): Promise<void> {
    return this.host.persistWorkspaceOrder();
  }

  /** True unless the user keeps the workspace because its terminals are busy. */
  private mayEnd(actionLabel: string, workspaceId: string): Promise<boolean> {
    return this.terminalBusyState.confirmProceedIfNoBusyTerminalsInWorkspace(
      actionLabel,
      workspaceId,
    );
  }
}
