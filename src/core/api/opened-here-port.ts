import { TerminalId } from "@cogno/shared/domain";
import { Observable } from "rxjs";
import { RemoteShell } from "./remote-shells-port";

/** The shells a paired machine opened on this one. */
export type OpenedHere = { readonly machine: string; readonly shells: readonly RemoteShell[] };

/**
 * The shells paired machines opened on this one (ARCHITECTURE.md 2.7.2):
 * they belong to that machine, and its Cogno shows them. `shown` of each
 * says it from the side of this window, as for a shell of another machine.
 */
export abstract class OpenedHerePort {
  /** By what the machines are called; read while subscribed. */
  abstract readonly openedHere$: Observable<readonly OpenedHere[]>;
  /** Shows the shell in this window, taken from whoever shows it. */
  abstract show(terminalId: TerminalId): Promise<void>;
  /** Ends the shell, whoever shows it. A shell that ended already is no failure. */
  abstract end(terminalId: TerminalId): Promise<void>;
}
