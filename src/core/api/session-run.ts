import { CommandRunnerResultContract, ProcessAnswers } from "@cogno/core/api/command-runner-port";

/** A command a feature asks to run on the session it is bound to. */
export interface SessionRunRequest {
  readonly executable: string;
  readonly args?: ReadonlyArray<string>;
  /**
   * The context revision the caller planned against. If the session has moved
   * on (a nested shell opened or closed) the run is rejected, so a command is
   * never run in a context the caller did not mean.
   */
  readonly contextRevision: number;
  /** Idle time without output or an open prompt, after which the process is ended. */
  readonly timeoutMs?: number;
  /** Written to the process as its standard input, then closed. */
  readonly stdin?: string;
  /**
   * How much of what the process prints the result holds at most. More is
   * left out where the process runs, and the result says `truncated`.
   * Without it the result still ends where a reply does.
   */
  readonly maxOutputBytes?: number;
  /**
   * Who answers what the process asks without a terminal (a passphrase, a
   * host key, credentials). A part left out falls back to the workbench: a
   * prompt gets a plain dialog that knows nothing about the process.
   */
  readonly answers?: ProcessAnswers;
}

export type SessionRunRejection =
  /** The identity is not the session bound right now, or it is gone. */
  | "unbound"
  /** The session's context moved since the caller planned against it. */
  | "stale-context"
  /** The session is in a foreign/unauthenticated context (e.g. ssh). */
  | "unknown-context"
  /**
   * No host runs anything for the session: its shell ended, another Cogno
   * took it over or the connection to its machine is gone. Says nothing
   * about the program that was to run.
   */
  | "unreachable"
  /** The shell is still starting and has not told its directory yet; ask again on its cwd report. */
  | "starting";

export type SessionRunResult =
  | { readonly status: "ran"; readonly result: CommandRunnerResultContract }
  | { readonly status: "rejected"; readonly reason: SessionRunRejection };

type SessionInsertRejection =
  | SessionRunRejection
  /** The shell is not at its prompt: a command or a full-screen program would get the text. */
  | "busy";

/** `insertInput` put the text on the line, or refused like `run` - or because the shell is busy. */
export type SessionInsertResult =
  | { readonly status: "inserted" }
  | { readonly status: "rejected"; readonly reason: SessionInsertRejection };
