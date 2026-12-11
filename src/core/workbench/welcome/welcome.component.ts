import { ChangeDetectionStrategy, Component, computed, input, OnInit, signal } from "@angular/core";
import { defaultTheme, Theme } from "@cogno/core/infrastructure/config/themes";
import { ThemePickerComponent } from "@cogno/core/workbench/theme/theme-picker.component";
import { Opener } from "@cogno/platform/opener";
import { Shell } from "@cogno/platform/shells";
import { TERMINAL_SHORTCUTS } from "./terminal-shortcuts";
import { WelcomeRequest } from "./welcome.service";

const STEPS = ["Theme", "Shells", "Features", "Shortcuts", "Updates"] as const;
type Step = (typeof STEPS)[number];

/**
 * The welcome screen of the first start. It fills the window below the title
 * bar; there is no way around it, but every step starts with the answer that
 * changes the least: Cogno's look, every shell, every feature, shortcuts like an
 * app, no update check. Only the body scrolls: Back and Next stay in view.
 */
@Component({
  selector: "app-welcome",
  standalone: true,
  imports: [ThemePickerComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <section class="welcome" aria-labelledby="welcome-title">
      <div class="column">
        <header>
          <h1 id="welcome-title">Welcome to Cogno</h1>
          <p>A few choices before your first terminal. You can change each of them later in the settings.</p>
        </header>

        <nav class="steps" aria-label="Steps">
          @for (name of steps(); track name; let index = $index) {
            <button
              type="button"
              class="step"
              [attr.aria-current]="index === step() ? 'step' : null"
              (click)="step.set(index)">
              <span class="number">{{ index + 1 }}</span>{{ name }}
            </button>
          }
        </nav>

        <div class="body" [class.fill]="current() === 'Shortcuts'">
          @switch (current()) {
            @case ("Theme") {
              <h2>How should Cogno look?</h2>
              <app-theme-picker [selected]="theme()" (picked)="chooseTheme($event)" />
            }
            @case ("Shells") {
              <h2>Which shells do you use?</h2>
              @if (shells().length === 0) {
                <p class="hint">No shell was found on your computer. You can add one later in the settings.</p>
              } @else {
                <div class="rows">
                  @for (shell of shells(); track shell) {
                    @let isOn = !shellsOff().has(shell);
                    <div class="row" [class.is-on]="isOn">
                      <label class="what">
                        <input
                          type="checkbox"
                          [checked]="isOn"
                          (change)="toggleShell(shell, $event)" />
                        <span>{{ shell.name }}</span>
                        <span class="path">{{ shell.path }}</span>
                      </label>
                      <label class="default">
                        <input
                          type="radio"
                          name="welcome-default-shell"
                          [checked]="defaultShell() === shell"
                          [disabled]="!isOn"
                          (change)="chooseDefaultShell(shell)" />
                        <span>Default</span>
                      </label>
                    </div>
                  }
                </div>
              }
            }
            @case ("Features") {
              <h2>What do you want to use?</h2>
              <div class="rows two-columns">
                @for (feature of features(); track feature.configPath) {
                  @let isOn = !featuresOff().has(feature.configPath);
                  <div class="row" [class.is-on]="isOn">
                    <label class="what">
                      <input
                        type="checkbox"
                        [checked]="isOn"
                        (change)="toggleFeature(feature.configPath, $event)" />
                      <span class="text">
                        <span>{{ feature.title }}</span>
                        <small>{{ feature.description }}</small>
                      </span>
                    </label>
                  </div>
                }
              </div>
            }
            @case ("Shortcuts") {
              <h2>How should shortcuts work?</h2>
              <div class="rows">
                <div class="row" [class.is-on]="!terminalShortcuts()">
                  <label class="what">
                    <input type="radio" name="welcome-shortcuts" [checked]="!terminalShortcuts()" (change)="terminalShortcuts.set(false)" />
                    <span class="text">
                      <span>Like an app</span>
                      <small>Ctrl+T opens a tab and Ctrl+V pastes, as in your browser.</small>
                    </span>
                  </label>
                </div>
                <div class="row" [class.is-on]="terminalShortcuts()">
                  <label class="what">
                    <input type="radio" name="welcome-shortcuts" [checked]="terminalShortcuts()" (change)="terminalShortcuts.set(true)" />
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
                      <th [class.chosen]="!terminalShortcuts()">Like an app</th>
                      <th [class.chosen]="terminalShortcuts()">Like a terminal</th>
                    </tr>
                  </thead>
                  <tbody>
                    @for (shortcut of shortcuts; track shortcut.action) {
                      <tr>
                        <td class="what">{{ shortcut.what }}</td>
                        <td [class.other]="terminalShortcuts()"><kbd>{{ shortcut.app }}</kbd></td>
                        <td [class.other]="!terminalShortcuts()"><kbd>{{ shortcut.terminal }}</kbd></td>
                      </tr>
                    }
                  </tbody>
                </table>
              </div>
            }
            @case ("Updates") {
              <h2>Should Cogno look for updates?</h2>
              <div class="rows">
                <div class="row" [class.is-on]="updateCheck()">
                  <label class="what">
                    <input type="radio" name="welcome-updates" [checked]="updateCheck()" (change)="updateCheck.set(true)" />
                    <span class="text">
                      <span>Yes, look for updates</span>
                      <small>You hear when a new version is ready.</small>
                    </span>
                  </label>
                </div>
                <div class="row" [class.is-on]="!updateCheck()">
                  <label class="what">
                    <input type="radio" name="welcome-updates" [checked]="!updateCheck()" (change)="updateCheck.set(false)" />
                    <span class="text">
                      <span>No</span>
                      <small>You can look yourself any time under About Cogno.</small>
                    </span>
                  </label>
                </div>
              </div>
              <p class="sent">
                When Cogno starts and every few hours, it asks cogno.rocks for a new version. It sends which
                version you have, your system and how you installed Cogno.
                <button type="button" class="link" (click)="openPrivacy()">Privacy</button>
              </p>
            }
          }
        </div>

        <footer>
          @if (step() > 0) {
            <button type="button" class="button" (click)="step.set(step() - 1)">Back</button>
          }
          <button type="button" class="button primary" (click)="next()">{{ isLastStep() ? 'Start' : 'Next' }}</button>
        </footer>
      </div>
    </section>
  `,
  styles: [
    `
      :host {
        display: block;
        flex: 1;
        min-height: 0;
        overflow: hidden;
        background: var(--background-color);
        color: var(--foreground-color);
        font-family: var(--app-font-family);
      }

      .welcome {
        display: flex;
        justify-content: center;
        height: 100%;
      }

      .column {
        display: flex;
        flex-direction: column;
        width: 100%;
        max-width: 620px;
        min-height: 0;
        padding: 28px 16px 20px;
        box-sizing: border-box;
      }

      h1 {
        font-size: 1.7rem;
        font-weight: 600;
      }

      h2 {
        font-size: 1rem;
        font-weight: 600;
      }

      header p,
      .hint,
      small,
      .path,
      .default,
      .sent,
      .keys th,
      .keys .what {
        color: color-mix(in srgb, var(--foreground-color) 65%, transparent);
      }

      header p {
        margin-top: 4px;
      }

      .steps {
        display: flex;
        gap: 6px;
        padding-top: 20px;
      }

      .step {
        flex: 1;
        display: flex;
        align-items: center;
        gap: 8px;
        height: 30px;
        padding: 0 10px;
        border: 1px solid var(--unselected-border-color);
        border-radius: var(--button-border-radius);
        background: var(--unselected-background);
        color: color-mix(in srgb, var(--foreground-color) 65%, transparent);
        font: inherit;

        .number {
          opacity: 0.7;
          font-variant-numeric: tabular-nums;
        }

        &:hover {
          border-color: var(--hover-border-color);
          background: var(--hover-background);
          color: var(--foreground-color);
        }

        &[aria-current="step"] {
          color: var(--foreground-color);
          border-color: var(--selected-border-color);
          background: var(--selected-background);
          font-weight: 600;
        }
      }

      .body {
        flex: 1;
        min-height: 0;
        overflow: auto;
        padding: 20px 0;

        &.fill {
          display: flex;
          flex-direction: column;
          overflow: hidden;
        }
      }

      h2,
      .hint {
        margin: 0 0 12px;
      }

      /* Only the table scrolls when the window is low; its head stays. */
      .keys {
        flex: 1;
        min-height: 0;
        overflow: auto;
        margin-top: 14px;
        border: 1px solid var(--frame-border-color);
        border-radius: var(--button-border-radius);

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

        th {
          position: sticky;
          top: 0;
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
      }

      .rows {
        display: flex;
        flex-direction: column;
        gap: 6px;

        &.two-columns {
          display: grid;
          grid-template-columns: repeat(2, 1fr);
        }
      }

      .row {
        display: flex;
        align-items: center;
        gap: 12px;
        min-height: 44px;
        padding: 6px 12px;
        box-sizing: border-box;
        border: 1px solid var(--unselected-border-color);
        border-radius: var(--button-border-radius);
        background: var(--unselected-background);

        &:hover {
          border-color: var(--hover-border-color);
        }

        &.is-on {
          border-color: var(--selected-border-color);
          background: var(--selected-background);
        }

        label {
          display: flex;
          align-items: center;
          gap: 10px;
        }

        .what {
          flex: 1;
        }

        .path {
          font-family: var(--font-family);
          font-size: 0.9em;
        }

        input {
          accent-color: var(--highlight-color);
          margin: 0;
        }

        input:disabled + span {
          opacity: 0.4;
        }

        .text {
          display: flex;
          flex-direction: column;
        }
      }

      .sent {
        margin-top: 14px;

        .link {
          padding: 0;
          border: none;
          background: none;
          color: var(--highlight-color);
          font: inherit;
          text-decoration: underline;
        }
      }

      footer {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
        padding-top: 14px;
        border-top: 1px solid var(--frame-border-color);
      }

      @media (max-width: 560px) {
        .rows.two-columns {
          grid-template-columns: 1fr;
        }
      }
    `,
  ],
})
export class WelcomeComponent implements OnInit {
  readonly request = input.required<WelcomeRequest>();

  protected readonly shortcuts = TERMINAL_SHORTCUTS;
  protected readonly steps = computed<ReadonlyArray<Step>>(() =>
    STEPS.filter((step) => step !== "Shortcuts" || this.request().asksShortcuts),
  );

  protected readonly step = signal(0);
  protected readonly current = computed(() => this.steps()[this.step()]);
  protected readonly theme = signal<Theme>(defaultTheme);
  protected readonly shells = computed(() => this.request().shells);
  protected readonly features = computed(() => this.request().features);
  /** What the user unchecked. Nothing at first: every shell and every feature is on. */
  protected readonly shellsOff = signal<ReadonlySet<Shell>>(new Set());
  protected readonly featuresOff = signal<ReadonlySet<string>>(new Set());
  private readonly chosenDefaultShell = signal<Shell | undefined>(undefined);
  /** The one the user chose while it is checked, else the first checked one. */
  protected readonly defaultShell = computed(() => {
    const chosen = this.chosenDefaultShell();
    const shellsOff = this.shellsOff();
    return chosen && !shellsOff.has(chosen)
      ? chosen
      : this.shells().find((shell) => !shellsOff.has(shell));
  });
  protected readonly terminalShortcuts = signal(false);
  protected readonly updateCheck = signal(false);
  protected readonly isLastStep = computed(() => this.step() === this.steps().length - 1);

  constructor(private readonly opener: Opener) {}

  ngOnInit(): void {
    // Nothing is styled before the first config is loaded; Cogno's own look is the start.
    this.request().tryTheme(this.theme());
  }

  protected openPrivacy(): void {
    void this.opener.openUrl("https://cogno.rocks/privacy/");
  }

  protected chooseTheme(theme: Theme): void {
    this.theme.set(theme);
    this.request().tryTheme(theme);
  }

  protected chooseDefaultShell(shell: Shell): void {
    this.chosenDefaultShell.set(shell);
  }

  /** The last checked shell stays checked. */
  protected toggleShell(shell: Shell, event: Event): void {
    const checkbox = event.target as HTMLInputElement;
    const shellsOff = new Set(this.shellsOff());
    if (checkbox.checked) {
      shellsOff.delete(shell);
    } else if (shellsOff.size === this.shells().length - 1) {
      checkbox.checked = true;
      return;
    } else {
      shellsOff.add(shell);
    }
    this.shellsOff.set(shellsOff);
  }

  protected toggleFeature(configPath: string, event: Event): void {
    const featuresOff = new Set(this.featuresOff());
    if ((event.target as HTMLInputElement).checked) {
      featuresOff.delete(configPath);
    } else {
      featuresOff.add(configPath);
    }
    this.featuresOff.set(featuresOff);
  }

  protected next(): void {
    if (!this.isLastStep()) {
      this.step.set(this.step() + 1);
      return;
    }
    const defaultShell = this.defaultShell();
    const otherShells = this.shells().filter(
      (shell) => shell !== defaultShell && !this.shellsOff().has(shell),
    );
    this.request().finish({
      theme: this.theme(),
      shells: defaultShell ? [defaultShell, ...otherShells] : otherShells,
      featuresOff: [...this.featuresOff()],
      terminalShortcuts: this.terminalShortcuts(),
      updateCheck: this.updateCheck(),
    });
  }
}
