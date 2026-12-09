import { DestroyRef, Injectable } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import {
  PairingCheck,
  PairingPort,
  PairingRequest,
  PairingState,
} from "@cogno/core/api/pairing-port";
import { ConfigService } from "@cogno/core/infrastructure/config/config.service";
import { Config } from "@cogno/core/infrastructure/config/models/config";
import { NO_RELAY } from "@cogno/core/infrastructure/config/models/remote-config";
import { PairedMachineContract, Pairing, PairingStateContract, toHostError } from "@cogno/platform";
import {
  BehaviorSubject,
  combineLatest,
  distinctUntilChanged,
  filter,
  map,
  Observable,
  Subject,
  skip,
} from "rxjs";

/** What pairing said when it was asked last, or why it could not say. */
type Read = { readonly state: PairingStateContract } | { readonly failure: string };

function toState(read: Read, enableFailure: string | undefined): PairingState {
  if ("failure" in read) return { available: false, reason: read.failure };
  if (enableFailure !== undefined) return { available: false, reason: enableFailure };
  const { closesInMs, nearby, invitation } = read.state;
  return {
    available: true,
    ...(closesInMs !== null && { openUntil: Date.now() + closesInMs }),
    nearby,
    invitation: invitation ?? undefined,
  };
}

/**
 * Pairing on this machine, as the workbench knows it: read again whenever
 * the app says it changed. The paired machines are the remotes.
 */
@Injectable({ providedIn: "root" })
export class PairingService extends PairingPort {
  private readonly read = new BehaviorSubject<Read | undefined>(undefined);
  private readonly enableFailure = new BehaviorSubject<string | undefined>(undefined);
  private readonly enabled = new BehaviorSubject(false);
  /** The newest question; an answer to an older one is no news. */
  private reads = 0;
  private readonly requests = new Subject<PairingRequest>();
  private readonly requestEnded = new Subject<number>();

  readonly state$: Observable<PairingState>;
  readonly requests$: Observable<PairingRequest> = this.requests.asObservable();
  readonly requestEnded$: Observable<number> = this.requestEnded.asObservable();
  /** Whether the app was told the Remote feature is on: paired machines can be connected to. */
  readonly enabled$: Observable<boolean> = this.enabled.asObservable();
  /** The paired machines; none until they are known. */
  readonly machines$: Observable<readonly PairedMachineContract[]>;

  constructor(
    private readonly pairing: Pairing,
    private readonly configService: ConfigService,
    destroyRef: DestroyRef,
  ) {
    super();
    this.state$ = combineLatest([
      this.read.pipe(filter((read): read is Read => read !== undefined)),
      this.enableFailure,
    ]).pipe(map(([read, enableFailure]) => toState(read, enableFailure)));
    this.machines$ = this.read.pipe(map(machinesOf));
    const asked = (id: number, name: string, check?: string) =>
      this.requests.next({ id, name, check, answer: (confirmed) => this.answer(id, confirmed) });
    for (const listening of [
      pairing.onChanged(() => void this.readState()),
      pairing.onAsked(({ id, name }) => asked(id, name)),
      pairing.onRequest(({ id, name, check }) => asked(id, name, check)),
      pairing.onRequestEnded((id) => this.requestEnded.next(id)),
    ]) {
      void listening.then((unlisten) => destroyRef.onDestroy(unlisten));
    }
    void this.readState();
    // Another relay: the app starts the endpoint again with it, once,
    // however many windows ask.
    this.configService.config$
      .pipe(map(relayOf), distinctUntilChanged(), skip(1), takeUntilDestroyed(destroyRef))
      .subscribe(() => {
        if (this.enabled.value) void this.enable();
      });
  }

  /** The paired machines, as far as they are known. */
  get machines(): readonly PairedMachineContract[] {
    return machinesOf(this.read.value);
  }

  /** What to call the machine `id` towards the user: its name, as far as it is known. */
  labelOf(id: string): string {
    const paired = this.machines.find((machine) => machine.endpointId === id);
    return paired?.name ?? "the other machine";
  }

  async enable(): Promise<void> {
    try {
      await this.pairing.enable(relayOf(this.configService.config));
      this.enableFailure.next(undefined);
      this.enabled.next(true);
    } catch (error) {
      this.enableFailure.next(toHostError(error).message);
    }
  }

  async disable(): Promise<void> {
    this.enabled.next(false);
    this.enableFailure.next(undefined);
    await this.pairing.disable();
  }

  setOpen(open: boolean): Promise<void> {
    return this.pairing.setOpen(open);
  }

  async pair(id: string, onCheck: (check: PairingCheck) => void): Promise<string> {
    const paired = await this.pairing.pair(id, (request) =>
      onCheck({
        check: request.check,
        name: request.name,
        answer: (same) => this.answer(request.id, same),
      }),
    );
    return paired.name;
  }

  private answer(id: number, confirmed: boolean): void {
    // Over already (given up there, timed out): nobody waits for the answer,
    // and that it ended is told by itself.
    void this.pairing.answer(id, confirmed).catch(() => undefined);
  }

  private async readState(): Promise<void> {
    const question = ++this.reads;
    let read: Read;
    try {
      read = { state: await this.pairing.state() };
    } catch (error) {
      read = { failure: toHostError(error).message };
    }
    if (question === this.reads) this.read.next(read);
  }
}

/** The relay the config names; none when it is switched off. */
function relayOf(config: Config): string | null {
  const relay = config.remote?.relay;
  return relay === undefined || relay === NO_RELAY ? null : relay;
}

function machinesOf(read: Read | undefined): readonly PairedMachineContract[] {
  return read && "state" in read ? read.state.machines : [];
}
