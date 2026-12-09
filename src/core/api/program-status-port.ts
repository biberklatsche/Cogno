import type { ProgramRecord, TerminalId } from "@cogno/shared/domain";
import { Observable } from "rxjs";

/** What the programs in one terminal report, all of it. */
export type TerminalProgramStatus = {
  readonly terminalId: TerminalId;
  /** By id, the root first; never empty. */
  readonly records: ReadonlyArray<ProgramRecord>;
  /**
   * Whether the program that reported still runs: what it finished or failed
   * at outlives it.
   */
  readonly running: boolean;
  /**
   * It is shown, but nobody is to be notified of it here: it says how things
   * stand, not what just happened, or another window notifies of it.
   */
  readonly quiet: boolean;
};

/**
 * What the programs in the terminals report about themselves (Program Status
 * Protocol, OSC 7501; ARCHITECTURE.md 2.7.1): a fact about each terminal,
 * whatever program reported it, also of terminals no pane here has. Core
 * shows none of it; a feature that does reads it here.
 */
export abstract class ProgramStatusPort {
  /** Every terminal a program reports in, each time with all of them. */
  abstract readonly statuses$: Observable<ReadonlyMap<TerminalId, TerminalProgramStatus>>;
  /**
   * Lets paired machines follow what the programs here report, or no more.
   * The last said holds; the host enforces it.
   */
  abstract share(on: boolean): Promise<void>;
}
