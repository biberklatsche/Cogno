import { ChangeDetectionStrategy, Component, computed, input } from "@angular/core";
import { Icon } from "../../icon";
import { IconComponent } from "../../icons/icon/icon.component";
import { SpinnerComponent } from "../spinner/spinner.component";
import { ActionComponent } from "./action.component";

/**
 * The one place in front of a control's label where it answers (see
 * ActionComponent): its own icon, a spinner while it works, a check mark when
 * it is done. A control without an icon shows nothing there until it works.
 * Sized like an icon: by its owner, or 1.2em.
 */
@Component({
  selector: "app-action-icon",
  standalone: true,
  imports: [IconComponent, SpinnerComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { "[class.empty]": "shows() === 'nothing'" },
  template: `
    @switch (shows()) {
      @case ("spinner") {
        <app-spinner></app-spinner>
      }
      @case ("done") {
        <app-icon class="done" name="mdiCheck"></app-icon>
      }
      @case ("icon") {
        <app-icon [name]="name()!"></app-icon>
      }
    }
  `,
  styles: [
    `
      :host {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex: none;
        height: 1.2em;
        aspect-ratio: 1;
      }
      :host(.empty) {
        display: none;
      }
      app-icon,
      app-spinner {
        width: 100%;
      }
      .done {
        color: var(--color-success);
      }
    `,
  ],
})
export class ActionIconComponent {
  readonly action = input.required<ActionComponent>();
  /** The control's own icon, if it has one. */
  readonly name = input<Icon>();
  /** Busy for a reason the action does not know, as a pull started from a menu. */
  readonly busy = input(false);

  readonly shows = computed(() => {
    const status = this.action().status();
    if (status === "busy" || this.busy()) return "spinner";
    if (status === "done") return "done";
    return this.name() ? "icon" : "nothing";
  });
}
