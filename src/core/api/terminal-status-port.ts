import { TerminalId } from "@cogno/shared/domain";
import type { StatusIndicator } from "@cogno/shared/ui";
import { Observable } from "rxjs";

/**
 * Read counterpart of `TerminalAnimationPort`: what the busy indicator of each
 * terminal shows that has one, whoever registered it and whether or not a
 * pane here has the terminal.
 */
export abstract class TerminalStatusPort {
  abstract readonly indicators$: Observable<ReadonlyMap<TerminalId, StatusIndicator>>;
}
