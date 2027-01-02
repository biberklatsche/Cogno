import { ChangeDetectionStrategy, Component, model } from "@angular/core";
import { ShortcutChoice } from "./terminal-shortcuts";
import { WelcomeService } from "./welcome.service";

/**
 * The welcome screen's shortcuts step: like an app or like a terminal, and a
 * table of both, the chosen way in front. Only the table scrolls when the
 * window is low; its head stays.
 */
@Component({
  selector: "app-welcome-shortcuts",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="rows">
      <div class="row" [class.is-on]="!terminal()">
        <label class="what">
          <input type="radio" name="welcome-shortcuts" [checked]="!terminal()" (change)="terminal.set(false)" />
          <span class="text">
            <span>Like an app</span>
            <small>Ctrl+T opens a tab and Ctrl+V pastes, as in your browser.</small>
          </span>
        </label>
      </div>
      <div class="row" [class.is-on]="terminal()">
        <label class="what">
          <input type="radio" name="welcome-shortcuts" [checked]="terminal()" (change)="terminal.set(true)" />
          <span class="text">
            <span>Like a terminal</span>
            <small>Cogno uses Ctrl+Shift. Ctrl+W, Ctrl+P and the other Ctrl keys stay with your shell.</small>
          </span>
        </label>
      </div>
    </div>
    <div class="keys" tabindex="0" aria-label="Shortcuts compared">
      <table>
        <thead>
          <tr>
            <th></th>
            <th [class.chosen]="!terminal()">Like an app</th>
            <th [class.chosen]="terminal()">Like a terminal</th>
          </tr>
        </thead>
        <tbody>
          @for (shortcut of shortcuts; track shortcut.action) {
            <tr>
              <td class="what">{{ shortcut.what }}</td>
              <td [class.other]="terminal()"><kbd>{{ shortcut.app }}</kbd></td>
              <td [class.other]="!terminal()"><kbd>{{ shortcut.terminal }}</kbd></td>
            </tr>
          }
        </tbody>
      </table>
    </div>
  `,
  styleUrls: ["./welcome-rows.css"],
  styles: [
    `
      :host {
        display: flex;
        flex-direction: column;
      }

      .keys {
        flex: 1;
        min-height: 0;
        overflow: auto;
        margin-top: 14px;
        border: 1px solid var(--frame-border-color);
        border-radius: var(--button-border-radius);
      }

      table {
        width: 100%;
        border-collapse: collapse;
      }

      th,
      td {
        padding: 5px 10px;
        text-align: left;
        border-bottom: 1px solid var(--frame-border-color);
      }

      tbody tr:last-child td {
        border-bottom: 0;
      }

      th,
      td.what {
        color: color-mix(in srgb, var(--foreground-color) 65%, transparent);
      }

      th {
        position: sticky;
        top: 0;
        /* Above the dimmed column: its opacity would paint it over the head. */
        z-index: 1;
        font-weight: 400;
        background: var(--background-color);

        &.chosen {
          font-weight: 600;
          color: var(--foreground-color);
        }
      }

      .other {
        opacity: 0.45;
      }

      kbd {
        padding: 1px 6px;
        border: 1px solid var(--frame-border-color);
        border-radius: var(--button-border-radius);
        font-family: var(--font-family);
        font-size: 0.9em;
        white-space: nowrap;
      }
    `,
  ],
})
export class WelcomeShortcutsComponent {
  /** Whether the user chose "Like a terminal". */
  readonly terminal = model.required<boolean>();

  protected readonly shortcuts: ReadonlyArray<ShortcutChoice>;

  constructor(welcome: WelcomeService) {
    this.shortcuts = welcome.terminalShortcuts();
  }
}
