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
 * builds and shows its side-menu entry, deactivating disposes it. One runtime
 * per activation - nothing outlives the feature being off - and every live
 * runtime is disposed when the app shuts down.
 */
@Injectable({ providedIn: "root" })
export class SideMenuFeatureRegistrar implements FeatureContributionRegistrar {
  private readonly runtimeByFeatureId = new Map<string, SideMenuFeatureRuntime>();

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
      for (const featureId of [...this.runtimeByFeatureId.keys()]) {
        this.dispose(featureId);
      }
    });
  }

  register(feature: FeatureCodeContract): void {
    const runtime = this.createRuntime(sideMenuDefinitionOf(feature));
    // Known before it starts: an entry that fails to come up is disposed by
    // the rollback that follows (`unregister`).
    this.runtimeByFeatureId.set(feature.manifest.id, runtime);
    runtime.activate();
  }

  unregister(feature: FeatureCodeContract): void {
    this.dispose(feature.manifest.id);
  }

  private dispose(featureId: string): void {
    const runtime = this.runtimeByFeatureId.get(featureId);
    this.runtimeByFeatureId.delete(featureId);
    runtime?.dispose();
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
