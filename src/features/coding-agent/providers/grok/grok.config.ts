import { AgentStatus } from "../../agent-status";
import { CLAUDE_STYLE_HOOK_EVENT } from "../_shared/hook-events";
import type { CommandHookGroup } from "../_shared/hook-groups";

export type GrokHookEntry = {
  readonly eventName: string;
  readonly status: AgentStatus;
  readonly matcher?: string;
};

/** A hook file in `~/.grok/hooks/`: hook groups per event, as in Claude Code's settings. */
export type GrokHooksFile = { hooks?: Record<string, CommandHookGroup[]> };

/** Grok Build's events beyond the Claude Code protocol it otherwise follows. */
const GROK_HOOK_EVENT = {
  /** Runs instead of `Stop` when a turn ends without completing (Ctrl+C, a declined permission). */
  stopCancelled: "StopCancelled",
} as const;

/**
 * Grok Build's terminal agent (`grok`). Cogno keeps its hooks in a file of
 * its own among Grok's hook files, so nothing else in them is touched.
 */
export const GROK_CONFIG = {
  id: "grok",
  name: "Grok Build",
  configSubDir: ".grok",
  hooksSubDir: ".grok/hooks",
  hooksFileName: "cogno.json",
  cli: { names: ["grok"], installUrl: "https://docs.grok.com/build/overview" },
  /** Its hooks run inside the agent in its terminal and always name it: nothing to look for. */
  processNames: [],
  hookEvents: [
    { eventName: CLAUDE_STYLE_HOOK_EVENT.sessionStart, status: "ready" as AgentStatus },
    { eventName: CLAUDE_STYLE_HOOK_EVENT.sessionEnd, status: "ready" as AgentStatus },
    { eventName: CLAUDE_STYLE_HOOK_EVENT.userPromptSubmit, status: "working" as AgentStatus },
    { eventName: CLAUDE_STYLE_HOOK_EVENT.subagentStart, status: "working" as AgentStatus },
    { eventName: CLAUDE_STYLE_HOOK_EVENT.subagentStop, status: "working" as AgentStatus },
    { eventName: CLAUDE_STYLE_HOOK_EVENT.preToolUse, status: "working" as AgentStatus },
    { eventName: CLAUDE_STYLE_HOOK_EVENT.postToolUse, status: "working" as AgentStatus },
    { eventName: CLAUDE_STYLE_HOOK_EVENT.postToolUseFailure, status: "error" as AgentStatus },
    {
      eventName: CLAUDE_STYLE_HOOK_EVENT.notification,
      status: "question" as AgentStatus,
      matcher: "permission_prompt",
    },
    { eventName: CLAUDE_STYLE_HOOK_EVENT.permissionDenied, status: "error" as AgentStatus },
    { eventName: CLAUDE_STYLE_HOOK_EVENT.stop, status: "ready" as AgentStatus },
    { eventName: CLAUDE_STYLE_HOOK_EVENT.stopFailure, status: "error" as AgentStatus },
    { eventName: GROK_HOOK_EVENT.stopCancelled, status: "ready" as AgentStatus },
    { eventName: CLAUDE_STYLE_HOOK_EVENT.preCompact, status: "working" as AgentStatus },
    { eventName: CLAUDE_STYLE_HOOK_EVENT.postCompact, status: "working" as AgentStatus },
  ] as ReadonlyArray<GrokHookEntry>,
} as const;
