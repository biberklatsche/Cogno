import { describe, expect, it } from "vitest";
import { AGENT_STATUS_SPECS } from "./coding-agent-animation";

describe("AGENT_STATUS_SPECS", () => {
  it("gives every state a face of its own", () => {
    const moods = Object.values(AGENT_STATUS_SPECS).map((spec) => spec.indicator.mood);

    expect(new Set(moods).size).toBe(moods.length);
  });
});
