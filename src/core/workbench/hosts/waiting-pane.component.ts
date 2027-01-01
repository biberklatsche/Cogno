import { ChangeDetectionStrategy, Component, EventEmitter, Input, Output } from "@angular/core";
import { HostError } from "@cogno/platform";

/** Why a pane of another machine shows no terminal (yet). */
export type WaitingPaneState =
  /** The machine is being connected. */
  | { readonly status: "connecting" }
  /** The machine is asked for the pane's shell. */
  | { readonly status: "lookingForShell" }
  /** The machine could not be connected, or the user hung up on it meanwhile. */
  | { readonly status: "connectFailed"; readonly failure: HostError }
  /** The machine is connected but did not say whether the shell runs. */
  | { readonly status: "noAnswer"; readonly message: string }
  /** The machine answered: the pane's shell does not run there any more. */
  | { readonly status: "shellGone" };

/** Whether the user hung up on the machine: asked for, so nothing went wrong. */
function wasHungUp(failure: HostError): boolean {
  return failure.code === "hungUp";
}

/** Why the pane shows no terminal, in a line that names its machine. */
export function waitingTitle(state: WaitingPaneState, host: string): string {
  switch (state.status) {
    case "connecting":
      return `Connecting to ${host}`;
    case "lookingForShell":
      return `Looking for the shell on ${host}`;
    case "connectFailed":
      if (wasHungUp(state.failure)) return `Not connected to ${host}`;
      if (state.failure.code === "notPaired") return `Not paired with ${host} any more`;
      return `Could not connect to ${host}`;
    case "noAnswer":
      return `${host} did not say whether the shell runs`;
    case "shellGone":
      return `The shell no longer runs on ${host}`;
  }
}

/** What there is to say beyond the title. */
function waitingReason(state: WaitingPaneState): string | undefined {
  if (state.status === "noAnswer") return state.message;
  if (state.status !== "connectFailed") return undefined;
  const { failure } = state;
  return wasHungUp(failure) || failure.code === "notPaired" ? undefined : failure.message;
}

/** Whether trying again could get the pane its shell. */
function canRetry(state: WaitingPaneState): boolean {
  switch (state.status) {
    case "connectFailed":
      // Not to a machine that is not paired any more: it has to be paired
      // first. After a version mismatch it can, once the older Cogno is updated.
      return state.failure.code !== "notPaired";
    case "noAnswer":
      return true;
    default:
      return false;
  }
}

/**
 * What a pane shows instead of a terminal while the machine its shell runs
 * on is not connected yet, while it is asked for the shell, or when the
 * shell is not there.
 */
@Component({
  selector: "app-waiting-pane",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (state; as state) {
      <div class="waiting-title">{{ title(state) }}</div>
      @if (reason(state); as reason) {
        <div class="waiting-reason">{{ reason }}</div>
      }
      @if (state.status !== "connecting" && state.status !== "lookingForShell") {
        <div class="waiting-actions">
          @if (retryable(state)) {
            <button type="button" class="button" (click)="retry.emit()">
              {{ retryLabel(state) }}
            </button>
          }
          <button type="button" class="button" (click)="closePane.emit()">Close</button>
        </div>
      }
    }
  `,
  styles: `
    :host {
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      gap: 0.5rem;
      width: 100%;
      height: 100%;
      background: var(--background-color);
      color: var(--foreground-color);
    }
    .waiting-title {
      font-weight: 600;
    }
    .waiting-reason {
      opacity: 0.8;
      font-family: monospace;
      font-size: 0.85rem;
      max-width: 80%;
      text-align: center;
      white-space: pre-wrap;
    }
    .waiting-actions {
      display: flex;
      gap: 0.5rem;
      margin-top: 0.5rem;
    }
  `,
})
export class WaitingPaneComponent {
  @Input({ required: true }) host!: string;
  @Input({ required: true }) state!: WaitingPaneState;
  @Output() readonly retry = new EventEmitter<void>();
  @Output() readonly closePane = new EventEmitter<void>();

  protected retryable(state: WaitingPaneState): boolean {
    return canRetry(state);
  }

  protected title(state: WaitingPaneState): string {
    return waitingTitle(state, this.host);
  }

  protected reason(state: WaitingPaneState): string | undefined {
    return waitingReason(state);
  }

  protected retryLabel(state: WaitingPaneState): string {
    return state.status === "connectFailed" && wasHungUp(state.failure) ? "Connect" : "Retry";
  }
}
