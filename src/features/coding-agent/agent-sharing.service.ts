import { Injectable } from "@angular/core";
import {
  ApplicationConfigurationContract,
  ApplicationConfigurationPort,
} from "@cogno/core/api/application-configuration-port";
import { HookSharingPort } from "@cogno/core/api/hook-sharing-port";
import { concatMap, distinctUntilChanged, map, Subscription } from "rxjs";

/** Whether the config lets paired machines see the agents here (`feature.coding_agents.share`). */
function sharesOf(config: ApplicationConfigurationContract): boolean {
  const feature = config["feature"] as { coding_agents?: { share?: string } } | undefined;
  return feature?.coding_agents?.share === "on";
}

/**
 * Lets paired machines follow the agents that run here, with their prompts
 * and answers - while the feature is on and its config says so. The host
 * enforces it.
 */
@Injectable({ providedIn: "root" })
export class AgentSharing {
  private sharing?: Subscription;

  constructor(
    private readonly configuration: ApplicationConfigurationPort,
    private readonly hooks: HookSharingPort,
  ) {}

  start(): void {
    this.sharing ??= this.configuration.configuration$
      .pipe(
        map(sharesOf),
        distinctUntilChanged(),
        // One after the other: the host keeps what came last.
        concatMap((on) => this.share(on)),
      )
      .subscribe();
  }

  /** The feature is off: nothing of the agents here is shared. */
  stop(): void {
    if (!this.sharing) return;
    this.sharing.unsubscribe();
    this.sharing = undefined;
    void this.share(false);
  }

  private async share(on: boolean): Promise<void> {
    try {
      await this.hooks.share(on);
    } catch (error) {
      console.warn("[coding-agent] could not say whether the agents are shared:", error);
    }
  }
}
