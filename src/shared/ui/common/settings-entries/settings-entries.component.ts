import { ChangeDetectionStrategy, Component, input } from "@angular/core";

/**
 * A list a feature shows in the settings for what is no config key (its
 * `settingsBlocks`): a title, a sentence on what it does, and one entry per
 * thing, each with its button. Every such list looks the same.
 */
@Component({
  selector: "app-settings-entries",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <h5 class="title">{{ title() }}</h5>
    @if (hint(); as hint) {
      <p class="hint">{{ hint }}</p>
    }
    <ul class="entries"><ng-content /></ul>
  `,
  styles: `
    :host {
      display: block;
    }
    .title {
      margin: 0;
      font-size: 1em;
      font-weight: 500;
    }
    .hint {
      margin: 0.25rem 0 0.5rem;
      font-size: 0.92em;
      line-height: 1.45;
      opacity: 0.7;
    }
    .entries {
      margin: 0;
      padding: 0;
      list-style: none;
    }
  `,
})
export class SettingsEntriesComponent {
  readonly title = input.required<string>();
  readonly hint = input<string>();
}

/**
 * One thing in a settings list: a dot for whether it is on (green) or off
 * (grey), its name, a note where the dot does not say enough, and its button
 * (content).
 */
@Component({
  selector: "app-settings-entry",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { role: "listitem" },
  template: `
    <span class="dot" [class.on]="on()"></span>
    <span class="name">{{ name() }}</span>
    @if (failure(); as failure) {
      <span class="failure">{{ failure }}</span>
    } @else if (note(); as note) {
      <span class="note">{{ note }}</span>
    }
    <ng-content />
  `,
  styles: `
    :host {
      display: flex;
      align-items: center;
      gap: 0.75rem;
      min-height: 2rem;
    }
    .dot {
      flex: none;
      width: 0.45rem;
      height: 0.45rem;
      margin-right: -0.25rem;
      border-radius: 50%;
      background: color-mix(in srgb, var(--foreground-color) var(--opacity-subtle), transparent);
    }
    .dot.on {
      background: var(--color-success);
    }
    .name {
      flex: 1;
      min-width: 0;
    }
    .note,
    .failure {
      font-size: 0.88em;
    }
    .note {
      opacity: 0.6;
    }
    .failure {
      color: var(--color-error);
    }
  `,
})
export class SettingsEntryComponent {
  readonly name = input.required<string>();
  /** It is on: added, signed in. The dot says it; the note need not. */
  readonly on = input(false);
  /** What the dot does not say, said quietly: "Until Cogno quits". */
  readonly note = input<string>();
  /** Why the last change did not happen; shown instead of the note. */
  readonly failure = input<string>();
}
