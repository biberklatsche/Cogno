import { describe, expect, it } from "vitest";
import { knownAgent } from "./known-agents";

describe("knownAgent", () => {
  it("knows an agent by each name it reports under", () => {
    expect(knownAgent("claude-code")?.name).toBe("Claude Code");
    expect(knownAgent("claude")?.name).toBe("Claude Code");
    expect(knownAgent("Codex")?.name).toBe("Codex");
    expect(knownAgent("antigravity")?.name).toBe("Antigravity");
  });

  it("does not take another program for an agent", () => {
    expect(knownAgent("cargo")).toBeUndefined();
    expect(knownAgent(undefined)).toBeUndefined();
  });
});
