import { Injectable } from "@angular/core";
import { TerminalNavigator } from "@cogno/core/api/terminal-navigator-port";
import { AppBus } from "@cogno/core/workbench/bus/app-bus";
import { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import { TerminalOpener } from "@cogno/core/workbench/hosts/terminal-opener.service";
import { IdCreator } from "@cogno/core/workbench/id-creator";
import { SideMenuService } from "@cogno/core/workbench/side-menu/+state/side-menu.service";

@Injectable({ providedIn: "root" })
export class TerminalNavigatorAdapterService extends TerminalNavigator {
  constructor(
    private readonly gridListService: GridListService,
    private readonly opener: TerminalOpener,
    private readonly bus: AppBus,
    private readonly sideMenuService: SideMenuService,
  ) {
    super();
  }

  async navigateToTerminal(terminalId: string): Promise<void> {
    await this.opener.show(terminalId);
  }

  showTerminal(terminalId: string): Promise<void> {
    return this.keepingPanelKeyboard(() => this.navigateToTerminal(terminalId));
  }

  openTabAt(cwd: string, besideTerminalId: string): Promise<void> {
    return this.keepingPanelKeyboard(() => this.openTab(cwd, besideTerminalId));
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

  private async openTab(cwd: string, besideTerminalId: string): Promise<void> {
    // A new tab is always local, and a folder of another machine is not here.
    if (this.gridListService.findHostByTerminalId(besideTerminalId) !== undefined) {
      throw new Error("The folder is on another machine");
    }
    // A new tab lands in the shown workspace, so that is the terminal's.
    await this.opener.showWorkspaceOf(besideTerminalId);
    this.bus.publish({
      type: "CreateTab",
      payload: {
        tabId: IdCreator.newTabId(),
        pane: {
          shellName: this.gridListService.findShellNameByTerminalId(besideTerminalId),
          workingDir: cwd,
        },
        isActive: true,
      },
    });
  }
}
