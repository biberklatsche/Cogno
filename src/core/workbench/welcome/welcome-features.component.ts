import { ChangeDetectionStrategy, Component, input, model } from "@angular/core";
import { WelcomeRequest } from "./welcome.service";

/** The welcome screen's features step: every feature on, the user unchecks what they don't need. */
@Component({
  selector: "app-welcome-features",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="rows two-columns">
      @for (feature of features(); track feature.configPath) {
        @let isOn = !off().has(feature.configPath);
        <div class="row" [class.is-on]="isOn">
          <label class="what">
            <input type="checkbox" [checked]="isOn" (change)="toggle(feature.configPath, $event)" />
            <span class="text">
              <span>{{ feature.title }}</span>
              <small>{{ feature.description }}</small>
            </span>
          </label>
        </div>
      }
    </div>
  `,
  styleUrls: ["./welcome-rows.css"],
})
export class WelcomeFeaturesComponent {
  readonly features = input.required<WelcomeRequest["features"]>();
  /** The `configPath` of each feature the user unchecked. */
  readonly off = model<ReadonlySet<string>>(new Set());

  protected toggle(configPath: string, event: Event): void {
    const off = new Set(this.off());
    if ((event.target as HTMLInputElement).checked) {
      off.delete(configPath);
    } else {
      off.add(configPath);
    }
    this.off.set(off);
  }
}
