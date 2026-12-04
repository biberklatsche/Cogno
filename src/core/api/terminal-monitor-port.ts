import { TerminalId } from "@cogno/shared/domain";
import { Observable } from "rxjs";

export type TerminalActivityEvent = { terminalId: TerminalId; isBusy: boolean };
export type TerminalCwdChangeEvent = { terminalId: TerminalId; cwd: string };

export abstract class TerminalMonitorPort {
  abstract readonly activity$: Observable<TerminalActivityEvent>;
  abstract readonly terminated$: Observable<TerminalId>;
  /**
   * The program in a terminal's foreground that said something through a
   * hook is gone - its shell is back at its prompt -, as the terminal's
   * machine says; also of terminals no pane here has.
   */
  abstract readonly programGone$: Observable<TerminalId>;
  abstract readonly cwdChanges$: Observable<TerminalCwdChangeEvent>;
  abstract isTerminalActive(terminalId: TerminalId): boolean;
  /** Whether a pane in this window has the terminal. */
  abstract hasPane(terminalId: TerminalId): boolean;
  abstract getCwd(terminalId: TerminalId): string | undefined;
}
