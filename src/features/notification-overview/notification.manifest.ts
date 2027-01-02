import { defineManifest } from "@cogno/core/api/contributions/feature-manifest";
import { limitSchema } from "@cogno/core/api/contributions/limit-setting";
import { defineAction } from "@cogno/shared/domain";

export const notificationManifest = defineManifest({
  id: "notification-overview",
  label: "Notification",
  mode: "on",
  settings: {
    key: "notification_overview",
    values: {
      max_items: {
        schema: limitSchema.describe("How many notifications the overview keeps, or `unlimited`."),
        default: "30",
      },
    },
  },
  panel: {
    icon: "mdiBell",
    order: 70,
    open: defineAction({
      name: "open_notification",
      label: "Open Notification",
      description: "Open the Notification panel",
      defaultKeys: {
        default: [{ combo: "Ctrl+Alt+N", always: true }],
        macos: [{ combo: "Command+Control+N", always: true }],
      },
    }),
  },
});
