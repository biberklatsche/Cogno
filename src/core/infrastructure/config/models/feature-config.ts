import {
  FEATURE_SETTINGS_KEY,
  FeatureManifestContract,
} from "@cogno/core/api/contributions/feature-manifest";
import { FeatureModeContract } from "@cogno/shared/domain";
import { ZodRawShape, z } from "zod";

/** Accepts the legacy "hidden"/"visible" and reads both as "on". */
const featureModeSchema = z.preprocess(
  (value) => (value === "hidden" || value === "visible" ? "on" : value),
  z.enum(["off", "on"] satisfies ReadonlyArray<FeatureModeContract>),
);

/** What `mode` says for every feature. */
const featureModeDescription =
  "Turn the feature on or off. Off removes it entirely, including its side-menu entry and actions.";

const featureOrderSchema = z
  .number()
  .int()
  .optional()
  .describe("Position in the side menu. Lower numbers come first.");

/**
 * The schema of `feature`, composed from the manifests: `mode` for every
 * feature, `order` for one with a panel, and the feature's own settings.
 */
export function createFeatureConfigSchema(
  features: ReadonlyArray<FeatureManifestContract>,
): ZodRawShape {
  const shape: Record<string, z.ZodType> = {};
  for (const { settings, panel } of features) {
    if (settings.key in shape) {
      throw new Error(`Duplicate feature settings key: ${settings.key}`);
    }
    const modeDescription = [featureModeDescription, settings.modeNote].filter(Boolean).join(" ");
    const own: Record<string, z.ZodType> = {};
    for (const [name, setting] of Object.entries(settings.values ?? {})) {
      own[name] = setting.schema.optional().describe(setting.schema.description ?? "");
    }
    shape[settings.key] = z
      .strictObject({
        mode: featureModeSchema.optional().describe(modeDescription),
        ...(panel ? { order: featureOrderSchema } : {}),
        ...own,
      })
      .optional();
  }
  return {
    [FEATURE_SETTINGS_KEY]: z
      .strictObject(shape)
      .optional()
      .describe("Each feature can be switched off entirely and ordered in the side menu."),
  };
}

/** The defaults of `feature`, from the same manifests: no setting of a feature is without one. */
export function composeFeatureDefaults(
  features: ReadonlyArray<FeatureManifestContract>,
): Record<string, Record<string, Record<string, string>>> {
  const defaults: Record<string, Record<string, string>> = {};
  for (const { mode, settings, panel } of features) {
    const own: Record<string, string> = {};
    for (const [name, setting] of Object.entries(settings.values ?? {})) {
      own[name] = setting.default;
    }
    defaults[settings.key] = {
      mode,
      ...(panel ? { order: String(panel.order) } : {}),
      ...own,
    };
  }
  return { [FEATURE_SETTINGS_KEY]: defaults };
}
