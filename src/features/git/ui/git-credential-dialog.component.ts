import {
  ChangeDetectionStrategy,
  Component,
  computed,
  Inject,
  signal,
  WritableSignal,
} from "@angular/core";
import { ProcessCredentialAnswer } from "@cogno/core/api/command-runner-port";
import { Opener, SignInProvider } from "@cogno/platform";
import { DIALOG_DATA, DialogRef } from "@cogno/shared/ui";
import { GitSignInComponent } from "./git-sign-in.component";
import { GIT_SHARED_STYLES } from "./git-styles";

export type GitCredentialDialogData = {
  /** `https://host[:port]`, as git asked for it. */
  readonly origin: string;
  /** The user the remote's url names; the person may enter another. */
  readonly username: string | null;
  /** The host just rejected the login before this one. */
  readonly rejected: boolean;
  /** The provider's name, for the sign-in button. */
  readonly label: string;
  /** How to sign in in the browser; null where Cogno cannot. */
  readonly provider: SignInProvider | null;
  /**
   * Which token to create, where the host takes nothing else; one sentence, no
   * trailing period. Null where a password may do, as on a self-managed server.
   */
  readonly token: string | null;
  /** The page that creates one; null where it is not known. */
  readonly tokenPage: string | null;
};

/** The answer for git, or `"other"`: the person wants to see the other ways in. */
export type GitCredentialDialogResult = ProcessCredentialAnswer | "other";

/**
 * Git needs credentials for a host and no helper had any. One click signs in
 * in the browser where Cogno can; a name and a password or token typed here go
 * to git as they are, and to the keychain if the person wants that. Dismissing refuses the request, and git fails without asking on.
 */
@Component({
  selector: "app-git-credential-dialog",
  standalone: true,
  imports: [GitSignInComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="credential">
      @if (data.rejected) {
        <p class="rejected" role="alert">
          Sign-in failed. Check your username and {{ data.token ? "token" : "password or token" }}.
        </p>
      }
      @if (data.provider; as provider) {
        <app-git-sign-in
          [origin]="data.origin"
          [label]="data.label"
          [provider]="provider"
          [asked]="true"
          (signedIn)="dialogRef.close({ kind: 'signed_in' })"
        ></app-git-sign-in>
        <p class="or">or use an access token</p>
      }
      <form class="typed" (submit)="$event.preventDefault(); useTyped()">
        <label>
          <span>Username</span>
          <input
            #username
            class="text-input"
            type="text"
            spellcheck="false"
            autocomplete="off"
            autocapitalize="off"
            [value]="name()"
            (input)="name.set(username.value)"
          />
        </label>
        <label>
          <span>{{ data.token ? "Access token" : "Password or access token" }}</span>
          <input
            #password
            class="text-input"
            type="password"
            autocomplete="off"
            [value]="secret()"
            (input)="secret.set(password.value)"
          />
        </label>
        <p class="hint">
          {{ data.token ? data.token + "." : "Some servers only accept a token." }}
          @if (data.tokenPage; as page) {
            <button type="button" class="link" (click)="opener.openUrl(page)">Create a token</button>
          }
        </p>
        @if (canRemember) {
          <label class="remember">
            <input #keep type="checkbox" [checked]="remember()" (change)="remember.set(keep.checked)" />
            <span>Remember me</span>
            <span class="hint">in your system's keychain</span>
          </label>
        } @else {
          <p class="hint">Cogno does not save it: the connection is not encrypted.</p>
        }
        @if (!canRemember || !remember()) {
          <p class="hint">
            Cogno forgets it after an hour. If git has a credential helper of its own, that one may
            still save it.
          </p>
        }
        <div class="actions">
          <button type="button" class="button" (click)="dialogRef.close('other')">Other ways…</button>
          <span class="spacer"></span>
          <button type="button" class="button" (click)="dialogRef.close()">Cancel</button>
          <button type="submit" class="button" [class.primary]="!data.provider" [disabled]="!complete()">
            Sign in
          </button>
        </div>
      </form>
    </div>
  `,
  styles: [
    GIT_SHARED_STYLES,
    `
      .credential,
      .typed {
        display: flex;
        flex-direction: column;
        gap: 0.75rem;
      }
      .credential {
        min-width: min(28rem, calc(100vw - 2rem));
      }
      .or,
      .hint,
      .rejected {
        margin: 0;
        line-height: 1.5;
        color: color-mix(in srgb, var(--foreground-color) var(--opacity-strong), transparent);
      }
      .or {
        padding-top: 0.75rem;
        border-top: 1px solid var(--git-border);
      }
      .rejected {
        color: var(--color-error);
      }
      .link {
        padding: 0;
        border: none;
        background: none;
        color: var(--highlight-color);
        font: inherit;
        text-decoration: underline;
        cursor: pointer;
      }
      label {
        display: flex;
        flex-direction: column;
        gap: 0.3rem;
      }
      .remember {
        flex-direction: row;
        align-items: center;
        gap: 0.5rem;
      }
      .remember input {
        margin: 0;
        accent-color: var(--highlight-color);
      }
      .actions {
        display: flex;
        align-items: center;
        gap: 0.75rem;
      }
      .spacer {
        flex: 1;
      }
    `,
  ],
})
export class GitCredentialDialogComponent {
  readonly name: WritableSignal<string>;
  readonly secret = signal("");
  readonly remember = signal(true);
  /** The backend keeps a login for https only: over http anybody on the way reads it. */
  readonly canRemember: boolean;
  /** A host takes no token without a name next to it. */
  readonly complete = computed(() => this.name().trim() !== "" && this.secret() !== "");

  constructor(
    readonly dialogRef: DialogRef<GitCredentialDialogResult>,
    @Inject(DIALOG_DATA) readonly data: GitCredentialDialogData,
    readonly opener: Opener,
  ) {
    this.name = signal(data.username ?? "");
    this.canRemember = data.origin.startsWith("https://");
  }

  useTyped(): void {
    if (!this.complete()) return;
    this.dialogRef.close({
      kind: "typed",
      username: this.name().trim(),
      password: this.secret(),
      remember: this.canRemember && this.remember(),
    });
  }
}
