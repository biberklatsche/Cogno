import { Injectable } from "@angular/core";
import { TerminalNavigator } from "@cogno/core/api/terminal-navigator-port";
import { AppBus } from "@cogno/core/workbench/bus/app-bus";
import { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import { IdCreator } from "@cogno/core/workbench/id-creator";
import { SideMenuService } from "@cogno/core/workbench/side-menu/+state/side-menu.service";
import { TabListService } from "@cogno/core/workbench/tab-list/+state/tab-list.service";
import { WorkspaceHostApplicationService } from "@cogno/core/workbench/workspace/workspace-host-application.service";

@Injectable({ providedIn: "root" })
export class TerminalNavigatorAdapterService extends TerminalNavigator {
  constructor(
    private readonly gridListService: GridListService,
    private readonly tabListService: TabListService,
    private readonly workspaceHostApplicationService: WorkspaceHostApplicationService,
    private readonly bus: AppBus,
    private readonly sideMenuService: SideMenuService,
  ) {
    super();
  }

  async navigateToTerminal(terminalId: string): Promise<void> {
    await this.showWorkspaceOf(terminalId);

    const tabId = this.gridListService.findTabIdByTerminalId(terminalId);
    if (tabId) {
      this.tabListService.selectTab(tabId);
    }

    this.gridListService.deferFocusTo(terminalId);
  }

  showTerminal(terminalId: string): Promise<void> {
    return this.keepingPanelKeyboard(() => this.navigateToTerminal(terminalId));
  }

  openTabAt(cwd: string, besideTerminalId: string): Promise<void> {
    return this.keepingPanelKeyboard(async () => {
      // A new tab lands in the shown workspace, so that is the terminal's.
      await this.showWorkspaceOf(besideTerminalId);
      this.bus.publish({
        type: "CreateTab",
        payload: {
          tabId: IdCreator.newTabId(),
          shellName: this.gridListService.findShellNameByTerminalId(besideTerminalId),
          // The folder is on the terminal's machine: the tab opens there too.
          host: this.gridListService.findHostByTerminalId(besideTerminalId),
          workingDir: cwd,
          isActive: true,
        },
      });
    });
  }

  /**
   * Shows a terminal for a side panel that goes on working with it: the panel
   * that has the keyboard keeps it until the terminal shown would have taken it.
   */
  private async keepingPanelKeyboard(show: () => Promise<void>): Promise<void> {
    const release = this.sideMenuService.keepKeyboardInPanel();
    try {
      await show();
    } finally {
      this.gridListService.afterDeferredFocus(release);
    }
  }

  private async showWorkspaceOf(terminalId: string): Promise<void> {
    const workspaceId = this.gridListService.findWorkspaceIdentifierByTerminalId(terminalId);
    if (
      !workspaceId ||
      workspaceId === this.workspaceHostApplicationService.getActiveWorkspace()?.id
    ) {
      return;
    }
    const workspace = this.workspaceHostApplicationService.getWorkspaceById(workspaceId);
    if (workspace) {
      // Like switching by hand: the workspace left behind is saved first.
      await this.workspaceHostApplicationService.restoreWorkspace(workspace);
    }
  }
}
