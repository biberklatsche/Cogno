import { TerminalIpcPort } from "@cogno/core/api/terminal-ipc-port";
import type { TerminalIpcMessage } from "@cogno/shared/domain";
import { filter, map, Observable } from "rxjs";
import { AgentStatus } from "../../agent-status";
import { AgentHookEvent, AgentSessionEvent } from "../../ports";
import { CODING_AGENT_HOOK_COMMAND } from "./hook-command";

/** One hook as it arrived, before the adapter reads the payload. */
export type HookMessage = {
  readonly hookEvent: string;
  /** The terminal from the hook's environment, when it had one. */
  readonly terminalId?: string;
  readonly sentAt: number;
  /** Played back by the host when this Cogno began to show the terminal. */
  readonly replayed?: boolean;
  /** The paired machine the agent runs on; none for this one. */
  readonly host?: string;
  /** Another window notifies of it. */
  readonly silent?: boolean;
  readonly payload: unknown;
};

/** The fourth argument of a hook message that the host played back. */
const REPLAYED = "replayed";

/** What the adapter reads from a payload about the session it belongs to. */
export type HookSession = {
  readonly sessionId?: string;
  readonly cwd?: string;
};

/**
 * How an adapter turns a hook into a session event: the status each hooked
 * event stands for (a hook on an event not listed is not Cogno's and is
 * dropped), what the payload says about the agent, and which session it
 * belongs to. A payload that names no session falls back to the terminal; a
 * hook with neither is dropped, as nothing could be shown for it.
 */
export type HookReading = {
  readonly hookEvents: ReadonlyArray<{ readonly eventName: string; readonly status: AgentStatus }>;
  /** What the hook says; undefined when it says nothing about the agent (a subagent's inner events, say). */
  readonly interpret: (
    hookEvent: string,
    status: AgentStatus,
    payload: unknown,
  ) => AgentHookEvent | undefined;
  readonly sessionOf: (payload: unknown) => HookSession;
};

/**
 * One adapter's hooks, read as session events. They arrive from the host of
 * the machine the agent runs on, as `[provider, sentAt, event, replayed?]`.
 */
export function hookSessionEvents$(
  ipc: TerminalIpcPort,
  providerId: string,
  reading: HookReading,
): Observable<AgentSessionEvent> {
  return ipc.messages$.pipe(
    filter((m) => m.command === CODING_AGENT_HOOK_COMMAND && m.args?.[0] === providerId),
    map((m) => toSessionEvent(hookMessageOf(m), reading)),
    filter((event): event is AgentSessionEvent => event !== undefined),
  );
}

function hookMessageOf({
  args,
  terminalId,
  payload,
  host,
  notify,
}: TerminalIpcMessage): HookMessage {
  const [, sentAt, hookEvent = "", replayed] = args ?? [];
  return {
    hookEvent,
    sentAt: Number(sentAt) || 0,
    payload,
    ...(terminalId ? { terminalId } : {}),
    ...(replayed === REPLAYED ? { replayed: true } : {}),
    ...(host ? { host } : {}),
    ...(notify === false ? { silent: true } : {}),
  };
}

export function toSessionEvent(
  message: HookMessage,
  reading: HookReading,
): AgentSessionEvent | undefined {
  const status = reading.hookEvents.find(
    ({ eventName }) => eventName === message.hookEvent,
  )?.status;
  if (!status) return undefined;
  const session = reading.sessionOf(message.payload);
  const sessionId =
    session.sessionId ?? (message.terminalId ? `terminal:${message.terminalId}` : undefined);
  if (!sessionId) return undefined;
  const event = reading.interpret(message.hookEvent, status, message.payload);
  if (!event) return undefined;
  return {
    sessionId,
    ...(message.terminalId ? { terminalId: message.terminalId } : {}),
    ...(session.cwd ? { cwd: session.cwd } : {}),
    sentAt: message.sentAt,
    ...(message.replayed ? { replayed: true } : {}),
    ...(message.host ? { host: message.host } : {}),
    ...(message.silent ? { silent: true } : {}),
    event,
  };
}
