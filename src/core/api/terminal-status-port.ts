import { TerminalId } from "@cogno/shared/domain";
import type { StatusIndicator } from "@cogno/shared/ui";
import { Observable } from "rxjs";

/** What a terminal's busy indicator shows, and how much it weighs against others. */
export type TerminalStatus = {
  readonly indicator: StatusIndicator;
  /** As registered: the higher, the more it needs the user. */
  readonly priority: number;
};

/**
 * Read counterpart of `TerminalAnimationPort`: what the busy indicator of each
 * terminal shows that has one, whoever registered it and whether or not a
 * pane here has the terminal.
 */
export abstract class TerminalStatusPort {
  abstract readonly statuses$: Observable<ReadonlyMap<TerminalId, TerminalStatus>>;
}
