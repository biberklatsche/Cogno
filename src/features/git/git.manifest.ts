import { defineManifest } from "@cogno/core/api/contributions/feature-manifest";
import { defineAction } from "@cogno/shared/domain";

export const gitManifest = defineManifest({
  id: "git",
  mode: "on",
  settings: { key: "git" },
  panel: {
    title: "Git",
    icon: "mdiGit",
    order: 30,
    open: defineAction({
      name: "open_git",
      label: "Open Git",
      description: "Open the Git panel",
      defaultKeys: {
        default: [{ combo: "Ctrl+Alt+G", always: true }],
        macos: [{ combo: "Command+Control+G", always: true }],
      },
    }),
  },
});
