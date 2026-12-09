import { ChangeDetectionStrategy, Component } from "@angular/core";
import { IconComponent } from "../../icons/icon/icon.component";

/**
 * The turning circle that says something is being worked on and nobody knows
 * for how long. It is sized like an icon: as tall as its place, or as its
 * owner sets width and height.
 */
@Component({
  selector: "app-spinner",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [IconComponent],
  host: { role: "status", "aria-label": "Loading" },
  template: `<app-icon name="mdiLoading"></app-icon>`,
  styles: [
    `
      :host {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        height: 100%;
        aspect-ratio: 1;
        animation: app-spinner-turn 1s linear infinite;
      }

      app-icon {
        width: 100%;
      }

      @keyframes app-spinner-turn {
        to {
          transform: rotate(360deg);
        }
      }
    `,
  ],
})
export class SpinnerComponent {}
