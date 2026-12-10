import { ChangeDetectionStrategy, Component, input, output } from "@angular/core";
import { Theme, themes } from "@cogno/core/infrastructure/config/themes";

/**
 * The themes as tiles, each a small terminal in its own colours. Shown at the
 * first start and in the settings.
 */
@Component({
  selector: "app-theme-picker",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @for (theme of themes; track theme.name) {
      <button type="button" class="tile" [attr.aria-pressed]="theme === selected()" (click)="picked.emit(theme)">
        <span
          class="shot"
          [style.--tile-background]="'#' + theme.colors.background"
          [style.--tile-foreground]="'#' + theme.colors.foreground"
          [style.--tile-highlight]="'#' + theme.colors.highlight"
          [style.--tile-red]="'#' + theme.colors.red"
          [style.--tile-green]="'#' + theme.colors.green"
          [style.--tile-yellow]="'#' + theme.colors.yellow"
          [style.--tile-blue]="'#' + theme.colors.blue"
          [style.--tile-magenta]="'#' + theme.colors.magenta"
          ><span class="line"><span class="blue">~/projects</span>&nbsp;<span class="magenta">main</span></span>
          <span class="line">$ npm test</span>
          <span class="line">&nbsp;<span class="green">✓</span> 24 passed</span>
          <span class="line">&nbsp;<span class="yellow">!</span> 1&nbsp;<span class="red">failed</span>&nbsp;<span class="cursor"></span></span
        ></span>
        <span class="name"><i></i>{{ theme.name }}</span>
      </button>
    }
  `,
  styles: [
    `
      :host {
        display: grid;
        grid-template-columns: repeat(auto-fill, minmax(150px, 1fr));
        gap: 10px;
      }

      .tile {
        display: flex;
        flex-direction: column;
        gap: 6px;
        padding: 0;
        border: none;
        background: none;
        color: inherit;
        font: inherit;
        text-align: left;
      }

      .shot {
        display: block;
        height: 96px;
        padding: 8px 10px;
        box-sizing: border-box;
        overflow: hidden;
        white-space: nowrap;
        border: 1px solid var(--frame-border-color);
        border-radius: var(--frame-border-radius);
        background: var(--tile-background);
        color: var(--tile-foreground);
        font: 11px/1.5 var(--font-family);
      }

      .line {
        display: block;
      }

      .red { color: var(--tile-red); }
      .green { color: var(--tile-green); }
      .yellow { color: var(--tile-yellow); }
      .blue { color: var(--tile-blue); }
      .magenta { color: var(--tile-magenta); }

      .cursor {
        display: inline-block;
        width: 4px;
        height: 1.1em;
        vertical-align: text-bottom;
        background: var(--tile-highlight);
      }

      .name {
        display: flex;
        align-items: center;
        gap: 6px;
        color: color-mix(in srgb, var(--foreground-color) 65%, transparent);

        i {
          width: 8px;
          height: 8px;
          border-radius: 50%;
          border: 1px solid currentColor;
        }
      }

      .tile:hover .shot {
        border-color: var(--hover-border-color);
      }

      .tile[aria-pressed="true"] {
        .shot {
          border-color: var(--highlight-color);
          box-shadow: 0 0 0 1px var(--highlight-color);
        }

        .name {
          color: var(--foreground-color);
          font-weight: 600;

          i {
            background: var(--highlight-color);
            border-color: var(--highlight-color);
          }
        }
      }
    `,
  ],
})
export class ThemePickerComponent {
  readonly selected = input.required<Theme>();
  readonly picked = output<Theme>();

  protected readonly themes = themes;
}
