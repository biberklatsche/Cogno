import { ChangeDetectionStrategy, Component, input } from "@angular/core";

/** On which other machine something runs. */
@Component({
  selector: "app-machine-badge",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: "{{ name() }}",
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
  `,
})
export class MachineBadgeComponent {
  readonly name = input.required<string>();
}
