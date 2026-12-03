import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  EventEmitter,
  Output,
  signal,
} from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { NotificationCenterPort } from "@cogno/core/api/notification-center-port";
import {
  NearbyMachine,
  PairingCheck,
  PairingPort,
  PairingState,
} from "@cogno/core/api/pairing-port";
import { ClipboardAccess, isHostError } from "@cogno/platform";
import { TooltipDirective } from "@cogno/shared/ui";

/**
 * How far pairing is: choosing a machine, comparing the number, waiting for
 * the other, done. `name` is what the other machine is called, once known:
 * one that was invited says it only when it is asked.
 */
type PairStep =
  | { readonly step: "choosing" }
  | { readonly step: "asking"; readonly name?: string }
  | { readonly step: "comparing"; readonly name?: string; readonly check: PairingCheck }
  | { readonly step: "confirmed"; readonly name?: string }
  | { readonly step: "paired"; readonly name: string };

/** What the user asked a machine to pair by. */
type AskedBy = "nearby" | "invitation";

/** How long "Copied" stands on the button. */
const COPIED_SHOWN_FOR_MS = 2000;

/** Why pairing did not work, in words for the user. */
function failureText(error: unknown): string {
  if (isHostError(error, "pairingDeclined")) {
    return "Not paired: it was not confirmed on both machines. Pairing has to be open there too.";
  }
  return error instanceof Error ? error.message : String(error);
}

/**
 * Pairs this machine with another one. Pairing is open while this is shown:
 * this machine is seen by the others nearby that have it open, and sees
 * them. The user picks one - or, for a machine in another network, pastes
 * the invitation that one shows - compares the number both show, and
 * confirms it on both.
 */
@Component({
  selector: "app-remote-pair-form",
  standalone: true,
  imports: [TooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="pair-form">
      @switch (view()) {
        @case ("unavailable") {
          <div class="failure">{{ unavailable() }}</div>
        }
        @case ("paired") {
          <div class="status">Paired with {{ machineName() }}.</div>
          <div class="form-actions">
            <button type="button" class="button" (click)="closed.emit()">Done</button>
          </div>
        }
        @case ("comparing") {
          <div class="status">Does {{ machineName() }} show this number?</div>
          <div class="check">{{ check() }}</div>
          <div class="form-actions">
            <button type="button" class="button" (click)="answer(false)">No</button>
            <button type="button" class="button" (click)="answer(true)">They match</button>
          </div>
        }
        @case ("confirmed") {
          <div class="status">Confirm the number on {{ machineName() }} too…</div>
        }
        @case ("asking") {
          <div class="status">Asking {{ machineName() }}… Continue there.</div>
        }
        @default {
          @if (open()) {
            <!-- A note, not an action: on for as long as this is shown. -->
            <div class="hint">
              Pairing is on until you leave this page. The other machine needs it on too.
            </div>
          }

          <section class="group">
            <div class="section-title">Same network</div>
            <div class="hint">Machines show up here by themselves. No invitation needed.</div>
            <div class="group-body">
              @for (machine of nearby(); track machine.id) {
                <div class="line">
                  <span class="name">{{ machine.name }}</span>
                  <button type="button" class="button" (click)="pair(machine)">Pair</button>
                </div>
              } @empty {
                <!-- Still looking: a machine that is found stands here instead. -->
                <div class="searching">
                  <span class="pulse" aria-hidden="true"></span>
                  Looking for machines…
                </div>
              }
              <div class="failure">{{ nearbyError() }}</div>
            </div>
          </section>

          @if (invitation(); as invitation) {
            <section class="group">
              <div class="section-title">Different network</div>
              <div class="hint">One machine sends its invitation, the other enters it.</div>
              <div class="group-body">
                <div class="field-label">Send this machine's invitation</div>
                <div class="line">
                  <span class="name invitation" [appTooltip]="invitation">{{ invitation }}</span>
                  <button type="button" class="button" (click)="copyInvitation()">
                    {{ copied() ? "Copied ✓" : "Copy" }}
                  </button>
                </div>
                <div class="field-label next">Or enter the other machine's invitation</div>
                <form class="line" (submit)="pairByInvitation($event)">
                  <input
                    type="text"
                    spellcheck="false"
                    autocomplete="off"
                    placeholder="Paste invitation"
                    [value]="pasted()"
                    (input)="setPasted($event)"
                  />
                  <button type="submit" class="button" [disabled]="pasted().trim() === ''">
                    Pair
                  </button>
                </form>
                <div class="failure">{{ invitationError() }}</div>
              </div>
            </section>
          }
        }
      }
    </section>
  `,
  styles: `
    .pair-form {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    /* One way to reach the other machine: a line parts it from what is above. */
    .group {
      display: flex;
      flex-direction: column;
      gap: 6px;
      margin-top: 20px;
      padding-top: 20px;
      border-top: 1px solid color-mix(in srgb, var(--foreground-color) 12%, transparent);
    }

    /* What the group offers stands in from what it says. */
    .group-body {
      display: flex;
      flex-direction: column;
      gap: 6px;
      padding: 6px 0 0 12px;
    }

    .field-label {
      font-size: 0.9rem;
    }

    /* The second of two: space parts it from the first. */
    .field-label.next {
      margin-top: 12px;
    }

    /* A state, not a title: muted, until a machine stands in its place. */
    .searching {
      display: flex;
      align-items: center;
      gap: 8px;
      font-size: 0.85rem;
      color: color-mix(in srgb, var(--foreground-color) 55%, transparent);
    }

    /* In the colour of the text it stands before: a ring goes out from it. */
    .pulse {
      flex: none;
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: currentColor;
      margin: 0 4px;
      animation: pulse 1.4s ease-out infinite;
    }

    @keyframes pulse {
      from {
        box-shadow: 0 0 0 0 var(--foreground-color);
      }
      to {
        box-shadow: 0 0 0 8px transparent;
      }
    }

    .section-title {
      font-size: 0.75rem;
      font-weight: 600;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      opacity: 0.6;
    }

    /* Every button is as wide as the next, so the lines end in one column. */
    .button {
      flex: none;
      min-width: 4.5rem;
    }

    /* Still to be read as the button it becomes once something is entered. */
    .button:disabled {
      opacity: 0.55;
    }

    .hint {
      font-size: 0.85rem;
      opacity: 0.7;
    }

    .line {
      display: flex;
      align-items: center;
      gap: 8px;
    }

    .name {
      flex: 1;
      min-width: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    /* Read only: a tinted surface without a frame, so it is no field to type in. */
    .invitation {
      font-family: var(--terminal-font-family, monospace);
      font-size: 0.85rem;
      color: color-mix(in srgb, var(--foreground-color) 75%, transparent);
      background: color-mix(in srgb, var(--foreground-color) 7%, transparent);
      border: 1px solid transparent;
      border-radius: var(--button-border-radius);
      padding: 0.3rem 0.4rem;
      user-select: all;
    }

    input {
      flex: 1;
      min-width: 0;
      background: var(--background-color);
      color: var(--foreground-color);
      border: 1px solid color-mix(in srgb, var(--foreground-color) 20%, transparent);
      border-radius: var(--button-border-radius);
      padding: 0.3rem 0.4rem;
      font: inherit;
    }

    input:focus {
      outline: none;
      border-color: var(--highlight-color);
    }

    .check {
      font-family: var(--terminal-font-family, monospace);
      font-size: 1.4rem;
      letter-spacing: 0.12em;
    }

    .status,
    .failure {
      font-size: 0.9rem;
      overflow-wrap: anywhere;
    }

    .failure {
      color: var(--color-red);
    }

    /* Each stands where it would show; one that says nothing takes no room. */
    .failure:empty {
      display: none;
    }

    .form-actions {
      display: flex;
      justify-content: flex-end;
      gap: 6px;
    }
  `,
})
export class RemotePairFormComponent {
  /** Paired or given up. */
  @Output() readonly closed = new EventEmitter<void>();

  readonly state = signal<PairStep>({ step: "choosing" });
  readonly error = signal<string | undefined>(undefined);
  /** What the user last asked by: a machine of the list, or an invitation. */
  private readonly askedBy = signal<AskedBy | undefined>(undefined);
  /** The failure, where it shows: next to what the user did. */
  readonly nearbyError = computed(() => (this.askedBy() === "nearby" ? this.error() : undefined));
  readonly invitationError = computed(() =>
    this.askedBy() === "invitation" ? this.error() : undefined,
  );
  /** The invitation of another machine the user is pasting. */
  readonly pasted = signal("");
  /** Whether this machine's invitation was just copied. */
  readonly copied = signal(false);
  private copiedShown?: ReturnType<typeof setTimeout>;
  private readonly pairingState = signal<PairingState | undefined>(undefined);

  /** Why pairing does not work on this machine at all. */
  readonly unavailable = computed(() => {
    const state = this.pairingState();
    return state?.available === false ? state.reason : undefined;
  });
  /** What the form shows: why pairing does not work here, or how far it is. */
  readonly view = computed(() =>
    this.unavailable() === undefined ? this.state().step : "unavailable",
  );
  /** Whether pairing is open: this machine is seen nearby and takes requests. */
  readonly open = computed(() => {
    const state = this.pairingState();
    return state?.available === true && state.open;
  });
  /** The machines nearby that have pairing open too. */
  readonly nearby = computed(() => {
    const state = this.pairingState();
    return state?.available ? state.nearby : [];
  });
  /** What to give someone in another network; none when only this network is reached. */
  readonly invitation = computed(() => {
    const state = this.pairingState();
    return state?.available ? state.invitation : undefined;
  });
  /** What the machine being paired with is called. */
  readonly machineName = computed(() => {
    const state = this.state();
    return ("name" in state ? state.name : undefined) ?? "the other machine";
  });
  readonly check = computed(() => {
    const state = this.state();
    return state.step === "comparing" ? state.check.check : undefined;
  });

  constructor(
    private readonly pairing: PairingPort,
    private readonly clipboard: ClipboardAccess,
    private readonly notifications: NotificationCenterPort,
    destroyRef: DestroyRef,
  ) {
    pairing.state$
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe((state) => this.pairingState.set(state));
    // Open for as long as this is shown, and no longer.
    this.setOpen(true);
    destroyRef.onDestroy(() => {
      this.setOpen(false);
      clearTimeout(this.copiedShown);
    });
  }

  private setOpen(open: boolean): void {
    this.pairing.setOpen(open).catch((error) => {
      // Nothing here the user did: it is said where such things are read.
      if (open) {
        this.notifications.dispatch({
          header: "Pairing could not be switched on",
          body: failureText(error),
          type: "error",
          timestamp: new Date(),
        });
      }
    });
  }

  /** Pairs with a machine nearby. */
  pair(machine: NearbyMachine): Promise<void> {
    return this.ask("nearby", machine.id, machine.name);
  }

  /** Asks the machine `id` to pair; `name` is what it is called, where known. */
  private async ask(by: AskedBy, id: string, name?: string): Promise<void> {
    if (this.state().step !== "choosing") return;
    this.error.set(undefined);
    this.askedBy.set(by);
    this.state.set({ step: "asking", name });
    try {
      const paired = await this.pairing.pair(id, (check) =>
        this.state.set({ step: "comparing", name: name ?? check.name, check }),
      );
      this.state.set({ step: "paired", name: paired });
    } catch (error) {
      this.state.set({ step: "choosing" });
      this.error.set(failureText(error));
    }
  }

  setPasted(event: Event): void {
    this.pasted.set((event.target as HTMLInputElement).value);
    this.error.set(undefined);
  }

  async copyInvitation(): Promise<void> {
    const invitation = this.invitation();
    if (!invitation) return;
    await this.clipboard.writeText(invitation);
    this.copied.set(true);
    clearTimeout(this.copiedShown);
    this.copiedShown = setTimeout(() => this.copied.set(false), COPIED_SHOWN_FOR_MS);
  }

  /** Pairs with the machine whose invitation the user pasted. */
  async pairByInvitation(event: Event): Promise<void> {
    event.preventDefault();
    const invitation = this.pasted().trim();
    if (invitation === "") return;
    // Whether it is one, the app says.
    await this.ask("invitation", invitation);
    if (this.state().step === "paired") this.pasted.set("");
  }

  /** The user compared the number both machines show. */
  answer(same: boolean): void {
    const state = this.state();
    if (state.step !== "comparing") return;
    state.check.answer(same);
    if (same) this.state.set({ step: "confirmed", name: state.name });
  }
}
