import { AnimationSpec } from "@cogno/core/api/terminal-animation-port";
import { ProgramState } from "@cogno/shared/domain";

export const AGENT_STATUS_REGISTRATION_KEY = "coding-agent-status";

/**
 * The face for each state of an agent, on the busy indicator and in the agent
 * list. Each state has a face of its own; of several agents in a tab, the one
 * that needs the user most shows, and one that is done before one that idles.
 */
export const AGENT_STATUS_SPECS = {
  idle: { indicator: { motif: "face", mood: "calm" }, priority: 25 },
  done: { indicator: { motif: "face", mood: "happy" }, priority: 30 },
  working: { indicator: { motif: "face", mood: "busy" }, priority: 50 },
  blocked: { indicator: { motif: "face", mood: "asking" }, priority: 75 },
  error: { indicator: { motif: "face", mood: "failed" }, priority: 100 },
} satisfies Record<ProgramState, AnimationSpec>;
