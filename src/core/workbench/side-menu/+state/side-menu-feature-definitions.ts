import { FeatureCodeContract, FeaturePanelCodeContract } from "@cogno/core/api/contributions";
import { ActionName } from "@cogno/core/workbench/bus/action.models";
import { Icon } from "@cogno/shared/ui";

/**
 * One entry in the side menu as the workbench sees it: what it shows (title,
 * icon, order, the action that brings its panel up) from the feature's
 * manifest, and the panel component and lifecycle from its code.
 */
export interface SideMenuFeatureDefinition extends FeaturePanelCodeContract {
  readonly id: string;
  readonly title: string;
  readonly icon: Icon;
  readonly order: number;
  readonly actionName: ActionName;
  /** The feature's key under `feature`, where its `mode` and `order` stand. */
  readonly settingsKey: string;
}

/** The side-menu entry of a feature. */
export function sideMenuDefinitionOf(feature: FeatureCodeContract): SideMenuFeatureDefinition {
  const { manifest, panel } = feature;
  return {
    ...panel,
    id: manifest.id,
    title: manifest.panel.title,
    icon: manifest.panel.icon,
    order: manifest.panel.order,
    actionName: manifest.panel.open.name,
    settingsKey: manifest.settings.key,
  };
}
