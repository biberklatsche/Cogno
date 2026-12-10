import { ChangeDetectionStrategy, Component, computed, input, OnInit, signal } from "@angular/core";
import { defaultTheme, Theme } from "@cogno/core/infrastructure/config/themes";
import { ThemePickerComponent } from "@cogno/core/workbench/theme/theme-picker.component";
import { Opener } from "@cogno/platform/opener";
import { Shell } from "@cogno/platform/shells";
import { WelcomeRequest } from "./welcome.service";

const steps = ["Theme", "Shells", "Features", "Updates"] as const;

/**
 * The welcome screen of the first start. It fills the window below the title
 * bar; there is no way around it, but every step starts with the answer that
 * changes the least: Cogno's look, every shell, every feature, no update check.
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
          @for (name of steps; track name; let index = $index) {
            <button
              type="button"
              class="step"
              [attr.aria-current]="index === step() ? 'step' : null"
              (click)="step.set(index)">
              <span class="number">{{ index + 1 }}</span>{{ name }}
            </button>
          }
        </nav>

        <div class="body">
          @switch (step()) {
            @case (0) {
              <h2>How should Cogno look?</h2>
              <p class="hint">Click a theme to try it.</p>
              <app-theme-picker [selected]="theme()" (picked)="chooseTheme($event)" />
            }
            @case (1) {
              <h2>Which shells do you use?</h2>
              @if (shells().length === 0) {
                <p class="hint">No shell was found on your computer. You can add one later in the settings.</p>
              } @else {
                <p class="hint">These are on your computer. New tabs open your default shell.</p>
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
            @case (2) {
              <h2>What do you want to use?</h2>
              <p class="hint">Turn off what you don't need. You can turn it back on any time.</p>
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
            @case (3) {
              <h2>Should Cogno look for updates?</h2>
              <p class="hint">Cogno only goes online if you say yes here.</p>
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
        overflow: auto;
        background: var(--background-color);
        color: var(--foreground-color);
        font-family: var(--app-font-family);
      }

      .welcome {
        display: flex;
        justify-content: center;
        min-height: 100%;
      }

      .column {
        display: flex;
        flex-direction: column;
        width: 100%;
        max-width: 620px;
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
      .sent {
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
        padding: 20px 0;
      }

      .hint {
        margin: 2px 0 12px;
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

  protected readonly steps = steps;

  protected readonly step = signal(0);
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
  protected readonly updateCheck = signal(false);
  protected readonly isLastStep = computed(() => this.step() === steps.length - 1);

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
      updateCheck: this.updateCheck(),
    });
  }
}
