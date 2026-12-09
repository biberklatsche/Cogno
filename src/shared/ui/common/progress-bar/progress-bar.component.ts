import { ChangeDetectionStrategy, Component, Input } from "@angular/core";

/**
 * The bar that says how far something is: filled to `value` percent, or
 * running through while nobody knows how far (`indeterminate`). It is the
 * track itself, as wide as its place; its owner puts it there.
 */
@Component({
  selector: "app-progress-bar",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    role: "progressbar",
    "[class.indeterminate]": "indeterminate",
    "[attr.aria-valuenow]": "indeterminate ? null : value",
  },
  template: `<span class="bar" [style.width.%]="indeterminate ? null : value"></span>`,
  styles: [
    `
      :host {
        display: block;
        height: 2px;
        overflow: hidden;
        background: color-mix(in srgb, var(--highlight-color) 18%, transparent);
      }

      .bar {
        display: block;
        height: 100%;
        background: var(--highlight-color);
        transition: width 120ms ease-out;
      }

      :host(.indeterminate) .bar {
        width: 35%;
        animation: app-progress-bar-run 1s linear infinite;
      }

      @keyframes app-progress-bar-run {
        from {
          transform: translateX(-120%);
        }
        to {
          transform: translateX(320%);
        }
      }
    `,
  ],
})
export class ProgressBarComponent {
  /** How far, in percent. */
  @Input() value = 0;
  @Input() indeterminate = false;
}
