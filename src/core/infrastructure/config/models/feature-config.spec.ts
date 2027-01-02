import { featureSettingsOf } from "@cogno/core/api/contributions/feature-manifest";
import { describe, expect, it } from "vitest";
import { createConfigSchema } from "../config-schema";
import { composeDefaultSettings } from "../default-settings";
import { featureManifestsFixture } from "../feature-manifests.fixture";

const schema = createConfigSchema(featureManifestsFixture, []);

describe("the feature settings, composed from the manifests", () => {
  it("accepts mode, order and a feature's own settings under its key", () => {
    const result = schema.safeParse({
      feature: { remote: { mode: "off", order: 5, relay: "off", new_shells: "on" } },
    });

    expect(result.success).toBe(true);
  });

  it("still reads the legacy modes as on", () => {
    const parsed = schema.parse({ feature: { git: { mode: "visible" } } });

    expect(parsed["feature"]).toEqual({ git: { mode: "on" } });
  });

  it("rejects a setting the feature does not declare", () => {
    expect(schema.safeParse({ feature: { git: { relay: "off" } } }).success).toBe(false);
  });

  it("rejects a value the feature's schema does not take", () => {
    expect(schema.safeParse({ feature: { remote: { relay: "ftp://x" } } }).success).toBe(false);
  });

  it("gives every feature its mode, its order and its declared defaults", () => {
    const defaults = composeDefaultSettings([], featureManifestsFixture);

    expect(defaults["feature"]).toMatchObject({
      git: { mode: "on", order: "30" },
      notification_overview: { mode: "on", order: "70", max_items: "30" },
      remote: { mode: "on", order: "90", new_shells: "off", relay: "https://relay.cogno.rocks" },
    });
  });

  it("refuses two features with the same settings key", () => {
    const [first] = featureManifestsFixture;

    expect(() => createConfigSchema([first, first], [])).toThrow(/Duplicate feature settings key/);
  });
});

describe("featureSettingsOf", () => {
  const remote = featureManifestsFixture.find((manifest) => manifest.settings.key === "remote");

  it("reads a feature's own settings from under its key", () => {
    if (!remote) throw new Error("fixture without remote");

    expect(featureSettingsOf(remote, { feature: { remote: { relay: "off" } } })).toEqual({
      relay: "off",
    });
  });

  it("is empty until the config is read", () => {
    if (!remote) throw new Error("fixture without remote");

    expect(featureSettingsOf(remote, undefined)).toEqual({});
  });
});
