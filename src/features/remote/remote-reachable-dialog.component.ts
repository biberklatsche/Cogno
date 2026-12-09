import { ChangeDetectionStrategy, Component, Inject } from "@angular/core";
import { DIALOG_DATA, DialogRef } from "@cogno/shared/ui";

export type RemoteReachableDialogData = {
  /** The relay this machine connects to, as the user reads it; none when it uses none. */
  readonly relay?: string;
};

/**
 * Says what pairing switches on, before it does: until the user agrees
 * here, this machine announces nothing and connects to no relay
 * (ARCHITECTURE.md 2.7.3). Closing it any other way than by its confirming
 * button declines.
 */
@Component({
  selector: "app-remote-reachable-dialog",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="reachable">
      <p>To pair, Cogno makes this machine reachable for other machines:</p>
      <ul>
        <li>In your local network it announces itself, so the other machine finds it.</li>
        @if (data.relay; as relay) {
          <li>
            It connects to <code>{{ relay }}</code
            >, so machines in other networks reach it. The relay sees this machine's IP address,
            its ID and which machines it talks to, never what they say.
          </li>
        }
      </ul>
      <p>
        This stays on whenever Cogno runs, as long as a machine is paired. Remove all paired
        machines to switch it off.
      </p>
      <div class="actions">
        <button type="button" class="button" (click)="dialogRef.close(false)">Cancel</button>
        <button type="button" class="button primary" (click)="dialogRef.close(true)">
          Make reachable
        </button>
      </div>
    </div>
  `,
  styles: `
    .reachable {
      display: flex;
      flex-direction: column;
      gap: 0.75rem;
      min-width: min(28rem, calc(100vw - 2rem));
      line-height: 1.5;
    }

    p,
    ul {
      margin: 0;
    }

    ul {
      padding-left: 1.25rem;
      display: flex;
      flex-direction: column;
      gap: 0.4rem;
    }

    code {
      font-family: var(--terminal-font-family, monospace);
      overflow-wrap: anywhere;
    }

    .actions {
      display: flex;
      justify-content: flex-end;
      gap: 0.75rem;
      margin-top: 0.25rem;
    }
  `,
})
export class RemoteReachableDialogComponent {
  constructor(
    protected readonly dialogRef: DialogRef<boolean>,
    @Inject(DIALOG_DATA) protected readonly data: RemoteReachableDialogData,
  ) {}
}
