import { Injector, Type } from "@angular/core";
import {
  FEATURE_SETTINGS_KEY,
  FeatureCodeContract,
  SideMenuFeatureHandleContract,
  SideMenuFeatureLifecycleContract,
} from "@cogno/core/api/contributions";
import { ActionName } from "@cogno/core/workbench/bus/action.models";
import { Icon } from "@cogno/shared/ui";

/**
 * One entry in the side menu as the workbench sees it: what it shows (title,
 * icon, order, the action that brings its panel up) from the feature's
 * manifest, and the panel component and lifecycle from its code.
 */
export interface SideMenuFeatureDefinition {
  readonly id: string;
  readonly title: string;
  readonly icon: Icon;
  readonly order: number;
  readonly actionName: ActionName;
  readonly configPath: string;
  readonly targetComponent: Type<unknown> | (() => Promise<Type<unknown>>);
  readonly createLifecycle?: (
    injector: Injector,
    sideMenuFeatureHandle: SideMenuFeatureHandleContract,
  ) => SideMenuFeatureLifecycleContract;
}

/** Where a feature's settings stand in the config: `feature.<key>`. */
export function configPathOf(feature: FeatureCodeContract): string {
  return `${FEATURE_SETTINGS_KEY}.${feature.manifest.settings.key}`;
}

/** The side-menu entry of a feature; none for a feature without a panel. */
export function sideMenuDefinitionOf(
  feature: FeatureCodeContract,
): SideMenuFeatureDefinition | undefined {
  const { manifest, panel } = feature;
  if (!manifest.panel || !panel) {
    return undefined;
  }
  return {
    id: manifest.id,
    title: manifest.panel.title,
    icon: manifest.panel.icon,
    order: manifest.panel.order,
    actionName: manifest.panel.open.name,
    configPath: configPathOf(feature),
    targetComponent: panel.component,
    createLifecycle: panel.createLifecycle,
  };
}
