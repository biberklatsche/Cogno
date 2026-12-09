import { AnimationSpec } from "@cogno/core/api/terminal-animation-port";
import { ProgramState } from "@cogno/shared/domain";

export const AGENT_STATUS_REGISTRATION_KEY = "coding-agent-status";

/** The face for each state of an agent, on the busy indicator and in the agent list. */
export const AGENT_STATUS_SPECS = {
  idle: { indicator: { motif: "face", mood: "calm" }, priority: 25 },
  done: { indicator: { motif: "face", mood: "calm" }, priority: 25 },
  working: { indicator: { motif: "face", mood: "busy" }, priority: 50 },
  blocked: { indicator: { motif: "face", mood: "asking" }, priority: 75 },
  error: { indicator: { motif: "face", mood: "failed" }, priority: 100 },
} satisfies Record<ProgramState, AnimationSpec>;
