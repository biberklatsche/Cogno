import { NotificationSourceContract } from "@cogno/core/api/contributions";
import { FeatureManifestContract } from "@cogno/core/api/contributions/feature-manifest";
import { ZodRawShape, z } from "zod";
import { baseConfigSchemaShape } from "./models/config";
import { createFeatureConfigSchema } from "./models/feature-config";
import { createNotificationConfigSchema } from "./models/notification-config";

/**
 * The config schema: the core's own keys plus what the features declare.
 * `feature` is composed from their manifests, `notification.source` from the
 * declared sources, core's and the features' alike.
 */
export function createConfigSchema(
  features: ReadonlyArray<FeatureManifestContract> = [],
  notificationSources: ReadonlyArray<NotificationSourceContract> = [],
): z.ZodObject<ZodRawShape> {
  return z
    .object({
      ...baseConfigSchemaShape,
      notification: createNotificationConfigSchema(notificationSources)
        .optional()
        .describe(baseConfigSchemaShape.notification.description ?? ""),
      ...(features.length > 0 ? createFeatureConfigSchema(features) : {}),
    })
    .strict();
}
