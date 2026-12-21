import { Injectable } from "@angular/core";
import { OpenedHere, OpenedHerePort } from "@cogno/core/api/opened-here-port";
import { RemoteShell } from "@cogno/core/api/remote-shells-port";
import { PairingService } from "@cogno/core/workbench/hosts/pairing.service";
import { ShellsOpenedHere } from "@cogno/core/workbench/hosts/shells-opened-here.service";
import { TerminalOpener } from "@cogno/core/workbench/hosts/terminal-opener.service";
import { SeenSessionContract } from "@cogno/platform";
import { Hosts } from "@cogno/platform/hosts";
import { TerminalId } from "@cogno/shared/domain";
import { combineLatest, map, Observable } from "rxjs";
import { endShell, toRemoteShell } from "./remote-shells.adapter.service";

@Injectable({ providedIn: "root" })
export class OpenedHereAdapterService extends OpenedHerePort {
  readonly openedHere$: Observable<readonly OpenedHere[]>;

  constructor(
    private readonly pairing: PairingService,
    private readonly opener: TerminalOpener,
    private readonly hosts: Hosts,
    shellsOpenedHere: ShellsOpenedHere,
  ) {
    super();
    // Again when a machine is renamed.
    this.openedHere$ = combineLatest([shellsOpenedHere.sessions$, pairing.machines$]).pipe(
      map(([sessions]) => this.byMachine(sessions)),
    );
  }

  show(terminalId: TerminalId): Promise<void> {
    return this.opener.showHere(terminalId);
  }

  end(terminalId: TerminalId): Promise<void> {
    return endShell(this.hosts, undefined, terminalId);
  }

  private byMachine(sessions: readonly SeenSessionContract[]): OpenedHere[] {
    const machines = new Map<string, RemoteShell[]>();
    for (const session of sessions) {
      const machine = session.openedBy?.machine;
      if (machine === undefined) continue;
      machines.set(machine, [
        ...(machines.get(machine) ?? []),
        toRemoteShell(session, undefined, this.pairing),
      ]);
    }
    return [...machines].map(([machine, shells]) => ({
      machine: this.pairing.labelOf(machine),
      shells,
    }));
  }
}
