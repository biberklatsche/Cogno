import { Injectable } from "@angular/core";
import { NotificationCenterPort } from "@cogno/core/api/notification-center-port";
import { PairingPort, PairingRequest } from "@cogno/core/api/pairing-port";
import {
  ConfirmDialogComponent,
  ConfirmDialogData,
  DialogRef,
  DialogService,
} from "@cogno/shared/ui";
import { Subscription } from "rxjs";

/** How wide the question is, and how wide at most in a narrow window. */
const DIALOG_WIDTH = "32rem";
const DIALOG_MAX_WIDTH = "calc(100vw - 2rem)";

/**
 * Asks the user when another machine wants to pair with this one, and gives
 * the answer back: first whether it goes on - no number is made before -
 * then whether both machines show the same check number. Closing a dialog any
 * other way than by its confirming button declines; a request that ends first (declined there, given
 * up, timed out) closes its dialog unanswered.
 */
@Injectable({ providedIn: "root" })
export class RemotePairingRequestPrompt {
  private readonly open = new Map<number, DialogRef<boolean>>();

  /** The machines the user let go on, until their check number is there. */
  private readonly goingOn = new Map<number, string>();

  /** While it listens. */
  private listening?: Subscription;

  constructor(
    private readonly pairing: PairingPort,
    private readonly dialogs: DialogService,
    private readonly notifications: NotificationCenterPort,
  ) {}

  /** Takes the requests from now on; a no-op while it does. */
  listen(): void {
    if (this.listening) return;
    this.listening = this.pairing.requests$.subscribe((request) => void this.ask(request));
    this.listening.add(this.pairing.requestEnded$.subscribe((id) => this.end(id)));
  }

  /**
   * Takes no requests any more: the feature is off, and nothing of it stays -
   * what is still asked is declined.
   */
  stop(): void {
    this.listening?.unsubscribe();
    this.listening = undefined;
    for (const dialog of this.open.values()) dialog.close(false);
    this.goingOn.clear();
  }

  private async ask({ id, name, check, answer }: PairingRequest): Promise<void> {
    this.goingOn.delete(id);
    const data: ConfirmDialogData =
      check === undefined
        ? {
            message: `${name} wants to pair with this machine. Continue only if you started this there.`,
            confirmLabel: "Continue",
            cancelLabel: "Decline",
          }
        : {
            message: `Does ${name} show ${check}?`,
            confirmLabel: "They match",
            cancelLabel: "Decline",
          };
    const dialog = this.dialogs.open<ConfirmDialogData, boolean>(ConfirmDialogComponent, {
      title: "Pairing",
      data,
      closeOnBackdropClick: false,
      width: DIALOG_WIDTH,
      maxWidth: DIALOG_MAX_WIDTH,
    });
    this.open.set(id, dialog);
    const confirmed = (await dialog.result) ?? false;
    // Over already: nobody waits for the answer.
    if (!this.open.delete(id)) return;
    if (confirmed && check === undefined) this.goingOn.set(id, name);
    answer(confirmed);
  }

  private end(id: number): void {
    const dialog = this.open.get(id);
    this.open.delete(id);
    dialog?.close(false);
    // Let go on, and no number came: the user waits for one.
    const name = this.goingOn.get(id);
    if (!this.goingOn.delete(id)) return;
    this.notifications.dispatch({
      header: "Not paired",
      body: `${name} did not go on with the pairing.`,
      type: "error",
      timestamp: new Date(),
    });
  }
}
