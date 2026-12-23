import { NgTemplateOutlet } from "@angular/common";
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  Inject,
  Signal,
  signal,
  WritableSignal,
} from "@angular/core";
import { ClipboardAccess, Opener, SignInProvider } from "@cogno/platform";
import { ActionComponent, ActionIconComponent, DIALOG_DATA, DialogRef } from "@cogno/shared/ui";
import { accessOptions, accessSummary } from "../hosts/git-host-access";
import {
  browserSignIn,
  GIT_HOSTS,
  GitAccessOption,
  GitAccessSituation,
  GitHostId,
  gitHost,
  isGitHostId,
} from "../hosts/git-hosts";
import { GitSignInComponent } from "./git-sign-in.component";

export type GitAccessDialogData = {
  readonly situation: GitAccessSituation;
  /** Git just reported the credential it used for the host as rejected. */
  readonly rejected: boolean;
  /** The host is nobody's: the person says what is behind it, and it is remembered. */
  readonly askProvider: boolean;
  readonly onProvider: (provider: GitHostId) => void;
  /** Runs git against the host, which asks for name and password; null without a remote to run it on. */
  readonly onSignIn: (() => void) | null;
  /** Puts the command on the terminal's input line; a reason when the terminal refused. */
  readonly onInsert: (command: string) => Promise<string | null>;
};

/**
 * How to get git access to a host: the recommended way as numbered steps, the
 * others folded away below it. No shell command runs by itself: a command goes on the terminal's input line (and
 * the dialog closes, so the person can run it) or into the clipboard.
 */
@Component({
  selector: "app-git-access-dialog",
  standalone: true,
  imports: [GitSignInComponent, NgTemplateOutlet, ActionComponent, ActionIconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="access">
      @if (data.rejected) {
        <p class="refusal">
          {{ situation().host }} does not accept the login git has stored.
        </p>
      } @else {
        <p class="text">{{ summary() }}</p>
      }
      @if (data.askProvider) {
        <label class="provider">
          <span>This server runs</span>
          <select (change)="chooseProvider(select.value)" #select>
            @for (host of hosts; track host.id) {
              <option [value]="host.id" [selected]="host.id === situation().provider">
                {{ host.id === "other" ? "Something else / not sure" : host.label }}
              </option>
            }
          </select>
        </label>
      }
      @if (elsewhere(); as machine) {
        <section class="option">
          <h3 class="title">Sign in on {{ machine }}</h3>
          <p class="text subtle">
            Git runs on {{ machine }} and uses the logins of that machine.
            Sign in to {{ situation().host }} in Cogno there.
          </p>
        </section>
      } @else if (signIn(); as signIn) {
        <section class="option">
          <h3 class="title">Sign in in the browser</h3>
          <p class="text subtle">
            Cogno keeps the sign-in in your system's keychain. It works here and in the terminal.
          </p>
          <app-git-sign-in
            [origin]="signIn.origin"
            [label]="hostLabel()"
            [provider]="signIn.provider"
          ></app-git-sign-in>
        </section>
      } @else if (options()[0]; as recommended) {
        <ng-container [ngTemplateOutlet]="way" [ngTemplateOutletContext]="{ $implicit: recommended }" />
      }
      @if (otherWays().length > 0) {
        <details>
          <summary>Other ways to sign in</summary>
          <div class="others">
            @for (option of otherWays(); track option.title) {
              <ng-container [ngTemplateOutlet]="way" [ngTemplateOutletContext]="{ $implicit: option }" />
            }
          </div>
        </details>
      }
      @if (refusal()) {
        <p class="refusal">{{ refusal() }}</p>
      }
    </div>

    <ng-template #way let-option>
      <section class="option">
        <h3 class="title">{{ option.title }}</h3>
        <p class="text subtle">{{ option.detail }}</p>
        <ol class="steps">
          @for (step of option.steps; track step.title) {
            <li>
              <div class="step">
                <span class="step-title">{{ step.title }}</span>
                <span class="text subtle">{{ step.detail }}</span>
                @if (step.link; as link) {
                  <div>
                    <button type="button" class="button" (click)="opener.openUrl(link.url)">
                      {{ link.label }}
                    </button>
                  </div>
                }
                @for (command of step.commands; track command) {
                  <div class="command">
                    <code>{{ command }}</code>
                    <button type="button" class="button" (click)="insert(command)">To terminal</button>
                    <app-action #copy="appAction">
                      <button type="button" class="button" (click)="copy.run(copier(command))">
                        <app-action-icon [action]="copy"></app-action-icon>
                        {{ copy.says("Copy", "Copied") }}
                      </button>
                    </app-action>
                  </div>
                }
                @if (step.signsIn && data.onSignIn) {
                  <div>
                    <button type="button" class="button primary" (click)="signInNow()">Sign in…</button>
                  </div>
                }
              </div>
            </li>
          }
        </ol>
      </section>
    </ng-template>
  `,
  styles: [
    `
      .access {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
        min-width: min(34rem, calc(100vw - 2rem));
        max-height: 70vh;
        overflow: auto;
      }
      .provider {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        white-space: nowrap;
      }
      select {
        background: var(--background-color);
        color: var(--foreground-color);
        border: 1px solid color-mix(in srgb, var(--theme-lighten-color) calc(var(--background-mix-unit) * var(--mix-step-2)), var(--background-color));
        border-radius: var(--button-border-radius);
        padding: 0.3rem 0.5rem;
        font: inherit;
      }
      .text,
      .refusal {
        margin: 0;
        line-height: 1.5;
      }
      .option {
        display: flex;
        flex-direction: column;
        gap: 0.4rem;
        padding: 0.6rem 0.75rem;
        border: 1px solid color-mix(in srgb, var(--theme-lighten-color) calc(var(--background-mix-unit) * var(--mix-step-2)), var(--background-color));
        border-radius: var(--button-border-radius);
      }
      .title {
        margin: 0;
        font-size: 1em;
        font-weight: 600;
      }
      .steps,
      .others {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
      }
      .steps {
        margin: 0.3rem 0 0;
        padding-left: 1.5rem;
      }
      .step {
        display: flex;
        flex-direction: column;
        gap: 0.3rem;
      }
      .others {
        padding-top: 0.75rem;
      }
      .step-title {
        font-weight: 500;
      }
      .subtle {
        color: color-mix(in srgb, var(--foreground-color) var(--opacity-strong), transparent);
      }
      .command {
        display: flex;
        align-items: center;
        gap: 0.5rem;
      }
      code {
        flex: 1;
        min-width: 0;
        overflow-wrap: anywhere;
        padding: 0.3rem 0.5rem;
        border-radius: var(--button-border-radius);
        background: color-mix(in srgb, var(--theme-lighten-color) calc(var(--background-mix-unit) * var(--mix-step-2)), var(--background-color));
        font-family: var(--terminal-font-family, monospace);
        font-size: 0.9em;
      }
      .refusal {
        color: var(--color-error);
      }
    `,
  ],
})
export class GitAccessDialogComponent {
  readonly hosts = GIT_HOSTS;
  readonly situation: WritableSignal<GitAccessSituation>;
  readonly summary: Signal<string>;
  readonly options: Signal<ReadonlyArray<GitAccessOption>>;
  /** How Cogno signs in to this host itself, and under which origin; null where it does not. */
  readonly signIn: Signal<{ readonly origin: string; readonly provider: SignInProvider } | null>;
  /** The other machine to sign in on: git runs there and asks for a login. */
  readonly elsewhere: Signal<string | null>;
  readonly hostLabel: Signal<string>;
  /** What is folded away: every way but the one shown openly. */
  readonly otherWays: Signal<ReadonlyArray<GitAccessOption>>;
  /** Why the last command did not reach the terminal. */
  readonly refusal = signal<string | null>(null);

  constructor(
    readonly dialogRef: DialogRef<void>,
    @Inject(DIALOG_DATA) readonly data: GitAccessDialogData,
    readonly clipboard: ClipboardAccess,
    readonly opener: Opener,
  ) {
    this.situation = signal(data.situation);
    this.summary = computed(() => accessSummary(this.situation()));
    this.options = computed(() => accessOptions(this.situation()));
    this.elsewhere = computed(() => {
      const { machine, ssh } = this.situation();
      return ssh ? null : machine;
    });
    this.signIn = computed(() => {
      const { provider, host, origin, machine } = this.situation();
      // A sign-in made here is kept here: it would not reach git over there.
      if (machine) return null;
      const signIn = browserSignIn(gitHost(provider), host, origin);
      return origin && signIn ? { origin, provider: signIn } : null;
    });
    this.otherWays = computed(() =>
      this.elsewhere() || this.signIn() ? this.options() : this.options().slice(1),
    );
    this.hostLabel = computed(() => gitHost(this.situation().provider).label);
  }

  /** What the Copy button runs: puts `text` into the clipboard. */
  copier(text: string): () => Promise<void> {
    return () => this.clipboard.writeText(text);
  }

  chooseProvider(value: string): void {
    if (!isGitHostId(value)) return;
    this.situation.update((situation) => ({ ...situation, provider: value }));
    this.data.onProvider(value);
  }

  /** Git asks in a dialog of its own, so this one goes away. */
  signInNow(): void {
    this.dialogRef.close();
    this.data.onSignIn?.();
  }

  /** The command is on the line now: the dialog goes away so the person can run it. */
  async insert(command: string): Promise<void> {
    const refusal = await this.data.onInsert(command);
    this.refusal.set(refusal);
    if (!refusal) this.dialogRef.close();
  }
}
