import { readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { features } from "./features";

describe("the list of features", () => {
  it.each(
    features.map((feature) => [feature.manifest.id, feature] as const),
  )("loads the code that belongs to the manifest of %s", async (_id, feature) => {
    const code = await feature.code();

    expect(code.manifest).toBe(feature.manifest);
  });

  it("names every feature by its folder, and every folder is a feature", () => {
    const folders = readdirSync(join(process.cwd(), "src", "features"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);

    expect(features.map((feature) => feature.manifest.id).sort()).toEqual(folders.sort());
  });
});
