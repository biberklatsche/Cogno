import { DestroyRef, Injectable } from "@angular/core";
import {
  ApplicationConfigurationContract,
  ApplicationConfigurationPort,
} from "@cogno/core/api/application-configuration-port";
import { KeepAwake } from "@cogno/platform";
import { concatMap, distinctUntilChanged, map, Subject, Subscription } from "rxjs";

/** Whether the config keeps this machine awake (`feature.remote.keep_awake`). */
function keepsAwake(config: ApplicationConfigurationContract): boolean {
  const feature = config["feature"] as { remote?: { keep_awake?: string } } | undefined;
  return feature?.remote?.keep_awake === "on";
}

/**
 * Keeps this machine from sleeping when idle, so paired machines can reach
 * it - while the Remote feature is on and its config says so.
 */
@Injectable({ providedIn: "root" })
export class RemoteKeepAwake {
  /** What is to be said, one after the other: the app keeps what came last. */
  private readonly said = new Subject<boolean>();
  private following?: Subscription;

  constructor(
    private readonly configuration: ApplicationConfigurationPort,
    private readonly keepAwake: KeepAwake,
    destroyRef: DestroyRef,
  ) {
    const saying = this.said.pipe(concatMap((on) => this.set(on))).subscribe();
    destroyRef.onDestroy(() => saying.unsubscribe());
  }

  start(): void {
    this.following ??= this.configuration.configuration$
      .pipe(map(keepsAwake), distinctUntilChanged())
      .subscribe((on) => this.said.next(on));
  }

  /** The feature is off: the machine may sleep again - after what is on its way. */
  stop(): void {
    if (!this.following) return;
    this.following.unsubscribe();
    this.following = undefined;
    this.said.next(false);
  }

  private async set(on: boolean): Promise<void> {
    try {
      await this.keepAwake.set(on);
    } catch (error) {
      console.warn("[remote] could not change whether this machine stays awake:", error);
    }
  }
}
