import { ChangeDetectionStrategy, Component, input } from "@angular/core";

/**
 * Whether a thing is on, as its dot says it: on (green), off (grey) or on its
 * way (pulsing).
 */
export type StatusDotState = "on" | "off" | "pending";

/**
 * The dot before a thing's name that says whether it is on. Everything that
 * says so in a list says it with this dot, so it looks the same everywhere.
 */
@Component({
  selector: "app-status-dot",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    "aria-hidden": "true",
    "[class.on]": "state() === 'on'",
    "[class.pending]": "state() === 'pending'",
  },
  template: ``,
  styles: `
    :host {
      flex: none;
      display: inline-block;
      width: 0.45rem;
      height: 0.45rem;
      border-radius: 50%;
      background: color-mix(in srgb, var(--foreground-color) var(--opacity-subtle), transparent);
    }
    :host(.on) {
      background: var(--color-success);
    }
    :host(.pending) {
      background: var(--color-warning);
      animation: app-status-dot-pulse 1.2s ease-in-out infinite alternate;
    }
    @keyframes app-status-dot-pulse {
      to {
        opacity: 0.35;
      }
    }
  `,
})
export class StatusDotComponent {
  readonly state = input<StatusDotState>("off");
}
