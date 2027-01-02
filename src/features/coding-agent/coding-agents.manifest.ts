import { defineManifest } from "@cogno/core/api/contributions/feature-manifest";
import { defineAction } from "@cogno/shared/domain";
import { z } from "zod";
import { CODING_AGENT_NOTIFICATION_SOURCE } from "./coding-agent-notification-source";

export const codingAgentsManifest = defineManifest({
  id: "coding-agents",
  mode: "on",
  settings: {
    key: "coding_agents",
    values: {
      share: {
        schema: z
          .enum(["on", "off"])
          .describe(
            "Whether paired machines see the coding agents that run on this one and their messages, while they are connected.",
          ),
        default: "off",
      },
    },
  },
  panel: {
    title: "Coding Agents",
    icon: "mdiRobot",
    order: 20,
    open: defineAction({
      name: "open_coding_agents",
      label: "Open Coding Agents",
      description: "Open the Coding Agents panel",
      defaultKeys: {
        default: [{ combo: "Ctrl+Alt+R", always: true }],
        macos: [{ combo: "Command+Control+R", always: true }],
      },
    }),
  },
  notificationSources: [CODING_AGENT_NOTIFICATION_SOURCE],
});
