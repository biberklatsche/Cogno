import { AgentStatus } from "../../agent-status";
import { CLAUDE_STYLE_HOOK_EVENT } from "../_shared/hook-events";

type KimiHookEntry = { readonly eventName: string; readonly status: AgentStatus };

/** A `[[hooks]]` entry. Kimi Code refuses to load a config whose entry has any other key. */
type KimiHook = {
  event: string;
  command: string;
  matcher?: string;
  timeout?: number;
};
export type KimiConfig = { hooks?: KimiHook[]; [key: string]: unknown };

/** Kimi Code's events beyond the Claude Code protocol it otherwise follows. */
const KIMI_HOOK_EVENT = {
  /** A turn begins; carries the prompt that started it. */
  turnStarted: "TurnStarted",
  /** The user pressed Esc: the turn ends without a `Stop`. */
  interrupt: "Interrupt",
} as const;

/**
 * Kimi Code (`kimi`, the successor of the archived Python Kimi CLI). It reads
 * `~/.kimi-code/config.toml` only; `~/.kimi` belongs to the old CLI.
 */
export const KIMI_CONFIG = {
  id: "kimi",
  name: "Kimi Code",
  configSubDir: ".kimi-code",
  configFileName: "config.toml",
  cli: { names: ["kimi"], installUrl: "https://github.com/MoonshotAI/kimi-code" },
  /** Its hooks run inside the agent in its terminal and always name it: nothing to look for. */
  processNames: [],
  // Kimi's `Notification` reports finished background tasks, not a question
  // to the user; waiting for the user is `PermissionRequest`.
  hookEvents: [
    { eventName: CLAUDE_STYLE_HOOK_EVENT.sessionStart, status: "ready" as AgentStatus },
    { eventName: CLAUDE_STYLE_HOOK_EVENT.sessionEnd, status: "ready" as AgentStatus },
    { eventName: CLAUDE_STYLE_HOOK_EVENT.userPromptSubmit, status: "working" as AgentStatus },
    { eventName: KIMI_HOOK_EVENT.turnStarted, status: "working" as AgentStatus },
    { eventName: CLAUDE_STYLE_HOOK_EVENT.subagentStart, status: "working" as AgentStatus },
    { eventName: CLAUDE_STYLE_HOOK_EVENT.subagentStop, status: "working" as AgentStatus },
    { eventName: CLAUDE_STYLE_HOOK_EVENT.preToolUse, status: "working" as AgentStatus },
    { eventName: CLAUDE_STYLE_HOOK_EVENT.postToolUse, status: "working" as AgentStatus },
    { eventName: CLAUDE_STYLE_HOOK_EVENT.postToolUseFailure, status: "error" as AgentStatus },
    { eventName: CLAUDE_STYLE_HOOK_EVENT.permissionRequest, status: "question" as AgentStatus },
    { eventName: CLAUDE_STYLE_HOOK_EVENT.preCompact, status: "working" as AgentStatus },
    { eventName: CLAUDE_STYLE_HOOK_EVENT.postCompact, status: "working" as AgentStatus },
    { eventName: CLAUDE_STYLE_HOOK_EVENT.stop, status: "ready" as AgentStatus },
    { eventName: CLAUDE_STYLE_HOOK_EVENT.stopFailure, status: "error" as AgentStatus },
    { eventName: KIMI_HOOK_EVENT.interrupt, status: "ready" as AgentStatus },
  ] as ReadonlyArray<KimiHookEntry>,
} as const;
