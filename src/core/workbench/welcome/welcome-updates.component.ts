import { ChangeDetectionStrategy, Component, model } from "@angular/core";
import { Opener } from "@cogno/platform/opener";

/** The welcome screen's updates step: whether Cogno goes online to look for a new version. */
@Component({
  selector: "app-welcome-updates",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="rows">
      <div class="row" [class.is-on]="check()">
        <label class="what">
          <input type="radio" name="welcome-updates" [checked]="check()" (change)="check.set(true)" />
          <span class="text">
            <span>Yes, look for updates</span>
            <small>You hear when a new version is ready.</small>
          </span>
        </label>
      </div>
      <div class="row" [class.is-on]="!check()">
        <label class="what">
          <input type="radio" name="welcome-updates" [checked]="!check()" (change)="check.set(false)" />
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
  `,
  styleUrls: ["./welcome-rows.css"],
  styles: [
    `
      .sent {
        margin-top: 14px;
        color: color-mix(in srgb, var(--foreground-color) 65%, transparent);

        .link {
          padding: 0;
          border: none;
          background: none;
          color: var(--highlight-color);
          font: inherit;
          text-decoration: underline;
        }
      }
    `,
  ],
})
export class WelcomeUpdatesComponent {
  /** Whether Cogno looks for updates. */
  readonly check = model.required<boolean>();

  constructor(private readonly opener: Opener) {}

  protected openPrivacy(): void {
    void this.opener.openUrl("https://cogno.rocks/privacy/");
  }
}
