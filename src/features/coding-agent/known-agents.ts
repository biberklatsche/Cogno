import type { AgentIconName } from "./agent-icons";

/** The name Cogno has among an agent's MCP servers. */
const MCP_SERVER_NAME = "cogno";

/**
 * How an agent enters, removes and finds an MCP server with its own command
 * line. Cogno never edits an agent's config files itself (ARCHITECTURE.md 3.2).
 */
export type McpCommands = {
  readonly program: string;
  /** `starter` is the path of what the agent runs to start `cogno mcp`. */
  readonly add: (starter: string) => ReadonlyArray<string>;
  readonly remove: ReadonlyArray<string>;
  /** Exits with 0 when the server is there. */
  readonly get: ReadonlyArray<string>;
};

/** A coding agent Cogno knows by what it calls itself in its status reports. */
type KnownAgent = {
  readonly name: string;
  /** The `app` values it reports under; several, should it change its name. */
  readonly apps: ReadonlyArray<string>;
  /** Its logo; absent where there is none to use, then its name stands for it. */
  readonly icon?: AgentIconName;
  /** How Cogno becomes its MCP server; absent where its command line has no way. */
  readonly mcp?: McpCommands;
};

/**
 * `<program> mcp add|remove|get`, as Claude Code and Codex both spell it.
 * `addOptions` go between `add` and the name.
 */
function mcpCommands(program: string, addOptions: ReadonlyArray<string> = []): McpCommands {
  return {
    program,
    add: (starter) => ["mcp", "add", ...addOptions, MCP_SERVER_NAME, "--", starter, "mcp"],
    // From whichever scope has it: `get` finds it in any of them.
    remove: ["mcp", "remove", MCP_SERVER_NAME],
    get: ["mcp", "get", MCP_SERVER_NAME],
  };
}

/**
 * Each `app` value is read from the agent's code or the package it ships, not
 * guessed. The list on the site (meetcogno coding-agents.md) names the same agents.
 */
export const KNOWN_AGENTS: ReadonlyArray<KnownAgent> = [
  { name: "Antigravity", icon: "antigravity", apps: ["antigravity"] },
  {
    name: "Claude Code",
    icon: "claudecode",
    apps: ["claude-code", "claude"],
    // For every folder the user works in: Cogno is the same in all of them.
    mcp: mcpCommands("claude", ["--scope", "user"]),
  },
  {
    name: "Codex",
    icon: "codex",
    apps: ["codex", "codex-cli"],
    mcp: mcpCommands("codex"),
  },
  { name: "Crush", apps: ["crush"] },
  { name: "Docker Agent", icon: "docker", apps: ["docker-agent"] },
  { name: "Factory Droid", apps: ["droid"] },
  { name: "fx", apps: ["fx"] },
  { name: "goose", icon: "goose", apps: ["goose"] },
  { name: "Hermes Agent", icon: "hermesagent", apps: ["hermes"] },
  { name: "Kimi Code", icon: "kimi", apps: ["kimi-code"] },
  { name: "MiniMax Code", icon: "minimax", apps: ["mcode"] },
  { name: "Mistral Vibe", icon: "mistral", apps: ["vibe"] },
  { name: "OpenClaw", icon: "openclaw", apps: ["openclaw"] },
  { name: "opencode", icon: "opencode", apps: ["opencode"] },
  { name: "pi", icon: "pi", apps: ["pi"] },
  { name: "Qoder CLI", icon: "qoder", apps: ["qodercli"] },
  { name: "Qwen Code", icon: "qwen", apps: ["qwen-code"] },
];

/** The agent that reports as `app`; none when it is another program. */
export function knownAgent(app: string | undefined): KnownAgent | undefined {
  if (!app) return undefined;
  const reported = app.toLowerCase();
  return KNOWN_AGENTS.find((agent) => agent.apps.includes(reported));
}
