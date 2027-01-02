import type { ActionCatalogEntryContract, FeatureModeContract } from "@cogno/shared/domain";
// The file itself, not the barrel: a manifest must pull in no Angular.
import type { Icon } from "@cogno/shared/ui/icon";
import type { z } from "zod";
import type { NotificationSourceContract } from "./notification-source";

/** The config key all features' settings stand under: `feature.<key>.<setting>`. */
export const FEATURE_SETTINGS_KEY = "feature";

/** One setting of a feature: what it accepts, and its default as the config file spells it. */
interface FeatureSettingContract {
  /** Describe it with `.describe()`: the text is the settings reference. */
  readonly schema: z.ZodType;
  readonly default: string;
}

/**
 * The settings of a feature, under `feature.<key>`. Every feature has `mode`
 * and `order`: core adds both. `values` are its own.
 */
interface FeatureSettingsManifestContract {
  /**
   * The feature's name in the config file: its settings stand under
   * `feature.<key>`. It differs from the id for some features and stays as it
   * is, for the config files that exist.
   */
  readonly key: string;
  /** A sentence after the common description of `mode`, when switching this feature needs one. */
  readonly modeNote?: string;
  readonly values?: Readonly<Record<string, FeatureSettingContract>>;
}

/** The panel of a feature in the side menu, as far as it is known without its code. */
interface FeaturePanelManifestContract {
  readonly icon: Icon;
  /** Where it stands in the side menu until the user orders it; lower comes first. */
  readonly order: number;
  /** The action that brings the panel up. The host handles it. */
  readonly open: ActionCatalogEntryContract;
}

/**
 * What a feature is, as far as it must be known without starting it: the
 * config schema, the default config, the reference, the palette and the CLI
 * are built from the manifests. A manifest is data. It imports no Angular and
 * knows nothing of the feature's code, so the generators can read it.
 */
export interface FeatureManifestContract {
  /** How the feature is found in the code: the name of its folder under `src/features`. */
  readonly id: string;
  /** What the feature is called in the UI: its panel, its menu entry, its part of the reference. */
  readonly label: string;
  /** The mode until the user sets `feature.<key>.mode`. */
  readonly mode: FeatureModeContract;
  readonly settings: FeatureSettingsManifestContract;
  /** Every feature has a panel in the side menu; it is switched on and off with it. */
  readonly panel: FeaturePanelManifestContract;
  /** The actions of the feature besides the one that opens its panel. */
  readonly actions?: ReadonlyArray<ActionCatalogEntryContract>;
  /** What the feature notifies about; core composes `notification.source.<id>` from it. */
  readonly notificationSources?: ReadonlyArray<NotificationSourceContract>;
}

/** Declares a feature. It keeps every name as a literal, so the code can be checked against it. */
export function defineManifest<const TManifest extends FeatureManifestContract>(
  manifest: TManifest,
): TManifest {
  return manifest;
}

/** Every action a manifest declares: the one that opens its panel and its own. */
export function actionsOf(
  manifest: FeatureManifestContract,
): ReadonlyArray<ActionCatalogEntryContract> {
  return [manifest.panel.open, ...(manifest.actions ?? [])];
}

/** The settings of a feature as its manifest types them. One is missing until the config is read. */
type FeatureSettingsOf<TManifest extends FeatureManifestContract> = {
  readonly [TName in keyof NonNullable<TManifest["settings"]["values"]>]?: z.infer<
    NonNullable<TManifest["settings"]["values"]>[TName]["schema"]
  >;
};

/** What the config says for a feature's own settings. The config was checked against the same manifest. */
export function featureSettingsOf<TManifest extends FeatureManifestContract>(
  manifest: TManifest,
  configuration: Readonly<Record<string, unknown>> | undefined,
): FeatureSettingsOf<TManifest> {
  return (readFeatureConfig(configuration, manifest.settings.key) ??
    {}) as FeatureSettingsOf<TManifest>;
}

/** Where a feature's settings stand in the config: `feature.<key>`. */
export function configPathOf(manifest: FeatureManifestContract): string {
  return `${FEATURE_SETTINGS_KEY}.${manifest.settings.key}`;
}

/** What the config says under a feature's settings key; undefined when nothing is set there. */
export function readFeatureConfig(
  configuration: Readonly<Record<string, unknown>> | undefined,
  settingsKey: string,
): Readonly<Record<string, unknown>> | undefined {
  const features = configuration?.[FEATURE_SETTINGS_KEY];
  const value = isRecord(features) ? features[settingsKey] : undefined;
  return isRecord(value) ? value : undefined;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null;
}
