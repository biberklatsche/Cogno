import { NgTemplateOutlet } from "@angular/common";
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
import { ActionComponent, ActionIconComponent, TooltipDirective } from "@cogno/shared/ui";
import { filter, interval } from "rxjs";
import { RemoteReachablePrompt } from "./remote-reachable.prompt";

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

/** How often the time pairing stays open is said anew. */
const TICK_MS = 1000;

/** Why pairing did not work, in words for the user. */
function failureText(error: unknown): string {
  if (isHostError(error, "pairingDeclined")) {
    return "Not paired: it was not confirmed on both machines. Pairing has to be open there too.";
  }
  return error instanceof Error ? error.message : String(error);
}

/** `ms` as minutes and seconds, rounded up: "4:07". */
function minutesAndSeconds(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/**
 * Pairs this machine with another one. Pairing is open while this is shown,
 * five minutes at most; then the user opens it again or leaves:
 * this machine is seen by the others nearby that have it open, and sees
 * them. The user picks one - or, for a machine in another network, pastes
 * the invitation that one shows - compares the number both show, and
 * confirms it on both.
 */
@Component({
  selector: "app-remote-pair-form",
  standalone: true,
  imports: [ActionComponent, ActionIconComponent, TooltipDirective, NgTemplateOutlet],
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
          <div class="status">Does <bdi>{{ machineName() }}</bdi> show this exact number?</div>
          <div class="status">
            You and <bdi>{{ machineName() }}</bdi> can open shells on each other's machine and
            see all that run there, without asking again. Pair only if you trust both machines.
          </div>
          <ng-container [ngTemplateOutlet]="number"></ng-container>
        }
        @case ("typingThere") {
          <div class="status">
            Type this number on <bdi>{{ machineName() }}</bdi>.
            Did <bdi>{{ machineName() }}</bdi> accept it?
          </div>
          <div class="status">
            You can open shells on <bdi>{{ machineName() }}</bdi>.
            <bdi>{{ machineName() }}</bdi> cannot open any here.
          </div>
          <ng-container [ngTemplateOutlet]="number"></ng-container>
        }
        @case ("confirmed") {
          <div class="status">Confirm the number on {{ machineName() }} too…</div>
        }
        @case ("asking") {
          <div class="status">Asking {{ machineName() }}… Continue there.</div>
        }
        @case ("ended") {
          <div class="ended">
            <div class="status">Pairing ended. No machine can find or ask this one now.</div>
            <button type="button" class="button primary" (click)="openAgain()">Open again</button>
          </div>
        }
        @case ("nearby") {
          <ng-container [ngTemplateOutlet]="ways"></ng-container>
          <div class="way" role="tabpanel">
            <div class="hint">Open this page on the other machine too. It shows up here.</div>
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
            @if (invitation()) {
              <div class="other-way">
                Not listed?
                <button type="button" class="link" (click)="way.set('invitation')">Try a different network</button>.
              </div>
            }
          </div>
        }
        @case ("invitation") {
          <ng-container [ngTemplateOutlet]="ways"></ng-container>
          <div class="way" role="tabpanel">
            <div class="hint">
              One machine sends its invitation, the other enters it. The machine whose
              invitation is entered needs this page open.
            </div>
            <div class="field-label">Send this machine's invitation</div>
            <div class="line">
              <span class="name invitation" [appTooltip]="invitation() ?? ''">{{ invitation() }}</span>
              <app-action #copy="appAction">
                <button type="button" class="button" (click)="copy.run(copyInvitation)">
                  <app-action-icon [action]="copy"></app-action-icon>
                  {{ copy.says("Copy", "Copied") }}
                </button>
              </app-action>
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
        }
      }
    </section>

    <!-- Above either way: how long pairing is on, and the choice of the way. -->
    <ng-template #ways>
      @if (left(); as left) {
        <div class="hint">
          Pairing is on for <span class="timer">{{ left }}</span>. Other machines can ask to
          pair with this one.
        </div>
      }
      @if (invitation()) {
        <!-- One way or the other: the two exclude each other. -->
        <div class="tabs" role="tablist">
          <button type="button" role="tab" [attr.aria-selected]="way() === 'nearby'" (click)="way.set('nearby')">
            Same network
          </button>
          <button type="button" role="tab" [attr.aria-selected]="way() === 'invitation'" (click)="way.set('invitation')">
            Different network
          </button>
        </div>
      }
    </ng-template>

    <ng-template #number>
      <div class="check">{{ check()?.check }}</div>
      <div class="form-actions">
        <button type="button" class="button" (click)="answer(false)">No</button>
        <button type="button" class="button" (click)="answer(true)">
          {{ check()?.isServer ? "Yes" : "Pair machines" }}
        </button>
      </div>
    </ng-template>
  `,
  styles: `
    .pair-form {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }

    /* The two ways are one choice: tabs, as wide as the panel. */
    .tabs {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 3px;
      margin-top: 14px;
      padding: 3px;
      border-radius: var(--button-border-radius);
      background: color-mix(in srgb, var(--foreground-color) 6%, transparent);
    }

    .tabs button {
      padding: 6px 4px;
      font: inherit;
      font-size: 0.85rem;
      color: color-mix(in srgb, var(--foreground-color) 65%, transparent);
      background: none;
      border: 0;
      border-radius: var(--button-border-radius);
      cursor: pointer;
    }

    .tabs button[aria-selected="true"] {
      color: var(--foreground-color);
      background: color-mix(in srgb, var(--foreground-color) 14%, transparent);
    }

    .way {
      display: flex;
      flex-direction: column;
      gap: 6px;
      margin-top: 12px;
    }

    .other-way {
      margin-top: 10px;
      font-size: 0.85rem;
      opacity: 0.7;
    }

    /* Reads as part of the sentence it stands in. */
    .link {
      padding: 0;
      font: inherit;
      color: var(--highlight-color);
      background: none;
      border: 0;
      cursor: pointer;
    }

    .timer {
      font-variant-numeric: tabular-nums;
    }

    .ended {
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 10px;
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
      min-height: 22px;
      gap: 8px;
      font-size: 0.85rem;
      color: color-mix(in srgb, var(--foreground-color) 55%, transparent);
    }

    /* In the colour of the text it stands before: a ring goes out from it. The ring is a disc
       under the dot that grows and fades by transform and opacity alone, so no frame of it is
       painted anew. */
    .pulse {
      position: relative;
      flex: none;
      width: 6px;
      height: 6px;
      margin: 0 8px;
    }
    .pulse::before,
    .pulse::after {
      content: "";
      position: absolute;
      inset: 0;
      border-radius: 50%;
    }
    .pulse::before {
      background: var(--foreground-color);
      animation: pulse 1.4s ease-out infinite;
    }
    .pulse::after {
      background: currentColor;
    }

    @keyframes pulse {
      from {
        transform: scale(1);
        opacity: 1;
      }
      to {
        transform: scale(3.667);
        opacity: 0;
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
      color: var(--color-error);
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
  /** The way to the other machine shown: by the list nearby, or an invitation. */
  readonly way = signal<AskedBy>("nearby");
  /** Whether pairing closed by itself while this was shown. */
  private readonly ended = signal(false);
  private readonly now = signal(Date.now());
  /** What the user last asked by: a machine of the list, or an invitation. */
  private readonly askedBy = signal<AskedBy | undefined>(undefined);
  /** The failure, where it shows: next to what the user did. */
  readonly nearbyError = computed(() => (this.askedBy() === "nearby" ? this.error() : undefined));
  readonly invitationError = computed(() =>
    this.askedBy() === "invitation" ? this.error() : undefined,
  );
  /** The invitation of another machine the user is pasting. */
  readonly pasted = signal("");
  private readonly pairingState = signal<PairingState | undefined>(undefined);

  /** Why pairing does not work on this machine at all. */
  readonly unavailable = computed(() => {
    const state = this.pairingState();
    return state?.available === false ? state.reason : undefined;
  });
  /** What the form shows: why pairing does not work here, or how far it is. */
  readonly view = computed(() => {
    if (this.unavailable() !== undefined) return "unavailable";
    const step = this.state().step;
    if (step === "comparing" && this.check()?.isServer) return "typingThere";
    if (step !== "choosing") return step;
    if (this.ended()) return "ended";
    // Without an invitation there is only the one way.
    return this.invitation() ? this.way() : "nearby";
  });
  /** When pairing closes by itself; none while it is closed. */
  private readonly openUntil = computed(() => {
    const state = this.pairingState();
    return state?.available ? state.openUntil : undefined;
  });
  /** How long pairing stays open, as the user reads it; none while it is closed. */
  readonly left = computed(() => {
    const until = this.openUntil();
    return until === undefined ? undefined : minutesAndSeconds(Math.max(0, until - this.now()));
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
    return state.step === "comparing" ? state.check : undefined;
  });

  constructor(
    private readonly pairing: PairingPort,
    private readonly clipboard: ClipboardAccess,
    private readonly notifications: NotificationCenterPort,
    private readonly reachable: RemoteReachablePrompt,
    destroyRef: DestroyRef,
  ) {
    pairing.state$.pipe(takeUntilDestroyed(destroyRef)).subscribe((state) => {
      // Open before, closed now: it closed by itself, this did not close it.
      const wasOpen = this.openUntil() !== undefined;
      this.pairingState.set(state);
      // Open again, from here or another window: it has not ended.
      if (this.openUntil() !== undefined) this.ended.set(false);
      else if (wasOpen) this.ended.set(true);
    });
    // The countdown, while there is one.
    interval(TICK_MS)
      .pipe(
        filter(() => this.openUntil() !== undefined),
        takeUntilDestroyed(destroyRef),
      )
      .subscribe(() => this.now.set(Date.now()));
    // Open for as long as this is shown, and no longer.
    this.setOpen(true);
    destroyRef.onDestroy(() => this.setOpen(false));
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

  /**
   * Opens pairing again, after it closed by itself. With no machine paired,
   * this one is reachable for nobody by now: the user agrees anew first.
   */
  async openAgain(): Promise<void> {
    if (!(await this.reachable.agreed())) return;
    this.ended.set(false);
    this.setOpen(true);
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

  /** Puts this machine's invitation into the clipboard; false while there is none, so the button confirms nothing. */
  readonly copyInvitation = async (): Promise<boolean> => {
    const invitation = this.invitation();
    if (!invitation) return false;
    await this.clipboard.writeText(invitation);
    return true;
  };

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
