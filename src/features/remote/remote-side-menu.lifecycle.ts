import { Injectable } from "@angular/core";
import { SideMenuFeatureLifecycleContract } from "@cogno/core/api/contributions";
import { RemoteKeepAwake } from "./remote-keep-awake.service";
import { RemotePairingRequestPrompt } from "./remote-pairing-request.prompt";
import { RemotePanelService } from "./remote-panel.service";
import { RemoteReach } from "./remote-reach.service";

@Injectable({ providedIn: "root" })
export class RemoteSideMenuLifecycle {
  constructor(
    private readonly panel: RemotePanelService,
    private readonly reach: RemoteReach,
    private readonly requests: RemotePairingRequestPrompt,
    private readonly keepAwake: RemoteKeepAwake,
  ) {}

  create(): SideMenuFeatureLifecycleContract {
    return {
      // Remote on: this machine is reachable for the machines it is paired
      // with - with none, for nobody until the user opens pairing - as its
      // config says. Remote off: it is reachable for no one, and nobody asks
      // to pair with it.
      // While on, the machine stays awake if the user wants it to, already
      // before the first connection; off, it may sleep again.
      onModeChange: (mode) => {
        if (mode === "on") {
          this.requests.listen();
          this.reach.start();
          this.keepAwake.start();
        } else {
          this.requests.stop();
          this.reach.stop();
          this.keepAwake.stop();
        }
      },
      onOpen: () => this.panel.open(),
      onClose: () => this.panel.close(),
    };
  }
}
