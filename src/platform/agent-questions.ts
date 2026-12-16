import { Injectable } from "@angular/core";
import { invoke } from "@tauri-apps/api/core";
import { UnlistenFn } from "@tauri-apps/api/event";
import { listenInThisWindow } from "./window-events";

/** What `cogno mcp` asks this window. */
export type AgentQuestion = {
  readonly requestId: string;
  /** The terminal the agent runs in; not every agent says it. */
  readonly terminalId?: string;
  readonly request: unknown;
};

/**
 * The questions a coding agent asks through `cogno mcp` and that only this
 * window can answer: what is open here, the settings. The backend sends each
 * to the window that shows the agent's terminal, or to the one last used, and
 * waits for the answer.
 */
@Injectable({ providedIn: "root" })
export class AgentQuestions {
  register(listener: (question: AgentQuestion) => void): Promise<UnlistenFn> {
    return listenInThisWindow<AgentQuestion>("agent-question", listener);
  }

  answer(requestId: string, answer: unknown): Promise<boolean> {
    return invoke<boolean>("agent_question_answer", { requestId, answer });
  }
}
