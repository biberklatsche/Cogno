import { limitSchema } from "@cogno/core/api/contributions";
import {
  defineManifest,
  FeatureManifestContract,
} from "@cogno/core/api/contributions/feature-manifest";
import { defineAction } from "@cogno/shared/domain";
import { z } from "zod";

/** A manifest with a panel, as most features are; only the settings matter to the config. */
function manifest(
  key: string,
  order: number,
  values: FeatureManifestContract["settings"]["values"] = {},
): FeatureManifestContract {
  return defineManifest({
    id: key,
    mode: "on",
    settings: { key, values },
    panel: {
      title: key,
      icon: "mdiCog",
      order,
      open: defineAction({ name: `open_${key}`, label: key, description: key }),
    },
  });
}

/**
 * Representative feature manifests for the config tests. They mirror what
 * features declare at runtime, but are owned by the core test surface so the
 * config's tests stay independent of the feature layer - the config must not
 * know the real feature set.
 */
export const featureManifestsFixture: ReadonlyArray<FeatureManifestContract> = [
  manifest("workspace", 10),
  manifest("notification_overview", 70, {
    max_items: {
      schema: limitSchema.describe("How many notifications the overview keeps, or `unlimited`."),
      default: "30",
    },
  }),
  manifest("command_palette", 60),
  manifest("search", 40),
  manifest("git", 30),
  manifest("process_info", 50),
  manifest("remote", 90, {
    new_shells: { schema: z.enum(["on", "off"]).describe("New shells."), default: "off" },
    relay: {
      schema: z.union([z.literal("off"), z.url({ protocol: /^https?$/ })]).describe("The relay."),
      default: "https://relay.cogno.rocks",
    },
  }),
  manifest("coding_agents", 20, {
    share: { schema: z.enum(["on", "off"]).describe("Share the agents."), default: "off" },
  }),
];
