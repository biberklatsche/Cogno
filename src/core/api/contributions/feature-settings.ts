import { FeatureModeContract } from "@cogno/shared/domain";
import { z } from "zod";
import { limitSchema } from "./limit-setting";

export const hexColorSchema = z.preprocess(
  (val) => (typeof val === "string" && val.startsWith("#") ? val.slice(1) : val),
  z
    .string()
    .regex(
      /^(?:[0-9a-fA-F]{3,4}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/,
      "Must be a 4-, 6-, or 8-digit hex color",
    ),
);

/** Accepts the legacy "hidden"/"visible" and reads both as "on". */
const featureModeSchema = z.preprocess(
  (value) => (value === "hidden" || value === "visible" ? "on" : value),
  z.enum(["off", "on"] satisfies ReadonlyArray<FeatureModeContract>),
);

/** Shared description for every feature's on/off switch. */
const featureModeDescription =
  "Turn the feature on or off. Off removes it entirely, including its side-menu entry and actions.";

const featureOrderSchema = z
  .number()
  .int()
  .optional()
  .describe("Position in the side menu. Lower numbers come first.");

export const FeatureCommandPaletteSchema = z.strictObject({
  mode: featureModeSchema.optional().describe(featureModeDescription),
  order: featureOrderSchema,
});

export const FeatureWorkspaceSchema = z.strictObject({
  mode: featureModeSchema.optional().describe(featureModeDescription),
  order: featureOrderSchema,
});

export const FeatureNotificationOverviewSchema = z.strictObject({
  mode: featureModeSchema.optional().describe(featureModeDescription),
  order: featureOrderSchema,
  max_items: limitSchema
    .optional()
    .describe("How many notifications the overview keeps, or `unlimited`."),
});

export const FeatureSearchSchema = z.strictObject({
  mode: featureModeSchema.optional().describe(featureModeDescription),
  order: featureOrderSchema,
});

export const FeatureGitSchema = z.strictObject({
  mode: featureModeSchema.optional().describe(featureModeDescription),
  order: featureOrderSchema,
});

export const FeatureProcessInfoSchema = z.strictObject({
  mode: featureModeSchema.optional().describe(featureModeDescription),
  order: featureOrderSchema,
});

export const FeatureRemoteSchema = z.strictObject({
  mode: featureModeSchema.optional().describe(featureModeDescription),
  order: featureOrderSchema,
  keep_awake: z
    .enum(["on", "off"])
    .optional()
    .describe(
      "Keep this machine from going to sleep when idle, so paired machines can still reach it. The display may turn off and the session may lock.",
    ),
});

export const FeatureCodingAgentsSchema = z.strictObject({
  mode: featureModeSchema.optional().describe(featureModeDescription),
  order: featureOrderSchema,
  share: z
    .enum(["on", "off"])
    .optional()
    .describe(
      "Whether paired machines see the coding agents that run on this one and their messages, while they are connected.",
    ),
});
