import { DestroyRef, Injectable } from "@angular/core";
import {
  ApplicationConfigurationContract,
  ApplicationConfigurationPort,
} from "@cogno/core/api/application-configuration-port";
import { featureSettingsOf } from "@cogno/core/api/contributions";
import { ProgramStatusPort } from "@cogno/core/api/program-status-port";
import { concatMap, distinctUntilChanged, map, Subject, Subscription } from "rxjs";
import { codingAgentsManifest } from "./coding-agents.manifest";

/** Whether the config lets paired machines see the agents here (`feature.coding_agents.share`). */
function sharesOf(config: ApplicationConfigurationContract): boolean {
  return featureSettingsOf(codingAgentsManifest, config).share === "on";
}

/**
 * Lets paired machines follow what the agents that run here report - while the feature is on and its config says so. The host
 * enforces it.
 */
@Injectable({ providedIn: "root" })
export class AgentSharing {
  /** What is to be said, one after the other: the host keeps what came last. */
  private readonly said = new Subject<boolean>();
  private sharing?: Subscription;

  constructor(
    private readonly configuration: ApplicationConfigurationPort,
    private readonly programs: ProgramStatusPort,
    destroyRef: DestroyRef,
  ) {
    const saying = this.said.pipe(concatMap((on) => this.share(on))).subscribe();
    destroyRef.onDestroy(() => saying.unsubscribe());
  }

  start(): void {
    this.sharing ??= this.configuration.configuration$
      .pipe(map(sharesOf), distinctUntilChanged())
      .subscribe((on) => this.said.next(on));
  }

  /** The feature is off: nothing of the agents here is shared - after what is on its way. */
  stop(): void {
    if (!this.sharing) return;
    this.sharing.unsubscribe();
    this.sharing = undefined;
    this.said.next(false);
  }

  private async share(on: boolean): Promise<void> {
    try {
      await this.programs.share(on);
    } catch (error) {
      console.warn("[coding-agent] could not say whether the agents are shared:", error);
    }
  }
}
