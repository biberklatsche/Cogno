import { ChangeDetectionStrategy, Component, computed, input, OnInit, signal } from "@angular/core";
import { defaultTheme, Theme } from "@cogno/core/infrastructure/config/themes";
import { ThemePickerComponent } from "@cogno/core/workbench/theme/theme-picker.component";
import { Shell } from "@cogno/platform/shells";
import { WelcomeRequest } from "./welcome.service";
import { WelcomeFeaturesComponent } from "./welcome-features.component";
import { WelcomeShellsComponent } from "./welcome-shells.component";
import { WelcomeShortcutsComponent } from "./welcome-shortcuts.component";
import { WelcomeUpdatesComponent } from "./welcome-updates.component";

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
  imports: [
    ThemePickerComponent,
    WelcomeFeaturesComponent,
    WelcomeShellsComponent,
    WelcomeShortcutsComponent,
    WelcomeUpdatesComponent,
  ],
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

        <div class="body">
          @switch (current()) {
            @case ("Theme") {
              <h2>How should Cogno look?</h2>
              <app-theme-picker [selected]="theme()" (picked)="chooseTheme($event)" />
            }
            @case ("Shells") {
              <h2>Which shells do you use?</h2>
              <app-welcome-shells
                [shells]="shells()"
                [defaultShell]="defaultShell()"
                [(off)]="shellsOff"
                [(chosen)]="chosenDefaultShell" />
            }
            @case ("Features") {
              <h2>What do you want to use?</h2>
              <app-welcome-features [features]="features()" [(off)]="featuresOff" />
            }
            @case ("Shortcuts") {
              <h2>How should shortcuts work?</h2>
              <app-welcome-shortcuts [(terminal)]="terminalShortcuts" />
            }
            @case ("Updates") {
              <h2>Should Cogno look for updates?</h2>
              <app-welcome-updates [(check)]="updateCheck" />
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

      header p {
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

        /* The shortcuts step scrolls its table, not itself. */
        &:has(> app-welcome-shortcuts) {
          display: flex;
          flex-direction: column;
          overflow: hidden;
        }
      }

      h2 {
        margin: 0 0 12px;
      }

      app-welcome-shortcuts {
        flex: 1;
        min-height: 0;
      }


      footer {
        display: flex;
        justify-content: flex-end;
        gap: 8px;
        padding-top: 14px;
        border-top: 1px solid var(--frame-border-color);
      }

    `,
  ],
})
export class WelcomeComponent implements OnInit {
  readonly request = input.required<WelcomeRequest>();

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
  protected readonly chosenDefaultShell = signal<Shell | undefined>(undefined);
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

  ngOnInit(): void {
    // Nothing is styled before the first config is loaded; Cogno's own look is the start.
    this.request().tryTheme(this.theme());
  }

  protected chooseTheme(theme: Theme): void {
    this.theme.set(theme);
    this.request().tryTheme(theme);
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
