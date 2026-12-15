import { Injectable } from "@angular/core";
import { invokeHost } from "./host-error";
import { RunQuestionKind } from "./run-questions";

type CommandRunnerExecuteResult = {
  stdout: string;
  stderr: string;
  exitCode: number;
  /** The process printed more than the result holds. */
  truncated: boolean;
};

/** A process to run without a terminal, for a session of this window. */
type CommandRunnerExecution = {
  /** The session it runs for: its host starts the process, on that machine. */
  readonly terminalId: string;
  readonly program: string;
  readonly args: readonly string[];
  /** The folder it runs in, as that machine's file system names it. */
  readonly cwd: string;
  /** Names the run to what its process asks (see `RunQuestions`). */
  readonly promptSession: string;
  /** The kinds of question the caller has somebody for; no other kind reaches the window. */
  readonly answers: ReadonlyArray<RunQuestionKind>;
  readonly timeoutMs?: number;
  /** Written to the process and closed. */
  readonly stdin?: string;
  /** How much of what the process prints is kept at most. */
  readonly maxOutputBytes?: number;
};

@Injectable({ providedIn: "root" })
export class CommandRunner {
  /** Runs it on the host of its session; a failure to do so is a `HostError`. */
  execute(execution: CommandRunnerExecution): Promise<CommandRunnerExecuteResult> {
    return invokeHost<CommandRunnerExecuteResult>("command_runner_execute", {
      ...execution,
      args: [...execution.args],
      answers: [...execution.answers],
    });
  }
}
