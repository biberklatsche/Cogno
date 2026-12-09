/** A coding agent Cogno knows by what it calls itself in its status reports. */
type KnownAgent = {
  readonly name: string;
  /** The `app` values it reports under; several, should it change its name. */
  readonly apps: ReadonlyArray<string>;
};

const KNOWN_AGENTS: ReadonlyArray<KnownAgent> = [
  { name: "Claude Code", apps: ["claude-code", "claude"] },
  { name: "Codex", apps: ["codex", "codex-cli"] },
  { name: "Antigravity", apps: ["antigravity"] },
];

/** The agent that reports as `app`; none when it is another program. */
export function knownAgent(app: string | undefined): KnownAgent | undefined {
  if (!app) return undefined;
  const reported = app.toLowerCase();
  return KNOWN_AGENTS.find((agent) => agent.apps.includes(reported));
}
