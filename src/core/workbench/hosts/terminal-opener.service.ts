import { Injectable } from "@angular/core";
import { AppBus } from "@cogno/core/workbench/bus/app-bus";
import { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import { PaneSessionManager } from "@cogno/core/workbench/grid-list/+state/pane-session-manager";
import { IdCreator } from "@cogno/core/workbench/id-creator";
import { TabListService } from "@cogno/core/workbench/tab-list/+state/tab-list.service";
import { WorkspaceHostApplicationService } from "@cogno/core/workbench/workspace/workspace-host-application.service";
import { Hosts } from "@cogno/platform/hosts";
import { TerminalId } from "@cogno/shared/domain";
import { PlacedShell, panesOf } from "./remote-tab-layout";
import { RemoteTerminals } from "./remote-terminals.service";

/**
 * Shows a terminal in this window, wherever it runs: goes to its pane, takes
 * it back from another Cogno, or opens a tab for a shell of a connected
 * machine. Who knows a terminal's id needs to know no more.
 */
@Injectable({ providedIn: "root" })
export class TerminalOpener {
  constructor(
    private readonly gridList: GridListService,
    private readonly tabList: TabListService,
    private readonly workspaces: WorkspaceHostApplicationService,
    private readonly paneSessions: PaneSessionManager,
    private readonly remoteTerminals: RemoteTerminals,
    private readonly bus: AppBus,
    private readonly hosts: Hosts,
  ) {}

  /** Shows `terminalId`, whose machine may be any that is connected. */
  async show(terminalId: TerminalId): Promise<void> {
    const host = this.isOpen(terminalId) ? undefined : this.remoteTerminals.hostOf(terminalId);
    if (host === undefined) await this.goTo(terminalId);
    else await this.showOf(host, [terminalId]);
  }

  /**
   * Shows shells of the machine `host`: those no pane here has, in a new tab,
   * taken from whoever shows them. With none left, goes to the first.
   */
  async showOf(host: string, terminalIds: readonly TerminalId[]): Promise<void> {
    const missing = terminalIds.filter((terminalId) => !this.isOpen(terminalId));
    if (missing.length === 0) {
      if (terminalIds.length > 0) await this.goTo(terminalIds[0]);
      return;
    }
    const placed = missing.map(
      (terminalId): PlacedShell => ({
        terminalId,
        splits: this.remoteTerminals.sessionOf(host, terminalId)?.placement.splits ?? [],
      }),
    );
    // The new panes ask the host for their shells themselves.
    this.bus.publish({
      type: "CreateTab",
      payload: {
        tabId: IdCreator.newTabId(),
        pane: panesOf(host, placed),
        isActive: true,
        takeOver: true,
      },
    });
  }

  /**
   * Shows a shell that runs on this machine and that no pane may have.
   * Rejects with `sessionNotFound` when it ended meanwhile: a new pane would
   * start a shell of its own under that id.
   */
  async showHere(terminalId: TerminalId): Promise<void> {
    if (this.isOpen(terminalId)) {
      await this.goTo(terminalId);
      return;
    }
    await this.hosts.session(undefined, terminalId);
    this.bus.publish({
      type: "CreateTab",
      payload: {
        tabId: IdCreator.newTabId(),
        pane: { terminalId },
        isActive: true,
        takeOver: true,
      },
    });
  }

  /** Shows the workspace the terminal's pane is in. */
  async showWorkspaceOf(terminalId: TerminalId): Promise<void> {
    const workspaceId = this.gridList.findWorkspaceIdentifierByTerminalId(terminalId);
    if (!workspaceId || workspaceId === this.workspaces.getActiveWorkspace()?.id) return;
    const workspace = this.workspaces.getWorkspaceById(workspaceId);
    // Like switching by hand: the workspace left behind is saved first.
    if (workspace) await this.workspaces.restoreWorkspace(workspace);
  }

  private async goTo(terminalId: TerminalId): Promise<void> {
    await this.showWorkspaceOf(terminalId);
    const tabId = this.gridList.findTabIdByTerminalId(terminalId);
    if (tabId) this.tabList.selectTab(tabId);
    this.gridList.deferFocusTo(terminalId);
    // Another Cogno may show it by now: the user wants it here.
    await this.paneSessions.takeBack(terminalId, true);
  }

  private isOpen(terminalId: TerminalId): boolean {
    return this.gridList.findTabIdByTerminalId(terminalId) !== undefined;
  }
}
