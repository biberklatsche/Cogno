import { Observable } from "rxjs";

/** A machine in the local network that has pairing open too. */
export type NearbyMachine = {
  /** What `pair` takes. */
  readonly id: string;
  readonly name: string;
};

/** What there is to see of pairing on this machine. */
export type PairingState =
  | {
      readonly available: true;
      /**
       * What the user gives to someone in another network to pair with this
       * machine; none when only the local network is reached.
       */
      readonly invitation?: string;
      /**
       * When pairing closes by itself (epoch ms); none while it is closed.
       * While open, this machine is seen nearby and takes requests to pair.
       */
      readonly openUntil?: number;
      /** The machines nearby to pair with; none unless pairing is open here. */
      readonly nearby: readonly NearbyMachine[];
    }
  | {
      readonly available: false;
      /** Why pairing does not work here, in words for the user. */
      readonly reason: string;
    };

/** The number the other machine is to have too, and what the user says to it. */
export type PairingCheck = {
  readonly check: string;
  /**
   * What is allowed: with a server this machine opens shells there and never
   * the other way, else both do. A server does not show the number, it is
   * typed in there.
   */
  readonly isServer: boolean;
  /** What the other machine is called: as it calls itself. */
  readonly name: string;
  /** Whether the other machine shows the same number, or took it. */
  answer(same: boolean): void;
};

/** Another machine asks to pair with this one: what the user is asked. */
export type PairingRequest = {
  /** The same for both questions of one pairing. */
  readonly id: number;
  /** What the other machine is called: as it calls itself. */
  readonly name: string;
  /**
   * The number both machines show. None for the first question: whether the
   * pairing goes on at all - no number is made before.
   */
  readonly check?: string;
  /** Whether it goes on, then whether the other machine shows the same number. */
  answer(confirmed: boolean): void;
};

/**
 * Pairing this machine with others (ARCHITECTURE.md 2.7.3): opening pairing,
 * so two machines of one network see each other, asking one to pair - one
 * seen nearby, or one in another network by its invitation - and being asked
 * by one. The paired machines themselves are remotes (`RemoteShellsPort`).
 * Failures reject with a `HostError` whose code says why (`pairingDeclined`, `pairingBusy`,
 * `pairingUnreachable`, `pairingOff`) and whose message is for the user.
 */
export abstract class PairingPort {
  /** What there is to see of pairing; the current state first. */
  abstract readonly state$: Observable<PairingState>;

  /**
   * What other machines ask this one, as they ask: first whether the pairing
   * goes on, then, under the same id, whether the number is the same.
   */
  abstract readonly requests$: Observable<PairingRequest>;
  /** The request `id` is over: answered, given up there or timed out. */
  abstract readonly requestEnded$: Observable<number>;

  /**
   * The Remote feature is on: this machine is reachable for the machines it
   * is paired with, in other networks through `relay`, with none only in the
   * local network. Paired with none, it announces nothing and connects
   * nowhere until pairing is opened. Called again with another relay, the
   * endpoint starts again with it. A failure shows on `state$`.
   */
  abstract enable(relay: string | null): Promise<void>;
  /** The Remote feature is off: nothing is reachable any more. */
  abstract disable(): Promise<void>;

  /**
   * Opens or closes pairing; opened, it closes by itself after five minutes.
   * While open, this machine is seen nearby and takes requests. With no
   * machine paired, opening is what makes it reachable at all, and only for
   * as long: whoever opens it then has asked the user first.
   */
  abstract setOpen(open: boolean): Promise<void>;

  /**
   * Asks the machine with `id` to pair: one nearby, or one whose invitation
   * the user was given. `onCheck` gets the number
   * both machines show; the user says there whether they are the same.
   * Resolves, once both users confirmed, with the name the machine is a
   * remote under.
   */
  abstract pair(id: string, onCheck: (check: PairingCheck) => void): Promise<string>;
}
