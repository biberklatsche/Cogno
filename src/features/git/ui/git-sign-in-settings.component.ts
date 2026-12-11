import { ChangeDetectionStrategy, Component, DestroyRef } from "@angular/core";
import {
  CopyEditDeleteComponent,
  IconComponent,
  SettingsEntriesComponent,
  SettingsEntryComponent,
  TooltipDirective,
} from "@cogno/shared/ui";
import { GitSignIns } from "../git-sign-ins.service";
import { BrowserSignInHost, browserSignInHosts } from "../hosts/git-hosts";

/**
 * In the settings, below the Git settings: where Cogno signs in for git in
 * the browser, whether it is signed in there, and the way in and out. The
 * same sign-ins the access dialog makes when git asks.
 */
@Component({
  selector: "app-git-sign-in-settings",
  standalone: true,
  imports: [
    CopyEditDeleteComponent,
    IconComponent,
    SettingsEntriesComponent,
    SettingsEntryComponent,
    TooltipDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-settings-entries
      title="Sign-ins"
      hint="Cogno signs in for git in the browser and keeps the sign-in in the system keychain."
    >
      @for (host of hosts; track host.origin) {
        <app-settings-entry
          [name]="host.label"
          [on]="signIns.status(host.origin) !== null"
          [note]="note(host)"
          [failure]="signIns.attempt(host.origin)?.failure"
        >
          @if (signIns.attempt(host.origin)?.waiting) {
            <button
              type="button"
              class="button icon-button"
              appTooltip="Cancel the sign-in"
              (click)="signIns.cancel(host.origin)"
            >
              <app-icon name="mdiClose"></app-icon>
            </button>
          } @else if (signIns.status(host.origin)) {
            <!-- Signing out asks once more, in place. -->
            <app-copy-edit-delete
              [enableEdit]="false"
              [deleteTooltip]="'Sign out of ' + host.label"
              (onEvent)="signIns.signOut(host.origin)"
            ></app-copy-edit-delete>
          } @else {
            <button
              type="button"
              class="button icon-button"
              [appTooltip]="'Sign in to ' + host.label"
              (click)="signIns.signIn(host.origin, host.provider)"
            >
              <app-icon name="mdiLogin"></app-icon>
            </button>
          }
        </app-settings-entry>
      }
    </app-settings-entries>
  `,
})
export class GitSignInSettingsComponent {
  readonly hosts = browserSignInHosts();

  constructor(
    readonly signIns: GitSignIns,
    destroyRef: DestroyRef,
  ) {
    // The block lives for one opening of the settings. Whoever closes them
    // backs out: a browser tab finished later must not sign in behind their back.
    destroyRef.onDestroy(() => {
      for (const host of this.hosts) this.signIns.cancel(host.origin);
    });
  }

  note(host: BrowserSignInHost): string | undefined {
    if (this.signIns.attempt(host.origin)?.waiting) return "Finish in your browser…";
    // Signed in or not, the dot says. Only how long is left to say.
    return this.signIns.status(host.origin)?.persistent === false ? "Until Cogno quits" : undefined;
  }
}
