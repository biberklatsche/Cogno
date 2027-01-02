import { featureSettingsOf } from "@cogno/core/api/contributions/feature-manifest";
import { describe, expect, it } from "vitest";
import { createConfigSchema } from "../config-schema";
import { composeDefaultSettings } from "../default-settings";
import { featureManifestsFixture } from "../feature-manifests.fixture";

const schema = createConfigSchema(featureManifestsFixture, []);

describe("the feature settings, composed from the manifests", () => {
  it("accepts mode, order and a feature's own settings under its key", () => {
    const result = schema.safeParse({
      feature: { reaching: { mode: "off", order: 5, relay: "off", new_shells: "on" } },
    });

    expect(result.success).toBe(true);
  });

  it("still reads the legacy modes as on", () => {
    const parsed = schema.parse({ feature: { plain: { mode: "visible" } } });

    expect(parsed["feature"]).toEqual({ plain: { mode: "on" } });
  });

  it("rejects a setting the feature does not declare", () => {
    expect(schema.safeParse({ feature: { plain: { relay: "off" } } }).success).toBe(false);
  });

  it("rejects a value the feature's schema does not take", () => {
    expect(schema.safeParse({ feature: { reaching: { relay: "ftp://x" } } }).success).toBe(false);
  });

  it("gives every feature its mode, its order and its declared defaults", () => {
    const defaults = composeDefaultSettings([], featureManifestsFixture);

    expect(defaults["feature"]).toMatchObject({
      plain: { mode: "on", order: "10" },
      counting: { mode: "on", order: "70", max_items: "30" },
      reaching: { mode: "on", order: "90", new_shells: "off", relay: "https://relay.example" },
    });
  });
});

describe("featureSettingsOf", () => {
  const reaching = featureManifestsFixture.find((manifest) => manifest.settings.key === "reaching");

  it("reads a feature's own settings from under its key", () => {
    if (!reaching) throw new Error("fixture without reaching");

    expect(featureSettingsOf(reaching, { feature: { reaching: { relay: "off" } } })).toEqual({
      relay: "off",
    });
  });

  it("is empty until the config is read", () => {
    if (!reaching) throw new Error("fixture without reaching");

    expect(featureSettingsOf(reaching, undefined)).toEqual({});
  });
});
