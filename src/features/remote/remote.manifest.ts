import { defineManifest } from "@cogno/core/api/contributions/feature-manifest";
import { defineAction } from "@cogno/shared/domain";
import { z } from "zod";

/** What `feature.remote.relay` says when machines in other networks are not to be reached. */
export const NO_RELAY = "off";

export const remoteManifest = defineManifest({
  id: "remote",
  mode: "on",
  settings: {
    key: "remote",
    modeNote:
      "To reach this computer whenever it is on, also turn on `general.background` (Cogno starts at login and stays in the tray) and `general.keep_awake` (the computer does not go to sleep).",
    values: {
      new_shells: {
        schema: z
          .enum(["on", "off"])
          .describe(
            "Whether paired machines may open new shells on this one, by its shell profiles, while Remote is on here.",
          ),
        default: "off",
      },
      relay: {
        schema: z
          .union([z.literal(NO_RELAY), z.url({ protocol: /^https?$/ })])
          .describe(
            "The relay server through which paired machines in other networks find and reach each other. It only passes on encrypted data. `off` reaches paired machines in your local network only.",
          ),
        default: "https://relay.cogno.rocks",
      },
    },
  },
  panel: {
    title: "Remote Machines",
    icon: "mdiConnection",
    order: 90,
    open: defineAction({
      name: "open_remote",
      label: "Open Remote",
      description: "Open the Remote Machines panel",
      defaultKeys: {
        default: [{ combo: "Ctrl+Alt+M", always: true }],
        macos: [{ combo: "Command+Control+M", always: true }],
      },
    }),
  },
});
