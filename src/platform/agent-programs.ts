import { Injectable } from "@angular/core";
import { invoke } from "@tauri-apps/api/core";

/** How a run of a coding agent's own command line ended. */
export type AgentProgramRun = {
  /** The program is in the PATH a terminal started now would get. */
  readonly found: boolean;
  /** Absent when it was not found, did not start or took too long. */
  readonly exitCode: number | null;
};

/**
 * A coding agent's own command line, run for the Coding Agents panel
 * (`claude mcp add ...`). Only the exit code comes back: what an agent
 * prints changes between its versions.
 */
@Injectable({ providedIn: "root" })
export class AgentPrograms {
  run(program: string, args: ReadonlyArray<string>): Promise<AgentProgramRun> {
    return invoke<AgentProgramRun>("run_agent_program", {
      program,
      args: [...args],
    });
  }

  /** What an agent runs to start `cogno mcp`: the same path across updates of Cogno. */
  starterPath(): Promise<string> {
    return invoke<string>("cogno_starter_path");
  }
}
