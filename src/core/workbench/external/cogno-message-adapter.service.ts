import { DestroyRef, Injectable } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import { RemoteTerminals } from "@cogno/core/workbench/hosts/remote-terminals.service";
import { KnownSessions } from "@cogno/core/workbench/hosts/sessions-reading";
import { CognoMessageListener } from "@cogno/platform/cogno-message";
import { Hosts } from "@cogno/platform/hosts";
import { TerminalIpcMessage } from "@cogno/shared/domain";
import { CognoMessageDispatcher } from "./cogno-message-dispatcher.service";

type RemoteMessage = TerminalIpcMessage & { readonly host: string };
type HeldMessage = {
  readonly message: RemoteMessage;
  /** The reading of its machine that did not know the shell yet. */
  missedBy?: KnownSessions;
};

/** How many messages wait at most for what their machines say. */
const MOST_HELD = 500;

/**
 * Hands what processes say to Cogno - a coding agent's hooks, through the
 * host of the machine they run on - to the dispatcher. Of this machine the
 * app sends a window only what is of its panes; of another all windows hear.
 *
 * A message of another machine is passed on once the shells of that machine
 * are known, and only about those: no machine speaks for the terminals of
 * another, nor for this one's. One about a shell that is not known yet waits
 * for the next reading of that machine.
 */
@Injectable({
  providedIn: "root",
})
export class CognoMessageAdapterService {
  private held: HeldMessage[] = [];
  /** What was known of the connected machines. */
  private known: ReadonlyMap<string, KnownSessions> = new Map();

  constructor(
    cognoMessages: CognoMessageListener,
    private readonly dispatcher: CognoMessageDispatcher,
    private readonly remoteTerminals: RemoteTerminals,
    private readonly gridList: GridListService,
    hosts: Hosts,
    ref: DestroyRef,
  ) {
    remoteTerminals.sessions$.pipe(takeUntilDestroyed(ref)).subscribe((known) => {
      this.onSessions(known);
    });
    cognoMessages
      .register((message) => this.take(message))
      .then((unlisten) => {
        ref.onDestroy(() => unlisten());
        // What was said before this window listened.
        return hosts.keptHooks();
      })
      .then((kept) => {
        for (const message of kept ?? []) this.take(message);
      })
      .catch(() => undefined);
  }

  private take(message: TerminalIpcMessage): void {
    // Of this machine the app sends only what is of this window.
    if (!isRemote(message)) {
      this.dispatcher.dispatch(message);
      return;
    }
    const waits = this.held.some(
      ({ message: other }) =>
        other.host === message.host && other.terminalId === message.terminalId,
    );
    const held = waits ? { message } : this.tryToPassOn({ message });
    if (!held) return;
    this.held.push(held);
    if (this.held.length > MOST_HELD) this.held.shift();
  }

  private onSessions(known: ReadonlyMap<string, KnownSessions>): void {
    const before = this.known;
    this.known = known;
    const gone = (host: string) => before.has(host) && !known.has(host);
    // Only what is said of a machine read anew may go on now.
    const readAnew = (host: string) => before.get(host) !== known.get(host);
    this.held = this.held.flatMap((held) => {
      const { host } = held.message;
      if (gone(host)) return [];
      return readAnew(host) ? (this.tryToPassOn(held) ?? []) : [held];
    });
  }

  /** Passes the message on or drops it; what is left has to wait. */
  private tryToPassOn(held: HeldMessage): HeldMessage | undefined {
    const { message, missedBy } = held;
    const known = this.remoteTerminals.known(message.host);
    if (known?.status !== "loaded") return held;
    const { host, terminalId } = message;
    if (terminalId && !this.remoteTerminals.sessionOf(host, terminalId)) {
      // One reading may have crossed the message; the next one knows.
      return missedBy === undefined || missedBy === known
        ? { message, missedBy: known }
        : undefined;
    }
    this.passOn(message);
    return undefined;
  }

  /** Passes on what a machine says, unless of a terminal open here as one of another. */
  private passOn(message: RemoteMessage): void {
    const openAs = message.terminalId ? this.openAs(message.terminalId) : null;
    if (openAs === null || openAs === message.host) this.dispatcher.dispatch(message);
  }

  /** The machine a pane here has the terminal as; null when no pane has it. */
  private openAs(terminalId: string): string | undefined | null {
    if (this.gridList.findTabIdByTerminalId(terminalId) === undefined) return null;
    return this.gridList.findHostByTerminalId(terminalId);
  }
}

function isRemote(message: TerminalIpcMessage): message is RemoteMessage {
  return typeof message.host === "string";
}
