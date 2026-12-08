import { AgentStatus } from "../../agent-status";

type CursorHookEntry = { readonly eventName: string; readonly status: AgentStatus };

type CursorHook = {
  command: string;
  type?: "command" | "prompt";
  matcher?: string;
  timeout?: number;
  [key: string]: unknown;
};

/** `~/.cursor/hooks.json`: a flat list of hooks per event, no matcher groups. */
export type CursorHooksFile = {
  version?: number;
  hooks?: Record<string, CursorHook[]>;
  [key: string]: unknown;
};

/** Cursor's hook event names. */
export const CURSOR_HOOK_EVENT = {
  sessionStart: "sessionStart",
  sessionEnd: "sessionEnd",
  beforeSubmitPrompt: "beforeSubmitPrompt",
  postToolUse: "postToolUse",
  postToolUseFailure: "postToolUseFailure",
  preCompact: "preCompact",
  stop: "stop",
} as const;

export const CURSOR_CONFIG = {
  id: "cursor",
  name: "Cursor",
  configSubDir: ".cursor",
  configFileName: "hooks.json",
  fileVersion: 1,
  // Cursor's CLI install page now leads to Grok Build's.
  cli: { name: "cursor-agent", installUrl: "https://docs.grok.com/build/overview" },
  /** Its hooks run inside the agent in its terminal and always name it: nothing to look for. */
  processNames: [],
  // Only observing events are hooked. Cursor's permission hooks (preToolUse,
  // beforeShellExecution, beforeMCPExecution, beforeReadFile, subagentStart)
  // read a decision from stdout; a status reporter must not take part in that.
  // Without subagentStart, subagents cannot be told apart, so subagentStop is
  // not hooked either. Cursor has no event for "waiting for the user", so
  // `question` never occurs.
  hookEvents: [
    { eventName: CURSOR_HOOK_EVENT.sessionStart, status: "ready" as AgentStatus },
    { eventName: CURSOR_HOOK_EVENT.sessionEnd, status: "ready" as AgentStatus },
    { eventName: CURSOR_HOOK_EVENT.beforeSubmitPrompt, status: "working" as AgentStatus },
    { eventName: CURSOR_HOOK_EVENT.postToolUse, status: "working" as AgentStatus },
    { eventName: CURSOR_HOOK_EVENT.postToolUseFailure, status: "error" as AgentStatus },
    { eventName: CURSOR_HOOK_EVENT.preCompact, status: "working" as AgentStatus },
    { eventName: CURSOR_HOOK_EVENT.stop, status: "ready" as AgentStatus },
  ] as ReadonlyArray<CursorHookEntry>,
} as const;
