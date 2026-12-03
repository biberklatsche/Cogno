import { Injectable } from "@angular/core";
import {
  HostShells,
  OpenedHere,
  RemoteHost,
  RemoteShell,
  RemoteShellsPort,
} from "@cogno/core/api/remote-shells-port";
import { PairingService } from "@cogno/core/workbench/hosts/pairing.service";
import {
  isWorthRetrying,
  RemoteHostsService,
} from "@cogno/core/workbench/hosts/remote-hosts.service";
import { RemoteShellStarter } from "@cogno/core/workbench/hosts/remote-shell-starter.service";
import { RemoteTerminals } from "@cogno/core/workbench/hosts/remote-terminals.service";
import { shownByOtherCogno } from "@cogno/core/workbench/hosts/running-shell";
import { KnownSessions } from "@cogno/core/workbench/hosts/sessions-reading";
import { ShellsOpenedHere } from "@cogno/core/workbench/hosts/shells-opened-here.service";
import { TerminalOpener } from "@cogno/core/workbench/hosts/terminal-opener.service";
import { isHostError, PairedMachineContract, Pairing, SeenSessionContract } from "@cogno/platform";
import { HostConnectionContract, Hosts } from "@cogno/platform/hosts";
import { TerminalId } from "@cogno/shared/domain";
import { combineLatest, map, Observable } from "rxjs";

/** Where `session` is shown, from this window's side. */
function shownWhere(session: SeenSessionContract): RemoteShell["shown"] {
  switch (session.attached.to) {
    case "nowhere":
      return "nowhere";
    case "thisClient":
      return session.shownInThisWindow ? "thisWindow" : "otherWindow";
    case "otherClient":
      return session.attached.owner ? "itsCogno" : "otherCogno";
    default:
      return "otherCogno";
  }
}

function toRemoteShell(session: SeenSessionContract): RemoteShell {
  const { placement, attached } = session;
  return {
    terminalId: session.terminalId,
    workspace: placement.workspace ?? undefined,
    tab: placement.tab ?? undefined,
    title: placement.title ?? undefined,
    directory: placement.directory ?? undefined,
    openedFrom: session.openedBy ? (session.openedBy.byYou ? "here" : "elsewhere") : undefined,
    shown: shownWhere(session),
    shownBy: shownByOtherCogno(attached),
  };
}

/** The first difference decides; what has no place comes last, or first. */
function compare(a: number | undefined, b: number | undefined, none: "first" | "last"): number {
  const without = none === "first" ? -1 : Number.MAX_SAFE_INTEGER;
  return (a ?? without) - (b ?? without);
}

/** Through the splits of a tab: what lies in the first half comes first. */
function compareInTab(a: SeenSessionContract, b: SeenSessionContract): number {
  const [left, right] = [a.placement.splits, b.placement.splits];
  const apart = left.findIndex((split, index) => split.second !== right[index]?.second);
  return apart < 0 ? 0 : left[apart].second ? 1 : -1;
}

/** As the Cogno they belong to orders them. */
function inOrder(sessions: readonly SeenSessionContract[]): SeenSessionContract[] {
  return [...sessions].sort(
    (a, b) =>
      compare(a.placement.workspace?.position, b.placement.workspace?.position, "last") ||
      compare(a.placement.tab?.position, b.placement.tab?.position, "first") ||
      compareInTab(a, b) ||
      a.terminalId.localeCompare(b.terminalId),
  );
}

function toHostShells(known: KnownSessions): HostShells {
  return known.status === "loaded"
    ? { status: "loaded", shells: inOrder(known.sessions).map(toRemoteShell) }
    : known;
}

/** The paired machine `machine`, and how far the connection to it is. */
function toRemoteHost(
  machine: PairedMachineContract,
  connection: HostConnectionContract | undefined,
): RemoteHost {
  return {
    id: machine.endpointId,
    name: machine.name,
    connection: connection?.status ?? "disconnected",
    agentsShared:
      connection?.status === "connected" ? (connection.agentsShared ?? undefined) : undefined,
    failure:
      connection?.status === "failed"
        ? {
            message: connection.failure.message,
            worthRetrying: isWorthRetrying(connection.failure),
          }
        : undefined,
  };
}

@Injectable({ providedIn: "root" })
export class RemoteShellsAdapterService extends RemoteShellsPort {
  readonly hosts$: Observable<readonly RemoteHost[]>;
  readonly shells$: Observable<ReadonlyMap<string, HostShells>>;
  readonly openedHere$: Observable<readonly OpenedHere[]>;

  constructor(
    private readonly remoteHosts: RemoteHostsService,
    private readonly pairingService: PairingService,
    private readonly pairing: Pairing,
    private readonly hosts: Hosts,
    private readonly opener: TerminalOpener,
    private readonly starter: RemoteShellStarter,
    remoteTerminals: RemoteTerminals,
    shellsOpenedHere: ShellsOpenedHere,
  ) {
    super();
    this.hosts$ = combineLatest([
      this.pairingService.machines$,
      this.remoteHosts.connections$,
    ]).pipe(
      map(([machines, connections]): RemoteHost[] =>
        machines.map((machine) => toRemoteHost(machine, connections.get(machine.endpointId))),
      ),
    );
    this.shells$ = remoteTerminals.sessions$.pipe(
      map((hosts) => new Map([...hosts].map(([id, known]) => [id, toHostShells(known)]))),
    );
    this.openedHere$ = combineLatest([
      shellsOpenedHere.sessions$,
      this.pairingService.machines$,
    ]).pipe(map(([sessions]) => this.byMachine(sessions)));
  }

  renameHost(host: string, name: string): Promise<void> {
    return this.pairing.rename(host, name);
  }

  /**
   * Removes the pairing here; the other machine hears of it when it can be
   * reached. When not, it learns of it when it connects next time.
   */
  async removeHost(host: string): Promise<boolean> {
    // The panes of its shells close here; those of that
    // machine run on there, those opened from here end.
    await this.remoteHosts.disconnect(host);
    return this.pairing.remove(host);
  }

  async connect(host: string): Promise<void> {
    await this.remoteHosts.connect(host);
  }

  disconnect(host: string): Promise<void> {
    return this.remoteHosts.disconnect(host);
  }

  show(host: string, terminalIds: readonly TerminalId[]): Promise<void> {
    return this.opener.showOf(host, terminalIds);
  }

  profiles(host: string): Promise<readonly string[]> {
    return this.hosts.profiles(host);
  }

  open(host: string, profile?: string): Promise<void> {
    return this.starter.open(host, profile);
  }

  showOpenedHere(terminalId: TerminalId): Promise<void> {
    return this.opener.showHere(terminalId);
  }

  endOpenedHere(terminalId: TerminalId): Promise<void> {
    return this.endOn(undefined, terminalId);
  }

  end(host: string, terminalId: TerminalId): Promise<void> {
    return this.endOn(host, terminalId);
  }

  private byMachine(sessions: readonly SeenSessionContract[]): OpenedHere[] {
    const machines = new Map<string, RemoteShell[]>();
    for (const session of sessions) {
      const machine = session.openedBy?.machine;
      if (machine === undefined) continue;
      machines.set(machine, [...(machines.get(machine) ?? []), toRemoteShell(session)]);
    }
    return [...machines].map(([machine, shells]) => ({
      machine: this.pairingService.labelOf(machine),
      shells,
    }));
  }

  private async endOn(host: string | undefined, terminalId: TerminalId): Promise<void> {
    try {
      await this.hosts.killSession(host, terminalId);
    } catch (error) {
      // Ended already: what was asked for is done.
      if (!isHostError(error, "sessionNotFound")) throw error;
    }
  }
}
