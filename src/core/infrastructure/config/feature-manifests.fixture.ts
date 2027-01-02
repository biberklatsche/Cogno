import { limitSchema } from "@cogno/core/api/contributions";
import {
  defineManifest,
  FeatureManifestContract,
} from "@cogno/core/api/contributions/feature-manifest";
import { defineAction } from "@cogno/shared/domain";
import { z } from "zod";
import { composeFeatureDefaults } from "./models/feature-config";
import { notificationSourcesFixture } from "./notification-sources.fixture";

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
    label: key,
    panel: {
      icon: "mdiCog",
      order,
      open: defineAction({ name: `open_${key}`, label: key, description: key }),
    },
  });
}

/**
 * Invented feature manifests for the config tests: two plain ones, one whose
 * key has two words, one with a limit, one with a choice and an address. The
 * config must not know the real feature set, so none of these is a real one.
 */
export const featureManifestsFixture: ReadonlyArray<FeatureManifestContract> = [
  manifest("plain", 10),
  manifest("two_words", 20),
  manifest("third", 30),
  manifest("counting", 70, {
    max_items: {
      schema: limitSchema.describe("How many items it keeps, or `unlimited`."),
      default: "30",
    },
  }),
  manifest("reaching", 90, {
    new_shells: { schema: z.enum(["on", "off"]).describe("New shells."), default: "off" },
    relay: {
      schema: z.union([z.literal("off"), z.url({ protocol: /^https?$/ })]).describe("The relay."),
      default: "https://relay.example",
    },
  }),
];

/**
 * The shipped defaults as the config tests read them: what the file says about
 * the real features - their settings and their notification sources - is
 * replaced by the defaults of the invented ones. The real
 * ones are checked where the app is composed (`bootstrap/default-config.spec.ts`).
 */
export function withFixtureFeatures(shippedDefaults: string): string {
  const own = Object.entries(
    composeFeatureDefaults(featureManifestsFixture)["feature"] ?? {},
  ).flatMap(([key, settings]) =>
    Object.entries(settings).map(([name, value]) => `feature.${key}.${name} = ${value}`),
  );
  const fixtureSources = new Set(notificationSourcesFixture.map((source) => source.id));
  const ofRealFeature = (line: string): boolean => {
    const source = /^notification\.source\.([^.]+)\./.exec(line)?.[1];
    return line.startsWith("feature.") || (source !== undefined && !fixtureSources.has(source));
  };
  return [...shippedDefaults.split("\n").filter((line) => !ofRealFeature(line)), ...own].join("\n");
}
