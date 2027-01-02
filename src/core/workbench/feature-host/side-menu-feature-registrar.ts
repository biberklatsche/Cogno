import { DestroyRef, Injectable, Injector } from "@angular/core";
import { ApplicationConfigurationPort } from "@cogno/core/api/application-configuration-port";
import { FeatureCodeContract } from "@cogno/core/api/contributions";
import { ActionHandlers } from "@cogno/core/workbench/actions/action-handlers";
import { AppBus } from "@cogno/core/workbench/bus/app-bus";
import { KeybindService } from "@cogno/core/workbench/keybindings/keybind.service";
import { SideMenuService } from "@cogno/core/workbench/side-menu/+state/side-menu.service";
import {
  SideMenuFeatureDefinition,
  sideMenuDefinitionOf,
} from "@cogno/core/workbench/side-menu/+state/side-menu-feature-definitions";
import { FeatureContributionRegistrar } from "./feature-reconciler";
import { SideMenuFeatureRuntime } from "./side-menu-feature-runtime";

/**
 * The side-menu contribution as the reconciler sees it: activating a feature
 * builds and shows its side-menu entries, deactivating disposes them. One
 * runtime per activation - nothing outlives the feature being off - and every
 * live runtime is disposed when the app shuts down.
 */
@Injectable({ providedIn: "root" })
export class SideMenuFeatureRegistrar implements FeatureContributionRegistrar {
  private readonly runtimesByFeatureId = new Map<string, SideMenuFeatureRuntime[]>();

  constructor(
    private readonly injector: Injector,
    private readonly sideMenuService: SideMenuService,
    private readonly bus: AppBus,
    private readonly keybinds: KeybindService,
    private readonly applicationConfigurationPort: ApplicationConfigurationPort,
    private readonly actions: ActionHandlers,
    destroyRef: DestroyRef,
  ) {
    destroyRef.onDestroy(() => {
      for (const featureId of [...this.runtimesByFeatureId.keys()]) {
        this.disposeRuntimes(featureId);
      }
    });
  }

  register(feature: FeatureCodeContract): void {
    if (this.runtimesByFeatureId.has(feature.manifest.id)) {
      return;
    }
    // Known before they start, so a feature whose entry fails to come up
    // leaves none of its entries behind.
    const runtimes: SideMenuFeatureRuntime[] = [];
    this.runtimesByFeatureId.set(feature.manifest.id, runtimes);
    try {
      const definition = sideMenuDefinitionOf(feature);
      if (definition) {
        const runtime = this.createRuntime(definition);
        runtimes.push(runtime);
        runtime.activate();
      }
    } catch (error) {
      this.disposeRuntimes(feature.manifest.id);
      throw error;
    }
  }

  unregister(feature: FeatureCodeContract): void {
    this.disposeRuntimes(feature.manifest.id);
  }

  private disposeRuntimes(featureId: string): void {
    for (const runtime of this.runtimesByFeatureId.get(featureId) ?? []) {
      runtime.dispose();
    }
    this.runtimesByFeatureId.delete(featureId);
  }

  private createRuntime(definition: SideMenuFeatureDefinition): SideMenuFeatureRuntime {
    return new SideMenuFeatureRuntime(
      definition,
      this.injector,
      this.sideMenuService,
      this.bus,
      this.keybinds,
      this.applicationConfigurationPort,
      this.actions,
    );
  }
}
