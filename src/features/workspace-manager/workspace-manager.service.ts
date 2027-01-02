import { computed, Injectable, Signal, signal } from "@angular/core";
import { ManagedWorkspaceContract, WorkspacesPort } from "@cogno/core/api/workspaces-port";
import { DialogService } from "@cogno/shared/ui";
import { nextGridIndex, SelectionDirection } from "./grid-navigation";
import {
  WorkspaceDialogData,
  WorkspaceEditDialogComponent,
} from "./workspace-edit-dialog.component";

export type WorkspaceEntryViewModel = ManagedWorkspaceContract & { readonly isSelected: boolean };

/**
 * What the workspace panel talks to. Its own part is the keyboard selection
 * and the edit dialogs; the rest goes straight to the workspaces.
 */
@Injectable({ providedIn: "root" })
export class WorkspaceManagerService {
  private readonly selectedWorkspaceId = signal<string | undefined>(undefined);
  /** How many tiles the panel lays out per row; the panel knows, the keys don't. */
  private columnCount: () => number = () => 1;

  /** The entries with the selection: the chosen one, else the active, else the first. */
  readonly workspaceEntries: Signal<WorkspaceEntryViewModel[]> = computed(() => {
    const entries = this.workspaces.workspaces();
    const chosenId = this.selectedWorkspaceId();
    const selectedId = entries.some((entry) => entry.id === chosenId)
      ? chosenId
      : (entries.find((entry) => entry.isActive) ?? entries.at(0))?.id;
    return entries.map((entry) => ({ ...entry, isSelected: entry.id === selectedId }));
  });

  constructor(
    private readonly workspaces: WorkspacesPort,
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
      await this.workspaces.show(selectedWorkspaceId);
    }
  }

  restoreWorkspace(workspaceId: string): Promise<void> {
    return this.workspaces.show(workspaceId);
  }

  saveWorkspace(workspaceId: string): Promise<void> {
    return this.workspaces.save(workspaceId);
  }

  /** True once deleted; the user may keep a workspace whose terminals are busy. */
  deleteWorkspace(workspaceId: string): Promise<boolean> {
    return this.workspaces.delete(workspaceId);
  }

  closeWorkspace(workspaceId: string): Promise<void> {
    return this.workspaces.close(workspaceId);
  }

  reorderWorkspaces(sourceWorkspaceId: string, targetWorkspaceId: string): Promise<void> {
    return this.workspaces.reorder(sourceWorkspaceId, targetWorkspaceId);
  }

  persistWorkspaceOrder(): Promise<void> {
    return this.workspaces.keepOrder();
  }

  /** Whether the workspace stays where it is: it is not dragged and nothing is dropped on it. */
  isFixed(workspaceId: string): boolean {
    return this.workspaces.workspaces().some((entry) => entry.id === workspaceId && entry.isFixed);
  }

  openCreateWorkspaceDialog(): void {
    this.dialogService.open<WorkspaceDialogData>(WorkspaceEditDialogComponent, {
      title: "Create workspace",
      width: "420px",
      showCloseButton: true,
      data: { name: "" },
    });
  }

  openEditWorkspaceDialog(workspaceId: string): void {
    const workspace = this.workspaces.workspaces().find((entry) => entry.id === workspaceId);
    if (!workspace) {
      return;
    }
    this.dialogService.open<WorkspaceDialogData>(WorkspaceEditDialogComponent, {
      title: `Edit ${workspace.name}`,
      width: "420px",
      showCloseButton: true,
      data: { id: workspace.id, name: workspace.name, color: workspace.color },
    });
  }
}
