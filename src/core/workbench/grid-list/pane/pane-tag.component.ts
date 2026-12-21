import { ChangeDetectionStrategy, Component, input, output } from "@angular/core";
import { IconComponent, TooltipDirective } from "@cogno/shared/ui";
import { PaneTag } from "./pane-tag";

/** The pane header's word on the other Cognos at its shell, and what to do about it. */
@Component({
  selector: "app-pane-tag",
  standalone: true,
  imports: [IconComponent, TooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { "[class]": "tag().kind" },
  template: `
    <app-icon [name]="tag().kind === 'typing' ? 'mdiKeyboard' : 'mdiEyeOutline'"></app-icon>
    <span class="tag-text" [appTooltip]="tag().hint">{{ tag().text }}</span>
    <button type="button" class="button" (mousedown)="$event.stopPropagation()" (click)="$event.stopPropagation(); act.emit()">
      {{ tag().kind === 'typing' ? 'Take over' : 'Stop' }}
    </button>
  `,
  styles: `
    /* Who types and who reads along, as a machine badge whose icon says what
       that machine does. It keeps its name; the title gives way. */
    :host {
      flex: 0 1 auto;
      min-width: 0;
      box-sizing: border-box;
      height: 20px;
      padding: 0 2px 0 8px;
      display: flex;
      align-items: center;
      gap: 6px;
      border-radius: 999px;
      font-size: 0.75rem;
      user-select: none;
    }

    app-icon {
      flex: none;
      width: 0.9rem;
      height: 0.9rem;
    }

    .tag-text {
      min-width: 0;
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
    }

    .button {
      flex: none;
      height: 16px;
      min-height: 0;
      padding: 0 8px;
      border-radius: 999px;
      font-size: 0.75rem;
      line-height: 1;
    }

    /* Here it is typed into: who reads along is named, quietly. */
    :host(.reading) {
      color: var(--highlight-color);
      background: color-mix(in srgb, var(--highlight-color) 16%, transparent);
    }

    /* Here it is only read: whoever types is named, strong. */
    :host(.typing) {
      color: var(--background-color);
      background: color-mix(in srgb, var(--highlight-color) 85%, var(--background-color));
      font-weight: 600;
    }
  `,
})
export class PaneTagComponent {
  readonly tag = input.required<PaneTag>();
  /** The button was pressed. */
  readonly act = output<void>();
}
