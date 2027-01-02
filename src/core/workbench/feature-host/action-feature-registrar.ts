import { Injectable, Injector } from "@angular/core";
import { FeatureCodeContract } from "@cogno/core/api/contributions";
import { ActionHandlers } from "@cogno/core/workbench/actions/action-handlers";
import { FeatureContributionRegistrar } from "./feature-reconciler";

/**
 * A feature's own actions as the reconciler sees them: activating the feature
 * gives each its handler, deactivating takes them away. So an action of a
 * feature that is off is known and does nothing.
 */
@Injectable({ providedIn: "root" })
export class ActionFeatureRegistrar implements FeatureContributionRegistrar {
  private readonly stopHandlingByFeatureId = new Map<string, Array<() => void>>();

  constructor(
    private readonly injector: Injector,
    private readonly actions: ActionHandlers,
  ) {}

  register(feature: FeatureCodeContract): void {
    if (this.stopHandlingByFeatureId.has(feature.manifest.id)) {
      return;
    }
    // Known before they start, so a feature whose action fails to come up
    // leaves no handler behind.
    const stopHandling: Array<() => void> = [];
    this.stopHandlingByFeatureId.set(feature.manifest.id, stopHandling);
    for (const [actionName, createHandler] of Object.entries(feature.actions ?? {})) {
      stopHandling.push(this.actions.handleWhileActive(actionName, createHandler(this.injector)));
    }
  }

  unregister(feature: FeatureCodeContract): void {
    for (const stop of this.stopHandlingByFeatureId.get(feature.manifest.id) ?? []) {
      stop();
    }
    this.stopHandlingByFeatureId.delete(feature.manifest.id);
  }
}
