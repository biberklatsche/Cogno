import { Injectable } from "@angular/core";
import { HookSharingPort } from "@cogno/core/api/hook-sharing-port";
import { RemoteHostsService } from "@cogno/core/workbench/hosts/remote-hosts.service";
import { Hosts } from "@cogno/platform/hosts";
import { distinctUntilChanged, map, Observable } from "rxjs";

@Injectable({ providedIn: "root" })
export class HookSharingAdapterService extends HookSharingPort {
  readonly notSharing$: Observable<readonly string[]>;

  constructor(
    private readonly hosts: Hosts,
    remoteHosts: RemoteHostsService,
  ) {
    super();
    this.notSharing$ = remoteHosts.connections$.pipe(
      map((connections) =>
        [...connections]
          .filter(
            ([, connection]) =>
              connection.status === "connected" && connection.hooksShared === false,
          )
          .map(([host]) => host),
      ),
      distinctUntilChanged((a, b) => a.join() === b.join()),
    );
  }

  share(on: boolean): Promise<void> {
    return this.hosts.shareHooks(on);
  }
}
