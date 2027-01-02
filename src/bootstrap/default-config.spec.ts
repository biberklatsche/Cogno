import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ConfigMapper } from "@cogno/core/infrastructure/config/config.mapper";
import { createConfigSchema } from "@cogno/core/infrastructure/config/config-schema";
import { composeFeatureDefaults } from "@cogno/core/infrastructure/config/models/feature-config";
import { CORE_NOTIFICATION_SOURCES } from "@cogno/core/workbench/notification/+state/core-notification-sources";
import { describe, expect, it } from "vitest";
import { featureManifests } from "./features";

/** The schema as the composed app builds it: core's settings and those of every feature. */
const schema = createConfigSchema(featureManifests, [
  ...CORE_NOTIFICATION_SOURCES,
  ...featureManifests.flatMap((manifest) => manifest.notificationSources ?? []),
]);

describe.each(["linux", "macos", "windows"] as const)("the shipped defaults on %s", (os) => {
  const shipped = readFileSync(
    join(process.cwd(), "src-tauri", "src", `default_${os}.config`),
    "utf-8",
  );
  const { config, diagnostics } = ConfigMapper.fromStringToConfig(os, shipped, "", schema);

  it("are read without a complaint", () => {
    expect(diagnostics).toEqual([]);
  });

  it("give every feature the defaults its manifest names", () => {
    const read = config["feature"] as Record<string, Record<string, unknown>>;
    const named = composeFeatureDefaults(featureManifests)["feature"] ?? {};

    expect(Object.keys(read).sort()).toEqual(Object.keys(named).sort());
    for (const [key, settings] of Object.entries(named)) {
      // The file holds text; what Cogno reads from it has the type of its schema.
      expect(Object.keys(read[key] ?? {}).sort()).toEqual(Object.keys(settings).sort());
      expect(String(read[key]?.["mode"])).toBe(settings["mode"]);
    }
  });
});
