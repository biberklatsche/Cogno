import { featureManifests } from "../src/bootstrap/features";
import type { NotificationSourceContract } from "../src/core/api/contributions";
import { CORE_NOTIFICATION_SOURCES } from "../src/core/workbench/notification/+state/core-notification-sources";

/**
 * Every notification source, as the app composes them at runtime: core's and
 * those the features' manifests declare. The generators build the default
 * config and the reference from it.
 */
export const ALL_NOTIFICATION_SOURCES: ReadonlyArray<NotificationSourceContract> = [
  ...CORE_NOTIFICATION_SOURCES,
  ...featureManifests.flatMap((manifest) => manifest.notificationSources ?? []),
];
