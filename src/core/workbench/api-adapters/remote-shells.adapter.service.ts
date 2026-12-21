import { Injectable } from "@angular/core";
import {
  HostShells,
  RemoteHost,
  RemoteShell,
  RemoteShellsPort,
} from "@cogno/core/api/remote-shells-port";
import { PairingService } from "@cogno/core/workbench/hosts/pairing.service";
import { ProfileOffer } from "@cogno/core/workbench/hosts/profile-offer.service";
import { RemoteHostsService } from "@cogno/core/workbench/hosts/remote-hosts.service";
import { RemoteShellStarter } from "@cogno/core/workbench/hosts/remote-shell-starter.service";
import { RemoteTerminals } from "@cogno/core/workbench/hosts/remote-terminals.service";
import { shownByOtherCogno } from "@cogno/core/workbench/hosts/running-shell";
import { KnownSessions } from "@cogno/core/workbench/hosts/sessions-reading";
import { TerminalOpener } from "@cogno/core/workbench/hosts/terminal-opener.service";
import { isHostError, PairedMachineContract, Pairing, SeenSessionContract } from "@cogno/platform";
import { HostConnectionContract, Hosts } from "@cogno/platform/hosts";
import { TerminalId } from "@cogno/shared/domain";
import { knownColorName } from "@cogno/shared/support";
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

/** A shell on `host` (this machine when none is named) as a Cogno that looks at that machine shows it. */
export function toRemoteShell(
  session: SeenSessionContract,
  host: string | undefined,
  pairing: PairingService,
): RemoteShell {
  const { placement, attached } = session;
  const shownBy = shownByOtherCogno(attached);
  return {
    terminalId: session.terminalId,
    workspace: placement.workspace
      ? {
          id: placement.workspace.id,
          name: placement.workspace.name,
          color: knownColorName(placement.workspace.color),
        }
      : undefined,
    tab: placement.tab ?? undefined,
    title: placement.title ?? undefined,
    directory: placement.directory ?? undefined,
    openedFrom: session.openedBy ? (session.openedBy.byYou ? "here" : "elsewhere") : undefined,
    shown: shownWhere(session),
    shownBy: shownBy && pairing.nameOfCogno(shownBy, host),
  };
}

/** The first difference decides; what has no place comes last, or first. */
function compare(a: number | undefined, b: number | undefined, none: "first" | "last"): number {
  const without = none === "first" ? -1 : Number.MAX_SAFE_INTEGER;
  return (a ?? without) - (b ?? without);
}

/**
 * Through the splits of a tab: what lies in the first half comes first. A
 * shell with fewer splits counts as in the first half of those it lacks.
 */
function compareInTab(a: SeenSessionContract, b: SeenSessionContract): number {
  const [left, right] = [a.placement.splits, b.placement.splits];
  for (let index = 0; index < Math.max(left.length, right.length); index++) {
    const [inSecond, otherInSecond] = [left[index]?.second ?? false, right[index]?.second ?? false];
    if (inSecond !== otherInSecond) return inSecond ? 1 : -1;
  }
  return 0;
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

function toHostShells(known: KnownSessions, host: string, pairing: PairingService): HostShells {
  return known.status === "loaded"
    ? {
        status: "loaded",
        shells: inOrder(known.sessions).map((session) => toRemoteShell(session, host, pairing)),
      }
    : known;
}

/** The paired machine `machine`, and how far the connection to it is. */
function toRemoteHost(
  machine: PairedMachineContract,
  connection: HostConnectionContract | undefined,
): RemoteHost {
  const host = { id: machine.endpointId, name: machine.name };
  if (connection?.status === "connected") {
    return {
      ...host,
      connection: "connected",
      way: connection.way ?? undefined,
      profiles: connection.profiles,
    };
  }
  return { ...host, connection: connection ? "connecting" : "disconnected", profiles: [] };
}

@Injectable({ providedIn: "root" })
export class RemoteShellsAdapterService extends RemoteShellsPort {
  readonly hosts$: Observable<readonly RemoteHost[]>;
  readonly shells$: Observable<ReadonlyMap<string, HostShells>>;

  constructor(
    private readonly remoteHosts: RemoteHostsService,
    private readonly pairingService: PairingService,
    private readonly pairing: Pairing,
    private readonly hosts: Hosts,
    private readonly opener: TerminalOpener,
    private readonly starter: RemoteShellStarter,
    private readonly profileOffer: ProfileOffer,
    remoteTerminals: RemoteTerminals,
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
    // Again when a machine is renamed.
    this.shells$ = combineLatest([remoteTerminals.sessions$, this.pairingService.machines$]).pipe(
      map(
        ([hosts]) =>
          new Map([...hosts].map(([id, known]) => [id, toHostShells(known, id, pairingService)])),
      ),
    );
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
    await this.hosts.disconnect(host);
    return this.pairing.remove(host);
  }

  async connect(host: string): Promise<void> {
    await this.hosts.connect(host);
  }

  disconnect(host: string): Promise<void> {
    return this.hosts.disconnect(host);
  }

  show(host: string, terminalIds: readonly TerminalId[]): Promise<void> {
    return this.opener.showOf(host, terminalIds);
  }

  offerNewShells(on: boolean): void {
    this.profileOffer.setNewShells(on);
  }

  open(host: string, profile?: string): Promise<void> {
    return this.starter.open(host, profile);
  }

  end(host: string, terminalId: TerminalId): Promise<void> {
    return endShell(this.hosts, host, terminalId);
  }
}

/** Ends the shell on `host`, this machine when none is named. One that ended already is no failure. */
export async function endShell(
  hosts: Hosts,
  host: string | undefined,
  terminalId: TerminalId,
): Promise<void> {
  try {
    await hosts.killSession(host, terminalId);
  } catch (error) {
    // Ended already: what was asked for is done.
    if (!isHostError(error, "sessionNotFound")) throw error;
  }
}
