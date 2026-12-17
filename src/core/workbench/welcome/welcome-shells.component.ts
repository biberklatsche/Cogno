import { ChangeDetectionStrategy, Component, input, model } from "@angular/core";
import { Shell } from "@cogno/platform/shells";
import { TooltipDirective } from "@cogno/shared/ui";

/** The welcome screen's shells step: which shells become profiles, and the default one. */
@Component({
  selector: "app-welcome-shells",
  standalone: true,
  imports: [TooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (shells().length === 0) {
      <p class="hint">No shell was found on your computer. You can add one later in the settings.</p>
    } @else {
      <div class="rows">
        @for (shell of shells(); track shell) {
          @let isOn = !off().has(shell);
          <div class="row" [class.is-on]="isOn">
            <label class="what">
              <input type="checkbox" [checked]="isOn" (change)="toggle(shell, $event)" />
              <span class="name">{{ shell.name }}</span>
              <span class="path" [appTooltip]="shell.path">{{ shell.path }}</span>
            </label>
            <label class="default">
              <input
                type="radio"
                name="welcome-default-shell"
                [checked]="defaultShell() === shell"
                [disabled]="!isOn"
                (change)="chosen.set(shell)" />
              <span>Default</span>
            </label>
          </div>
        }
      </div>
    }
  `,
  styleUrls: ["./welcome-rows.css"],
  styles: [
    `
      .hint {
        margin: 0;
        color: color-mix(in srgb, var(--foreground-color) 65%, transparent);
      }
    `,
  ],
})
export class WelcomeShellsComponent {
  readonly shells = input.required<ReadonlyArray<Shell>>();
  readonly defaultShell = input<Shell | undefined>(undefined);
  /** What the user unchecked. */
  readonly off = model<ReadonlySet<Shell>>(new Set());
  /** The shell the user marked as default. */
  readonly chosen = model<Shell | undefined>(undefined);

  /** The last checked shell stays checked. */
  protected toggle(shell: Shell, event: Event): void {
    const checkbox = event.target as HTMLInputElement;
    const off = new Set(this.off());
    if (checkbox.checked) {
      off.delete(shell);
    } else if (off.size === this.shells().length - 1) {
      checkbox.checked = true;
      return;
    } else {
      off.add(shell);
    }
    this.off.set(off);
  }
}
