import { ChangeDetectionStrategy, Component, Inject } from "@angular/core";
import { DIALOG_DATA, DialogRef } from "@cogno/shared/ui";

export type RemotePairingCheckDialogData = {
  /** The machine that asks to pair. */
  readonly name: string;
  /** The number both machines show. */
  readonly check: string;
};

/**
 * Asks whether the other machine shows the same number, the way the pairing
 * page on that machine asks it. Closing it any other way than by its
 * confirming button declines.
 */
@Component({
  selector: "app-remote-pairing-check-dialog",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="pairing-check">
      <p>Does <bdi>{{ data.name }}</bdi> show this exact number?</p>
      <p>
        You and <bdi>{{ data.name }}</bdi> can open shells on each other's machine and
        see all that run there, without asking again. Pair only if you trust both machines.
      </p>
      <div class="check">{{ data.check }}</div>
      <div class="actions">
        <button type="button" class="button" (click)="dialogRef.close(false)">No</button>
        <button type="button" class="button primary" (click)="dialogRef.close(true)">
          Pair machines
        </button>
      </div>
    </div>
  `,
  styles: `
    .pairing-check {
      display: flex;
      flex-direction: column;
      gap: 0.75rem;
      min-width: min(28rem, calc(100vw - 2rem));
      line-height: 1.5;
    }

    p {
      overflow-wrap: anywhere;
      margin: 0;
    }

    /* As on the pairing page, so the two numbers are easy to compare. */
    .check {
      font-family: var(--terminal-font-family, monospace);
      font-size: 1.4rem;
      letter-spacing: 0.12em;
    }

    .actions {
      display: flex;
      justify-content: flex-end;
      gap: 0.75rem;
      margin-top: 0.25rem;
    }
  `,
})
export class RemotePairingCheckDialogComponent {
  constructor(
    protected readonly dialogRef: DialogRef<boolean>,
    @Inject(DIALOG_DATA) protected readonly data: RemotePairingCheckDialogData,
  ) {}
}
