import { defineManifest } from "@cogno/core/api/contributions/feature-manifest";
import { defineAction } from "@cogno/shared/domain";

export const workspaceManagerManifest = defineManifest({
  id: "workspace",
  mode: "on",
  settings: { key: "workspace" },
  panel: {
    title: "Workspace",
    icon: "mdiViewDashboard",
    order: 10,
    open: defineAction({
      name: "open_workspace",
      label: "Open Workspace",
      description: "Open the Workspace panel",
      defaultKeys: {
        default: [{ combo: "Ctrl+Alt+W", always: true }],
        macos: [{ combo: "Command+Control+W", always: true }],
      },
    }),
  },
});
