import { ChangeDetectionStrategy, Component, computed, input } from "@angular/core";
import { Icon } from "../../icon";
import { IconComponent } from "../../icons/icon/icon.component";

/**
 * What another machine is to something of this window:
 * - `runs`: it runs there.
 * - `shows`: it is shown there right now. Muted, behind an arrow; that machine
 *   may have no name.
 * - `missing`: it belongs there and is not to be had, as when that machine is
 *   not connected. An empty outline, behind a broken link.
 */
export type MachineBadgeKind = "runs" | "shows" | "missing";

const ICONS: Partial<Record<MachineBadgeKind, Icon>> = {
  shows: "mdiArrowTopRight",
  missing: "mdiLinkVariantOff",
};

/**
 * Names another machine, and by its look what that one is to what it stands at.
 * Where there is no room for the name, `--machine-name-display: none` leaves
 * the icon.
 */
@Component({
  selector: "app-machine-badge",
  standalone: true,
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { "[class]": "kind()" },
  template: `@if (icon(); as icon) {<app-icon [name]="icon"></app-icon>}@if (name()) {<span>{{ name() }}</span>}`,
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

    :host(.shows),
    :host(.missing) {
      color: color-mix(in srgb, var(--foreground-color) var(--opacity-strong), transparent);
      background: color-mix(in srgb, var(--foreground-color) 12%, transparent);
    }

    /* Drawn inside its box: as high as the others. */
    :host(.missing) {
      background: none;
      outline: 1px dashed color-mix(in srgb, var(--foreground-color) var(--opacity-subtle), transparent);
      outline-offset: -1px;
    }

    span {
      display: var(--machine-name-display, inline);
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
  readonly kind = input<MachineBadgeKind>("runs");

  protected readonly icon = computed((): Icon | undefined => ICONS[this.kind()]);
}
