import { AgentHookEvent } from "@cogno/features/coding-agent/ports";
import { AgentStatus } from "../../agent-status";
import { interpretClaudeStyleHook } from "../_shared/claude-style-hook.interpreter";
import { CLAUDE_STYLE_HOOK_EVENT } from "../_shared/hook-events";
import { payloadFields, stringField } from "../_shared/hook-payload";

/**
 * Reads a Grok Build hook. Grok sends Claude Code's snake_case fields beside
 * its own camelCase ones, so the Claude reading applies. A hook fired inside a
 * subagent carries `subagentType`; apart from the subagent's start and stop it
 * says nothing about the agent in the terminal, its `SessionEnd` included.
 */
export function interpretGrokHook(
  hookEvent: string,
  status: AgentStatus,
  payload: unknown,
): AgentHookEvent | undefined {
  const insideSubagent = stringField(payloadFields(payload), "subagentType") !== undefined;
  const subagentBoundary =
    hookEvent === CLAUDE_STYLE_HOOK_EVENT.subagentStart ||
    hookEvent === CLAUDE_STYLE_HOOK_EVENT.subagentStop;
  if (insideSubagent && !subagentBoundary) return undefined;
  return interpretClaudeStyleHook(hookEvent, status, payload);
}
