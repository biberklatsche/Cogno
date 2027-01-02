import { defineManifest } from "@cogno/core/api/contributions/feature-manifest";
import { defineAction } from "@cogno/shared/domain";

export const terminalSearchManifest = defineManifest({
  id: "terminal-search",
  mode: "on",
  settings: { key: "search" },
  panel: {
    title: "Terminal Search",
    icon: "mdiFilter",
    order: 40,
    open: defineAction({
      name: "open_terminal_search",
      label: "Open Terminal Search",
      description: "Open the Terminal Search panel",
      defaultKeys: {
        default: [{ combo: "Ctrl+F", always: true }],
        macos: [{ combo: "Command+F", always: true }],
        terminal: "Ctrl+Shift+F",
      },
    }),
  },
  actions: [
    defineAction({
      name: "search_next_match",
      label: "Search: Next Match",
      description: "Go to the next older match of the terminal search",
      defaultKeys: {
        default: [{ combo: "Ctrl+G", always: true, performable: true }],
        macos: [{ combo: "Command+G", always: true, performable: true }],
      },
    }),
    defineAction({
      name: "search_previous_match",
      label: "Search: Previous Match",
      description: "Go back to the next newer match of the terminal search",
      defaultKeys: {
        default: [{ combo: "Ctrl+Shift+G", always: true, performable: true }],
        macos: [{ combo: "Command+Shift+G", always: true, performable: true }],
      },
    }),
  ],
});
