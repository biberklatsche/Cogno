import { ChangeDetectionStrategy, Component, input } from "@angular/core";
import { IconComponent } from "../../icons/icon/icon.component";

/**
 * On which other machine something runs - or, with `shownThere`, on which one
 * something of this window is shown right now: muted, behind an arrow. That
 * one may have no name.
 */
@Component({
  selector: "app-machine-badge",
  standalone: true,
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { "[class.shown-there]": "shownThere()" },
  template: `@if (shownThere()) {<app-icon name="mdiArrowTopRight"></app-icon>}@if (name()) {<span>{{ name() }}</span>}`,
  styles: `
    :host {
      flex: none;
      max-width: 45%;
      padding: 0 6px;
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
      border-radius: 999px;
      font-size: 0.75rem;
      line-height: 17px;
      color: var(--highlight-color);
      background: color-mix(in srgb, var(--highlight-color) 16%, transparent);
    }

    :host(.shown-there) {
      color: color-mix(in srgb, var(--foreground-color) var(--opacity-strong), transparent);
      background: color-mix(in srgb, var(--foreground-color) 12%, transparent);
    }

    app-icon {
      width: 11px;
      height: 11px;
      vertical-align: -1px;
    }

    /* Only a name keeps its distance from the arrow; the arrow alone is centred. */
    app-icon + span {
      margin-left: 3px;
    }
  `,
})
export class MachineBadgeComponent {
  readonly name = input.required<string>();
  readonly shownThere = input(false);
}
