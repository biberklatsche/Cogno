import { describe, expect, it } from "vitest";
import { readingTag, typingTag } from "./pane-tag";

describe("pane tag", () => {
  it("says nothing when nobody reads along", () => {
    expect(readingTag([])).toBeUndefined();
  });

  it("names who reads along, an unnamed one as another Cogno", () => {
    expect(readingTag(["Superpower"])).toMatchObject({
      text: "Superpower",
      hint: "Superpower reads along",
    });
    expect(readingTag([undefined])?.hint).toBe("Another Cogno reads along");
    expect(readingTag(["Superpower", undefined])).toMatchObject({
      text: "Superpower +1",
      hint: "Superpower and Another Cogno read along",
    });
    expect(readingTag(["Superpower", "laptop", "tablet"])).toMatchObject({
      text: "Superpower +2",
      hint: "Superpower, laptop and tablet read along",
    });
  });

  it("names who types, an unnamed one as another Cogno", () => {
    expect(typingTag("Superpower")).toMatchObject({
      text: "Superpower",
      hint: "Superpower is typing",
    });
    expect(typingTag(undefined).hint).toBe("Another Cogno is typing");
  });
});
