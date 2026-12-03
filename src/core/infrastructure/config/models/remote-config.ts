import { z } from "zod";

/** What `remote.relay` says when machines in other networks are not to be reached. */
export const NO_RELAY = "off";

export const RemoteConfigSchema = z.strictObject({
  new_shells: z
    .enum(["on", "off"])
    .optional()
    .describe(
      "Whether paired machines may open new shells on this one, by its shell profiles, whenever Cogno runs here.",
    ),
  relay: z
    .union([z.literal(NO_RELAY), z.url({ protocol: /^https?$/ })])
    .optional()
    .describe(
      "The relay server through which paired machines in other networks find and reach each other. It only passes on encrypted data. `off` reaches paired machines in your local network only.",
    ),
});
