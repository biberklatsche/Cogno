import { DestroyRef, Injectable } from "@angular/core";
import {
  ApplicationConfigurationContract,
  ApplicationConfigurationPort,
} from "@cogno/core/api/application-configuration-port";
import { NO_RELAY } from "@cogno/core/api/contributions";
import { PairingPort } from "@cogno/core/api/pairing-port";
import { RemoteShellsPort } from "@cogno/core/api/remote-shells-port";
import { concatMap, distinctUntilChanged, map, Subject, Subscription } from "rxjs";

type RemoteSettings = { readonly relay?: string; readonly new_shells?: string };

function remoteSettingsOf(config: ApplicationConfigurationContract): RemoteSettings | undefined {
  return (config["feature"] as { remote?: RemoteSettings } | undefined)?.remote;
}

/** The relay the config names (`feature.remote.relay`); none when it is `off`. */
export function relayOf(config: ApplicationConfigurationContract): string | null {
  const relay = remoteSettingsOf(config)?.relay;
  return relay === undefined || relay === NO_RELAY ? null : relay;
}

/** Whether the config lets paired machines open new shells here (`feature.remote.new_shells`). */
function newShellsOf(config: ApplicationConfigurationContract): boolean {
  return remoteSettingsOf(config)?.new_shells === "on";
}

/**
 * How paired machines reach this one while the Remote feature is on: through
 * the relay the config names, and with new shells if it lets them. Off,
 * nothing is reachable and nobody opens a shell here.
 */
@Injectable({ providedIn: "root" })
export class RemoteReach {
  /** Pairing on (with this relay) or off, one after the other: the app keeps what came last. */
  private readonly said = new Subject<string | null | false>();
  private following?: Subscription;

  constructor(
    private readonly configuration: ApplicationConfigurationPort,
    private readonly pairing: PairingPort,
    private readonly shells: RemoteShellsPort,
    destroyRef: DestroyRef,
  ) {
    const saying = this.said.pipe(concatMap((relay) => this.say(relay))).subscribe();
    destroyRef.onDestroy(() => saying.unsubscribe());
  }

  start(): void {
    if (this.following) return;
    const config$ = this.configuration.configuration$;
    this.following = config$
      .pipe(map(relayOf), distinctUntilChanged())
      .subscribe((relay) => this.said.next(relay));
    this.following.add(
      config$
        .pipe(map(newShellsOf), distinctUntilChanged())
        .subscribe((on) => this.shells.offerNewShells(on)),
    );
  }

  /** The feature is off: nothing is reachable any more - after what is on its way. */
  stop(): void {
    if (!this.following) return;
    this.following.unsubscribe();
    this.following = undefined;
    this.shells.offerNewShells(false);
    this.said.next(false);
  }

  private async say(relay: string | null | false): Promise<void> {
    try {
      await (relay === false ? this.pairing.disable() : this.pairing.enable(relay));
    } catch (error) {
      console.warn("[remote] could not switch pairing:", error);
    }
  }
}
