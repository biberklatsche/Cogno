import { TerminalId } from "@cogno/shared/domain";
import { Observable } from "rxjs";

/**
 * A machine whose shells Cogno can show, and how far the connection to it
 * is: one paired with this machine (ARCHITECTURE.md 2.7.3).
 */
export type RemoteHost = {
  /** What the machine is known by: panes and every call here name it by this. */
  readonly id: string;
  /** What the user calls it; free to change. */
  readonly name: string;
  readonly connection: "disconnected" | "connecting" | "connected" | "failed";
  /** Whether it shows its agents to this machine; only while `connected`, once it said so. */
  readonly agentsShared?: boolean;
  /** Why the connection failed; only while `failed`. */
  readonly failure?: RemoteHostFailure;
};

/** Why connecting to a machine failed. */
type RemoteHostFailure = {
  readonly message: string;
  /** Whether connecting again can help; when not, the machine is not paired any more. */
  readonly worthRetrying: boolean;
};

/** A shell that runs on a machine. */
export type RemoteShell = {
  readonly terminalId: TerminalId;
  /**
   * Where it sits in the Cogno it belongs to, as far as that Cogno said.
   * Told apart by their ids: names may be alike.
   */
  readonly workspace?: { readonly id: string; readonly name: string };
  readonly tab?: { readonly id: string; readonly title: string };
  readonly title?: string;
  readonly directory?: string;
  /** Whether this machine opened it there, or another paired one did. */
  readonly openedFrom?: "here" | "elsewhere";
  /**
   * Who shows it right now: nobody, the Cogno it belongs to, this window,
   * another window of this Cogno or yet another Cogno.
   */
  readonly shown: "nowhere" | "itsCogno" | "thisWindow" | "otherWindow" | "otherCogno";
  /** What the machine of the other Cogno is called, when it said; only `otherCogno`. */
  readonly shownBy?: string;
};

/** The shells a paired machine opened on this one. */
export type OpenedHere = { readonly machine: string; readonly shells: readonly RemoteShell[] };

/** What is known of the shells of a connected machine. */
export type HostShells =
  | { readonly status: "loading" }
  /** In the order of the Cogno they belong to. */
  | { readonly status: "loaded"; readonly shells: readonly RemoteShell[] }
  | { readonly status: "failed"; readonly reason: string };

/**
 * The machines whose shells Cogno can show - the ones paired with this
 * machine - and the shells that run on them. `host` is a machine's id.
 */
export abstract class RemoteShellsPort {
  /** The paired machines; again whenever one changes. */
  abstract readonly hosts$: Observable<readonly RemoteHost[]>;
  /** The shells of every connected machine, by its id; again whenever they change. */
  abstract readonly shells$: Observable<ReadonlyMap<string, HostShells>>;

  /** Calls the machine `name` from now on. Rejects with a text for the user. */
  abstract renameHost(host: string, name: string): Promise<void>;
  /**
   * Hangs up on a machine and removes the pairing with it, here and there.
   * Resolves with whether the other machine heard of it: one that was not
   * reached is refused the next time it connects, and can remove this
   * machine then.
   */
  abstract removeHost(host: string): Promise<boolean>;

  /** Settles once the connection stands; how it fails shows on `hosts$`. */
  abstract connect(host: string): Promise<void>;
  /** Hangs up. The machine's shells shown here close; they run on there. */
  abstract disconnect(host: string): Promise<void>;

  /**
   * Shows the shells in this window: those no pane here has, in a new tab
   * split as in the Cogno they belong to, taken from whoever shows them; with
   * none left, goes to the pane of the first.
   */
  abstract show(host: string, terminalIds: readonly TerminalId[]): Promise<void>;
  /**
   * What the profiles are called a shell may be opened by on `host`, its
   * default one first; none when it lets nobody. Rejects when not connected.
   */
  abstract profiles(host: string): Promise<readonly string[]>;
  /**
   * Opens a new shell on `host` in a new tab, by its profile of that name or
   * its default one; connects first. Rejects with a text for the user.
   */
  abstract open(host: string, profile?: string): Promise<void>;

  /** The shells paired machines opened on this one, by what those are called; read while subscribed. */
  abstract readonly openedHere$: Observable<readonly OpenedHere[]>;
  /** Shows a shell of `openedHere$` in this window. */
  abstract showOpenedHere(terminalId: TerminalId): Promise<void>;
  /** Ends a shell of `openedHere$`. */
  abstract endOpenedHere(terminalId: TerminalId): Promise<void>;

  /** Ends the shell, whoever shows it. A shell that ended already is no failure. */
  abstract end(host: string, terminalId: TerminalId): Promise<void>;
}
