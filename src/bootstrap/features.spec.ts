import { describe, expect, it } from "vitest";
import { features } from "./features";

describe("the list of features", () => {
  it.each(
    features.map((feature) => [feature.manifest.id, feature] as const),
  )("loads the code that belongs to the manifest of %s", async (_id, feature) => {
    const code = await feature.code();

    expect(code.manifest).toBe(feature.manifest);
  });
});
