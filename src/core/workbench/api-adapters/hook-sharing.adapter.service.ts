import { Injectable } from "@angular/core";
import { HookSharingPort, NotSharing } from "@cogno/core/api/hook-sharing-port";
import { PairingService } from "@cogno/core/workbench/hosts/pairing.service";
import { RemoteHostsService } from "@cogno/core/workbench/hosts/remote-hosts.service";
import { Hosts } from "@cogno/platform/hosts";
import { combineLatest, distinctUntilChanged, map, Observable } from "rxjs";

@Injectable({ providedIn: "root" })
export class HookSharingAdapterService extends HookSharingPort {
  readonly notSharing$: Observable<readonly NotSharing[]>;

  constructor(
    private readonly hosts: Hosts,
    remoteHosts: RemoteHostsService,
    pairing: PairingService,
  ) {
    super();
    this.notSharing$ = combineLatest([pairing.machines$, remoteHosts.connections$]).pipe(
      map(([machines, connections]) =>
        machines
          .filter(({ endpointId }) => {
            const connection = connections.get(endpointId);
            return connection?.status === "connected" && connection.hooksShared === false;
          })
          .map(({ endpointId, name }) => ({ host: endpointId, name })),
      ),
      distinctUntilChanged((a, b) => JSON.stringify(a) === JSON.stringify(b)),
    );
  }

  share(on: boolean): Promise<void> {
    return this.hosts.shareHooks(on);
  }
}
