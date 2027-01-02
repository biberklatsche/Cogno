import { Injectable } from "@angular/core";
import { ActionHandlers } from "@cogno/core/workbench/actions/action-handlers";
import { SLOTS } from "@cogno/core/workbench/actions/catalog";
import { ConfirmDialogComponent, ConfirmDialogData, DialogService } from "@cogno/shared/ui";
import { WorkspaceHostApplicationService } from "./workspace-host-application.service";

/**
 * The action that selects the workspace at `index` of the list: the default
 * workspace is the first entry, the numbered shortcuts index the rest by
 * position. None past the last numbered one.
 */
export function workspaceShortcutAction(index: number): string | undefined {
  if (index === 0) return "select_workspace_default";
  return (SLOTS as ReadonlyArray<number>).includes(index) ? `select_workspace_${index}` : undefined;
}

@Injectable({ providedIn: "root" })
export class WorkspaceShortcutActionService {
  constructor(
    actions: ActionHandlers,
    private readonly workspaces: WorkspaceHostApplicationService,
    private readonly dialogService: DialogService,
  ) {
    actions.handle("clear_restore_data", () => void this.clearRestoreData());
    actions.handle("select_workspace_default", () => this.restore(0));
    for (const slot of SLOTS) {
      actions.handle(`select_workspace_${slot}`, () => this.restore(slot));
    }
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

  private restore(entryIndex: number): void {
    const workspaceEntry = this.workspaces.workspaceEntries()[entryIndex];
    if (workspaceEntry) {
      void this.workspaces.restoreWorkspaceById(workspaceEntry.id);
    }
  }
}
