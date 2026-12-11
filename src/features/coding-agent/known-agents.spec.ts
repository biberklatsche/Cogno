import { describe, expect, it } from "vitest";
import { KNOWN_AGENTS, knownAgent } from "./known-agents";

describe("knownAgent", () => {
  it("knows an agent by each name it reports under", () => {
    expect(knownAgent("claude-code")?.name).toBe("Claude Code");
    expect(knownAgent("claude")?.name).toBe("Claude Code");
    expect(knownAgent("Codex")?.name).toBe("Codex");
    expect(knownAgent("antigravity")?.name).toBe("Antigravity");
    expect(knownAgent("droid")?.name).toBe("Factory Droid");
    expect(knownAgent("mcode")?.name).toBe("MiniMax Code");
  });

  it("gives every app value to one agent only", () => {
    const apps = KNOWN_AGENTS.flatMap((agent) => agent.apps);
    expect(new Set(apps).size).toBe(apps.length);
  });

  it("does not take another program for an agent", () => {
    expect(knownAgent("cargo")).toBeUndefined();
    expect(knownAgent(undefined)).toBeUndefined();
  });

  it("enters Cogno in Codex with Codex's own command", () => {
    const codex = KNOWN_AGENTS.find((agent) => agent.name === "Codex")?.mcp;
    expect(codex?.add("/s/cogno")).toEqual(["mcp", "add", "cogno", "--", "/s/cogno", "mcp"]);
    expect(codex?.remove).toEqual(["mcp", "remove", "cogno"]);
    expect(codex?.get).toEqual(["mcp", "get", "cogno"]);
  });
});
