import { Component, EventEmitter, input, Output } from "@angular/core";
import { ColorName } from "../../../support";
import { TooltipDirective } from "../tooltip/tooltip.directive";

/** The colours a user can give a thing of their own, as the theme names them. */
const SELECTABLE_COLORS: ReadonlyArray<ColorName> = [
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
];

@Component({
  selector: "app-color-select",
  standalone: true,
  imports: [TooltipDirective],
  template: `
    <div class="color-grid">
      @if (showDefault()) {
        <button
          type="button"
          class="color-btn default-btn"
          (click)="onPick('default')"
          [appTooltip]="'default'"
        ></button>
      }
      @for (name of colors; track name) {
        <button
          type="button"
          class="color-btn"
          [style.background]="'var(--color-' + name + ')'"
          (click)="onPick(name)"
          [appTooltip]="name"
        >
          @if (name === selectedColorName()) {
            <div class="selector" [style.border-color]="'var(--color-' + name + ')'"></div>
          }
        </button>
      }
    </div>
  `,
  styles: [
    `
    :host { display: block; }
    .color-grid {
        display: flex;
        flex-direction: row;
        align-items: center;
        justify-content: space-between;
    }
    .color-btn {
      width: 14px;
      height: 14px;
      border: none;
        padding: 4px;
        box-sizing: border-box;
      border-radius: 50%;
        position: relative;
      opacity: 0.7;
        &:hover {opacity: 1;}
        &.default-btn {
            border: 1px solid color-mix(in srgb, var(--theme-lighten-color) calc(var(--background-mix-unit) * var(--mix-step-4)), var(--background-color));
            background-color: transparent;
        }
    }
    .selector {
        position: absolute;
        top: -3px;
        bottom: -3px;
        left: -3px;
        right: -3px;
        border-radius: 50%;
        border: 1px solid;
    }
    `,
  ],
})
export class ColorSelectComponent {
  @Output() colorSelected = new EventEmitter<ColorName>();
  selectedColorName = input<ColorName | undefined>();
  showDefault = input<boolean>(true);

  readonly colors = SELECTABLE_COLORS;

  onPick(name: ColorName | "default"): void {
    this.colorSelected.emit(name === "default" ? undefined : name);
  }
}
