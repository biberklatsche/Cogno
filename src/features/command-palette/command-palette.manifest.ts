import { defineManifest } from "@cogno/core/api/contributions/feature-manifest";
import { defineAction } from "@cogno/shared/domain";

export const commandPaletteManifest = defineManifest({
  id: "command-palette",
  mode: "on",
  settings: { key: "command_palette" },
  panel: {
    title: "Command Palette",
    icon: "mdiPaletteSwatch",
    order: 60,
    open: defineAction({
      name: "open_command_palette",
      label: "Open Command Palette",
      description: "Open the Command Palette panel",
      defaultKeys: {
        default: [{ combo: "Ctrl+P", always: true }],
        macos: [{ combo: "Command+P", always: true }],
        terminal: "Ctrl+Shift+P",
      },
    }),
  },
});
