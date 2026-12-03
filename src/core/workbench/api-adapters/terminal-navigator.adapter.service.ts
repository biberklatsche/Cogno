import { Injectable } from "@angular/core";
import { TerminalNavigator } from "@cogno/core/api/terminal-navigator-port";
import { AppBus } from "@cogno/core/workbench/bus/app-bus";
import { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import { TerminalOpener } from "@cogno/core/workbench/hosts/terminal-opener.service";
import { IdCreator } from "@cogno/core/workbench/id-creator";

@Injectable({ providedIn: "root" })
export class TerminalNavigatorAdapterService extends TerminalNavigator {
  constructor(
    private readonly gridListService: GridListService,
    private readonly opener: TerminalOpener,
    private readonly bus: AppBus,
  ) {
    super();
  }

  async navigateToTerminal(terminalId: string): Promise<void> {
    await this.opener.show(terminalId);
  }

  async openTabAt(cwd: string, besideTerminalId: string): Promise<void> {
    // A new tab lands in the shown workspace, so that is the terminal's.
    await this.opener.showWorkspaceOf(besideTerminalId);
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
  }
}
