import { Injectable } from "@angular/core";
import { AppBus } from "@cogno/core/workbench/bus/app-bus";
import { SplitDirection } from "@cogno/core/workbench/grid-list/+model/model";
import { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import { TerminalSessionRegistry } from "@cogno/core/workbench/terminal/+state/terminal-session.registry";
import { isHostError, toHostError } from "@cogno/platform";
import { Hosts } from "@cogno/platform/hosts";
import { TerminalId } from "@cogno/shared/domain";
import { PairingService } from "./pairing.service";
import { RemoteHostsService } from "./remote-hosts.service";
import { TerminalOpener } from "./terminal-opener.service";

/**
 * Opens new shells on paired machines: the machine starts one by a profile of
 * its own, and only then a pane shows it here.
 */
@Injectable({ providedIn: "root" })
export class RemoteShellStarter {
  constructor(
    private readonly hosts: Hosts,
    private readonly remoteHosts: RemoteHostsService,
    private readonly pairing: PairingService,
    private readonly opener: TerminalOpener,
    private readonly gridList: GridListService,
    private readonly sessions: TerminalSessionRegistry,
    private readonly bus: AppBus,
  ) {}

  /** Opens a shell on `host` in a new tab; connects to it first. Rejects with words for the user. */
  async open(host: string, profile?: string): Promise<void> {
    await this.remoteHosts.connect(host);
    const terminalId = await this.start(host, { profile });
    await this.opener.showOf(host, [terminalId]);
  }

  /**
   * Splits the pane of `terminalId`, a shell of another machine, with a new
   * shell there, in the same folder. When that does not work, the user is
   * told, and nothing is split: a shell of this machine would be another one
   * than asked for.
   */
  async split(terminalId: TerminalId, direction: SplitDirection, side: "l" | "r"): Promise<void> {
    const host = this.gridList.findHostByTerminalId(terminalId);
    if (host === undefined) return;
    try {
      const workingDir = this.sessions.get(terminalId)?.host.state.cwd || undefined;
      const started = await this.start(host, { workingDir });
      if (this.gridList.isPaneInActiveTab(terminalId)) {
        this.gridList.split(terminalId, direction, side, { terminalId: started, host });
      } else {
        // The pane is gone or out of sight by now.
        await this.opener.showOf(host, [started]);
      }
    } catch (error) {
      this.bus.publish({
        type: "Notification",
        payload: {
          header: `No new shell on ${this.pairing.labelOf(host)}`,
          body: toHostError(error).message,
          type: "warning",
          timestamp: new Date(),
        },
      });
    }
  }

  private async start(
    host: string,
    start: { profile?: string; workingDir?: string },
  ): Promise<TerminalId> {
    try {
      return await this.hosts.startShell(host, start);
    } catch (error) {
      if (!isHostError(error, "newShellsOff")) throw error;
      const name = this.pairing.labelOf(host);
      throw new Error(`New shells are off on ${name} (remote.new_shells)`);
    }
  }
}
