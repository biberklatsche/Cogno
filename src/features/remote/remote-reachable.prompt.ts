import { Injectable } from "@angular/core";
import {
  ApplicationConfigurationContract,
  ApplicationConfigurationPort,
} from "@cogno/core/api/application-configuration-port";
import { DialogService } from "@cogno/shared/ui";
import { RemotePanelService } from "./remote-panel.service";
import {
  RemoteReachableDialogComponent,
  RemoteReachableDialogData,
} from "./remote-reachable-dialog.component";

/** How wide the question is, and how wide at most in a narrow window. */
const DIALOG_WIDTH = "34rem";
const DIALOG_MAX_WIDTH = "calc(100vw - 2rem)";

/** The relay the config names (`remote.relay`), as the user reads it; none when it is `off`. */
function relayOf(config: ApplicationConfigurationContract | undefined): string | undefined {
  const relay = (config?.["remote"] as { relay?: string } | undefined)?.relay;
  if (relay === undefined || relay === "off") return undefined;
  return URL.canParse(relay) ? new URL(relay).host : relay;
}

/**
 * Asks before pairing makes this machine reachable. With a machine paired it
 * is reachable already, and nothing is asked. What the user agreed to is not
 * kept: a pairing is what keeps the machine reachable, so whoever agreed and
 * paired with nobody is asked again.
 */
@Injectable({ providedIn: "root" })
export class RemoteReachablePrompt {
  /** The question that is open: asked once, however often pairing is asked for meanwhile. */
  private asking?: Promise<boolean>;

  constructor(
    private readonly panel: RemotePanelService,
    private readonly configuration: ApplicationConfigurationPort,
    private readonly dialogs: DialogService,
  ) {}

  /** Whether pairing may be opened: a machine is paired, or the user agrees now. */
  agreed(): Promise<boolean> {
    if (this.panel.hosts().length > 0) return Promise.resolve(true);
    this.asking ??= this.ask().finally(() => {
      this.asking = undefined;
    });
    return this.asking;
  }

  private async ask(): Promise<boolean> {
    const dialog = this.dialogs.open<RemoteReachableDialogData, boolean>(
      RemoteReachableDialogComponent,
      {
        title: "Make this machine reachable?",
        data: { relay: relayOf(this.configuration.getConfiguration()) },
        width: DIALOG_WIDTH,
        maxWidth: DIALOG_MAX_WIDTH,
      },
    );
    return (await dialog.result) === true;
  }
}
