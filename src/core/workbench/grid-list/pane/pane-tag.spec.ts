import { describe, expect, it } from "vitest";
import { readingTag, typingTag } from "./pane-tag";

describe("pane tag", () => {
  it("says nothing when nobody reads along", () => {
    expect(readingTag([])).toBeUndefined();
  });

  it("names who reads along, an unnamed one as another Cogno", () => {
    expect(readingTag(["Superpower"])?.text).toBe("Superpower reads along");
    expect(readingTag([undefined])?.text).toBe("Another Cogno reads along");
    expect(readingTag(["Superpower", undefined])?.text).toBe(
      "Superpower and Another Cogno read along",
    );
    expect(readingTag(["Superpower", "laptop", "tablet"])?.text).toBe(
      "Superpower and 2 others read along",
    );
  });

  it("names who types, an unnamed one as another Cogno", () => {
    expect(typingTag("Superpower").text).toBe("Superpower is typing");
    expect(typingTag(undefined).text).toBe("Another Cogno is typing");
  });
});
