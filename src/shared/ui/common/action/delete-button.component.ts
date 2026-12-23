import { ChangeDetectionStrategy, Component, input } from "@angular/core";
import { TooltipDirective } from "../tooltip/tooltip.directive";
import { ActionComponent } from "./action.component";
import { ActionIconComponent } from "./action-icon.component";

/**
 * The trash button of a line, the same in every place: it asks in place
 * first and answers as every control does (see ActionComponent). A press does
 * not reach the line it stands in. It takes no room of its own: inherited
 * styles on it (visibility while the line is hovered, say) reach the button,
 * and it keeps its own width in a flex line.
 */
@Component({
  selector: "app-delete-button",
  standalone: true,
  imports: [ActionComponent, ActionIconComponent, TooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { style: "display: contents" },
  styles: [
    `
      .button {
        flex: none;
      }
    `,
  ],
  template: `
    <app-action #action="appAction" [ask]="ask()">
      <button type="button" class="button icon-button" [appTooltip]="tooltip()"
              (click)="$event.stopPropagation(); action.run(work())">
        <app-action-icon [action]="action" name="mdiTrashCanOutline"></app-action-icon>
      </button>
    </app-action>
  `,
})
export class DeleteButtonComponent {
  /** The question asked in place, as "Delete?". */
  readonly ask = input.required<string>();
  readonly tooltip = input.required<string>();
  /** What runs once the question is answered with ✓. */
  readonly work = input.required<() => Promise<unknown>>();
}
