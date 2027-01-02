import { defineManifest } from "@cogno/core/api/contributions/feature-manifest";
import { defineAction } from "@cogno/shared/domain";

export const processInfoManifest = defineManifest({
  id: "process-info",
  mode: "on",
  settings: { key: "process_info" },
  panel: {
    title: "Process Info",
    icon: "mdiListBox",
    order: 50,
    open: defineAction({
      name: "open_process_info",
      label: "Open Process Info",
      description: "Open the Process Info panel",
      defaultKeys: {
        default: [{ combo: "Ctrl+Alt+P", always: true }],
        macos: [{ combo: "Command+Control+P", always: true }],
      },
    }),
  },
});
