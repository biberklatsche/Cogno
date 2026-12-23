import { computed, Injectable, Signal, signal } from "@angular/core";
import { TerminalBusyStateService } from "@cogno/core/workbench/terminal/terminal-busy-state.service";
import { ConfirmDialogComponent, ConfirmDialogData, DialogService } from "@cogno/shared/ui";
import { nextGridIndex, SelectionDirection } from "./grid-navigation";
import { WorkspaceEditDialogComponent } from "./workspace-edit-dialog.component";
import { WorkspaceEntryContract } from "./workspace-entry";
import { WorkspaceHostApplicationService } from "./workspace-host-application.service";

export type WorkspaceEntryViewModel = WorkspaceEntryContract & { readonly isSelected: boolean };

/**
 * What the workspace panel talks to. Its own part is the keyboard selection,
 * the edit dialogs and the "terminals are busy" confirmation before closing;
 * the rest goes straight to the application service.
 */
@Injectable({ providedIn: "root" })
export class WorkspaceService {
  private readonly selectedWorkspaceId = signal<string | undefined>(undefined);
  /** How many tiles the panel lays out per row; the panel knows, the keys don't. */
  private columnCount: () => number = () => 1;

  /** The entries with the selection: the chosen one, else the active, else the first. */
  readonly workspaceEntries: Signal<WorkspaceEntryViewModel[]> = computed(() => {
    const entries = this.workspaces.workspaceEntries();
    const chosenId = this.selectedWorkspaceId();
    const selectedId = entries.some((entry) => entry.id === chosenId)
      ? chosenId
      : (entries.find((entry) => entry.isActive) ?? entries.at(0))?.id;
    return entries.map((entry) => ({ ...entry, isSelected: entry.id === selectedId }));
  });

  constructor(
    private readonly workspaces: WorkspaceHostApplicationService,
    private readonly terminalBusyStateService: TerminalBusyStateService,
    private readonly dialogService: DialogService,
  ) {}

  selectNext(direction: SelectionDirection): void {
    const entries = this.workspaceEntries();
    const index = Math.max(
      0,
      entries.findIndex((entry) => entry.isSelected),
    );
    const next = nextGridIndex(index, entries.length, this.columnCount(), direction);
    this.selectedWorkspaceId.set(entries[next]?.id);
  }

  registerColumnCount(columnCount: () => number): void {
    this.columnCount = columnCount;
  }

  unregisterColumnCount(columnCount: () => number): void {
    if (this.columnCount === columnCount) {
      this.columnCount = () => 1;
    }
  }

  async restoreSelectedWorkspace(): Promise<void> {
    const selectedWorkspaceId = this.workspaceEntries().find((entry) => entry.isSelected)?.id;
    if (selectedWorkspaceId) {
      await this.workspaces.restoreWorkspaceById(selectedWorkspaceId);
    }
  }

  restoreWorkspace(workspaceId: string): Promise<void> {
    return this.workspaces.restoreWorkspaceById(workspaceId);
  }

  saveWorkspace(workspaceId: string): Promise<void> {
    return this.workspaces.saveWorkspace(workspaceId);
  }

  /** Deletes the workspace unless the user keeps it because terminals are busy; true once deleted. */
  async deleteWorkspace(workspaceId: string): Promise<boolean> {
    const shouldProceed =
      await this.terminalBusyStateService.confirmProceedIfNoBusyTerminalsInWorkspace(
        "delete this workspace",
        workspaceId,
      );
    if (!shouldProceed) return false;
    await this.workspaces.deleteWorkspace(workspaceId);
    return true;
  }

  reorderWorkspaces(sourceWorkspaceId: string, targetWorkspaceId: string): Promise<void> {
    return this.workspaces.reorderWorkspaces(sourceWorkspaceId, targetWorkspaceId);
  }

  persistWorkspaceOrder(): Promise<void> {
    return this.workspaces.persistWorkspaceOrder();
  }

  /** Deletes what session restore has stored, after asking. */
  async clearRestoreData(): Promise<void> {
    const dialogRef = this.dialogService.open<ConfirmDialogData, boolean>(ConfirmDialogComponent, {
      title: "Delete restore data",
      data: {
        message:
          "Delete the saved session? The terminals that are open now stay as they are. The next launch starts fresh.",
        confirmLabel: "Delete",
        cancelLabel: "Cancel",
      },
      hasBackdrop: true,
      width: "32rem",
      maxWidth: "calc(100vw - 2rem)",
    });
    const confirmed = (await dialogRef.result) ?? false;
    if (confirmed) {
      await this.workspaces.clearRestoreData();
    }
  }

  /** Closes the workspace unless the user keeps it because terminals are busy. */
  async closeWorkspace(workspaceId: string): Promise<void> {
    const shouldProceed =
      await this.terminalBusyStateService.confirmProceedIfNoBusyTerminalsInWorkspace(
        "close this workspace",
        workspaceId,
      );
    if (shouldProceed) {
      await this.workspaces.closeWorkspace(workspaceId);
    }
  }

  openCreateWorkspaceDialog(): void {
    this.dialogService.open(WorkspaceEditDialogComponent, {
      title: "Create workspace",
      width: "420px",
      showCloseButton: true,
      data: this.workspaces.createWorkspaceDraft(),
    });
  }

  openEditWorkspaceDialog(workspaceId: string): void {
    const workspace = this.workspaces.getWorkspaceById(workspaceId);
    if (!workspace) {
      return;
    }
    this.dialogService.open(WorkspaceEditDialogComponent, {
      title: `Edit ${workspace.name}`,
      width: "420px",
      showCloseButton: true,
      data: { ...workspace },
    });
  }
}
