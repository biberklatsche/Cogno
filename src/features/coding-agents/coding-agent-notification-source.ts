import { NotificationSourceContract } from "@cogno/core/api/contributions";
import { ProgramState } from "@cogno/shared/domain";

export const CODING_AGENT_NOTIFICATION_SOURCE_ID = "coding_agents";

/** The states of an agent the user is notified of, and the event of each. */
export const NOTIFIED_STATES = {
  blocked: { id: "question", header: "Agent needs you", type: "warning" },
  done: { id: "ready", header: "Agent is done", type: "success" },
  error: { id: "error", header: "Agent reports an error", type: "error" },
} as const satisfies Partial<Record<ProgramState, unknown>>;

export const CODING_AGENT_NOTIFICATION_SOURCE: NotificationSourceContract = {
  id: CODING_AGENT_NOTIFICATION_SOURCE_ID,
  label: "Coding agents",
  events: [
    {
      id: NOTIFIED_STATES.blocked.id,
      label: NOTIFIED_STATES.blocked.header,
      description: "Notify when an agent waits for a permission, an answer or a login.",
    },
    {
      id: NOTIFIED_STATES.done.id,
      label: NOTIFIED_STATES.done.header,
      description: "Notify when an agent has finished and waits for you.",
    },
    {
      id: NOTIFIED_STATES.error.id,
      label: NOTIFIED_STATES.error.header,
      description: "Notify when an agent reports an error.",
    },
  ],
};
