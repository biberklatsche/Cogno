import { Injectable } from "@angular/core";
import { NotificationCenterPort } from "@cogno/core/api/notification-center-port";
import { Pairing, PairingAskedContract, PairingRequestContract } from "@cogno/platform";
import {
  ConfirmDialogComponent,
  ConfirmDialogData,
  DialogRef,
  DialogService,
} from "@cogno/shared/ui";

/** How wide the question is, and how wide at most in a narrow window. */
const DIALOG_WIDTH = "32rem";
const DIALOG_MAX_WIDTH = "calc(100vw - 2rem)";

/**
 * Asks the user when another machine wants to pair with this one, and tells
 * the app the answer: first whether it goes on - no number is made before -
 * then whether both machines show the same check number. Closing a dialog any
 * other way than by its confirming button declines; a request that ends first (declined there, given
 * up, timed out) closes its dialog unanswered.
 */
@Injectable({ providedIn: "root" })
export class RemotePairingRequestPrompt {
  private readonly open = new Map<number, DialogRef<boolean>>();

  /** The machines the user let go on, until their check number is there. */
  private readonly goingOn = new Map<number, string>();

  /** What ends the listening, while it listens. */
  private listening?: Promise<ReadonlyArray<() => void>>;

  constructor(
    private readonly pairing: Pairing,
    private readonly dialogs: DialogService,
    private readonly notifications: NotificationCenterPort,
  ) {}

  /** Takes the requests from now on; a no-op while it does. */
  listen(): void {
    this.listening ??= Promise.all([
      this.pairing.onAsked((asked) => void this.askWhetherItGoesOn(asked)),
      this.pairing.onRequest((request) => void this.askForTheCheck(request)),
      this.pairing.onRequestEnded((id) => this.end(id)),
    ]);
  }

  /** Takes no requests any more: the feature is off, and nothing of it stays. */
  stop(): void {
    void this.listening?.then((unlisten) => {
      for (const end of unlisten) end();
    });
    this.listening = undefined;
  }

  private async askWhetherItGoesOn({ id, name }: PairingAskedContract): Promise<void> {
    await this.ask(
      id,
      {
        message: `${name} wants to pair with this machine. Continue only if you started this there.`,
        confirmLabel: "Continue",
        cancelLabel: "Decline",
      },
      () => this.goingOn.set(id, name),
    );
  }

  private async askForTheCheck({ id, name, check }: PairingRequestContract): Promise<void> {
    this.goingOn.delete(id);
    await this.ask(id, {
      message: `Does ${name} show ${check}?`,
      confirmLabel: "They match",
      cancelLabel: "Decline",
    });
  }

  private async ask(id: number, data: ConfirmDialogData, onConfirmed?: () => void): Promise<void> {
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
    if (confirmed) onConfirmed?.();
    await this.pairing.answer(id, confirmed);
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
