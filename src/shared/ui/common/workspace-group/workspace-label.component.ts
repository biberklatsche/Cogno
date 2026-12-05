import { ChangeDetectionStrategy, Component, Input } from "@angular/core";

/**
 * What stands for a workspace wherever something is grouped by it: its
 * colour dot and its name. One without a colour keeps the dot's place.
 *
 * The inputs are decorators, not signals: the component is rendered in tests
 * without the compiler that signal inputs need.
 */
@Component({
  selector: "app-workspace-label",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { "[style.--workspace-color]": "color ? 'var(--color-' + color + ')' : null" },
  template: `
    <span class="dot"></span>
    <span class="name">{{ name }}</span>
  `,
  styles: `
    :host {
      display: flex;
      align-items: center;
      gap: 0.4rem;
      min-width: 0;
      font-size: 0.8rem;
    }

    .dot {
      width: 8px;
      height: 8px;
      border-radius: 2px;
      flex-shrink: 0;
      opacity: 0.75;
      background-color: var(--workspace-color);
    }

    .name {
      font-weight: 500;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      opacity: 0.75;
    }
  `,
})
export class WorkspaceLabelComponent {
  @Input({ required: true }) name = "";
  /** Colour name of the workspace. */
  @Input() color: string | undefined;
}
