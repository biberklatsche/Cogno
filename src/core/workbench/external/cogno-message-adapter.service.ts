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
 * host of the machine they run on - to the dispatcher, as far as it is about
 * this window's terminals: of a terminal no window shows all windows hear.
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
  /** The machines that were connected. */
  private hosts: ReadonlySet<string> = new Set();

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
        return hosts.replayHooks();
      })
      .catch(() => undefined);
  }

  private take(message: TerminalIpcMessage): void {
    if (!isRemote(message)) {
      if (!message.terminalId || this.isOpenHere(message.terminalId, undefined)) {
        this.dispatcher.dispatch(message);
      }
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
    const gone = [...this.hosts].filter((host) => !known.has(host));
    this.hosts = new Set(known.keys());
    const held = this.held.filter(({ message }) => !gone.includes(message.host));
    this.held = held.flatMap((message) => this.tryToPassOn(message) ?? []);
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
    if (!this.isAnothers(terminalId, host)) this.dispatcher.dispatch(message);
    return undefined;
  }

  /** Whether a pane here has the terminal, but as one of another machine than `host`. */
  private isAnothers(terminalId: string | undefined, host: string): boolean {
    if (!terminalId || this.gridList.findTabIdByTerminalId(terminalId) === undefined) return false;
    return this.gridList.findHostByTerminalId(terminalId) !== host;
  }

  /** Whether a pane here has the terminal, as one of `host`. */
  private isOpenHere(terminalId: string, host: string | undefined): boolean {
    return (
      this.gridList.findTabIdByTerminalId(terminalId) !== undefined &&
      this.gridList.findHostByTerminalId(terminalId) === host
    );
  }
}

function isRemote(message: TerminalIpcMessage): message is RemoteMessage {
  return typeof message.host === "string";
}
