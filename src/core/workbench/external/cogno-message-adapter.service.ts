import { DestroyRef, Injectable } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import { RemoteTerminals } from "@cogno/core/workbench/hosts/remote-terminals.service";
import { CognoMessageListener } from "@cogno/platform/cogno-message";
import { Hosts } from "@cogno/platform/hosts";
import { TerminalIpcMessage } from "@cogno/shared/domain";
import { CognoMessageDispatcher } from "./cogno-message-dispatcher.service";

type RemoteMessage = TerminalIpcMessage & { readonly host: string };
type HeldMessage = { readonly message: RemoteMessage; readings: number };

/** How many messages wait at most for what their machines say. */
const MOST_HELD = 500;

/**
 * Hands what processes say to Cogno - a coding agent's hooks, through the
 * host of the machine they run on - to the dispatcher.
 *
 * A message of another machine is passed on once the shells of that machine
 * are known, and only about those: no machine speaks for the terminals of
 * another, nor for this one's. One about a shell that is not known yet waits
 * for the next reading.
 */
@Injectable({
  providedIn: "root",
})
export class CognoMessageAdapterService {
  private held: HeldMessage[] = [];

  constructor(
    cognoMessages: CognoMessageListener,
    private readonly dispatcher: CognoMessageDispatcher,
    private readonly remoteTerminals: RemoteTerminals,
    private readonly gridList: GridListService,
    hosts: Hosts,
    ref: DestroyRef,
  ) {
    remoteTerminals.sessions$.pipe(takeUntilDestroyed(ref)).subscribe(() => this.passOnHeld());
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
      this.dispatcher.dispatch(message);
      return;
    }
    const waits = this.held.some(
      ({ message: other }) =>
        other.host === message.host && other.terminalId === message.terminalId,
    );
    if (!waits && this.isKnown(message)) {
      this.passOn(message);
      return;
    }
    this.held.push({ message, readings: 0 });
    if (this.held.length > MOST_HELD) this.held.shift();
  }

  private passOnHeld(): void {
    const held = this.held;
    this.held = [];
    for (const { message, readings } of held) {
      const read = this.remoteTerminals.knows(message.host);
      if (read === undefined) continue;
      if (this.isKnown(message)) this.passOn(message);
      // One reading may have crossed the message.
      else if (!read || readings < 1) {
        this.held.push({ message, readings: read ? readings + 1 : readings });
      }
    }
  }

  private isKnown({ host, terminalId }: RemoteMessage): boolean {
    if (!this.remoteTerminals.knows(host)) return false;
    return !terminalId || this.remoteTerminals.sessionOf(host, terminalId) !== undefined;
  }

  private passOn(message: RemoteMessage): void {
    const { host, terminalId } = message;
    const openHere = terminalId && this.gridList.findTabIdByTerminalId(terminalId) !== undefined;
    if (openHere && this.gridList.findHostByTerminalId(terminalId) !== host) return;
    this.dispatcher.dispatch(message);
  }
}

function isRemote(message: TerminalIpcMessage): message is RemoteMessage {
  return typeof message.host === "string";
}
