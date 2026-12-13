import { TerminalId } from "@cogno/shared/domain";
import { Observable } from "rxjs";

export type TerminalActivityEvent = { terminalId: TerminalId; isBusy: boolean };
export type TerminalCwdChangeEvent = { terminalId: TerminalId; cwd: string };
/** `title` is none when the program cleared its title or ended. */
export type TerminalTitleChangeEvent = { terminalId: TerminalId; title: string | undefined };

export abstract class TerminalMonitorPort {
  abstract readonly activity$: Observable<TerminalActivityEvent>;
  abstract readonly terminated$: Observable<TerminalId>;
  abstract readonly cwdChanges$: Observable<TerminalCwdChangeEvent>;
  abstract getCwd(terminalId: TerminalId): string | undefined;
  /** The title the program running in the terminal set (OSC 0/2). */
  abstract readonly titleChanges$: Observable<TerminalTitleChangeEvent>;
  abstract getTitle(terminalId: TerminalId): string | undefined;
}
