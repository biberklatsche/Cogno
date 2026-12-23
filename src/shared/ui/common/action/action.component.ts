import { ChangeDetectionStrategy, Component, input, OnDestroy, signal } from "@angular/core";
import { IconComponent } from "../../icons/icon/icon.component";
import { TooltipDirective } from "../tooltip/tooltip.directive";

/** How long a control says it is done. */
export const ACTION_DONE_SHOWN_FOR_MS = 1500;

type ActionStatus = "idle" | "asking" | "busy" | "done";

/**
 * What a control answers when it is pressed, the same in every place: while
 * the work runs a spinner stands in its icon's place, then a check mark, and
 * the label says what happened, for a moment. With `ask`, an action that can't
 * be undone first asks in place, the question and ✓ / ✕ standing where the
 * control stood; leaving it or Esc is ✕.
 *
 * It wraps the control and takes no room of its own (`display: contents`):
 *
 *   <app-action #push="appAction">
 *     <button (click)="push.run(pushBranch)">
 *       <app-action-icon [action]="push" name="mdiCloudUploadOutline" />
 *       {{ push.says("Push", "Pushed") }}
 *     </button>
 *   </app-action>
 *
 * A failure confirms nothing: the place that ran the work says why.
 */
@Component({
  selector: "app-action",
  standalone: true,
  exportAs: "appAction",
  imports: [IconComponent, TooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  // Esc anywhere is ✕: the control pressed is gone once the question shows,
  // so focus is no longer inside it.
  host: { style: "display: contents", "(document:keydown.escape)": "cancel()" },
  template: `
    @if (status() === "asking") {
      <span class="ask" (mouseleave)="cancel()" (keydown.escape)="cancel()">
        <span class="question">{{ ask() }}</span>
        <button type="button" class="button icon-button" appTooltip="Yes"
                (click)="confirm(); $event.stopPropagation()">
          <app-icon name="mdiCheck"></app-icon>
        </button>
        <button type="button" class="button icon-button" appTooltip="No"
                (click)="cancel(); $event.stopPropagation()">
          <app-icon name="mdiClose"></app-icon>
        </button>
      </span>
    } @else {
      <ng-content></ng-content>
    }
  `,
  styles: [
    `
      .ask {
        flex: none;
        display: inline-flex;
        align-items: center;
        gap: 2px;
      }
      .question {
        margin-right: 0.3rem;
        white-space: nowrap;
      }
    `,
  ],
})
export class ActionComponent implements OnDestroy {
  /** The question asked in place before the work runs, as "Delete?". */
  readonly ask = input<string>();
  readonly status = signal<ActionStatus>("idle");

  private asked?: () => Promise<unknown>;
  private doneShown?: ReturnType<typeof setTimeout>;
  private destroyed = false;

  /**
   * Runs `work`, after the question if there is one. `work` resolving to
   * `false`, or failing, is a failure. While it runs, another press does nothing.
   */
  run(work: () => Promise<unknown>): void {
    const status = this.status();
    if (status === "busy" || status === "asking") return;
    if (this.ask()) {
      this.asked = work;
      this.status.set("asking");
      return;
    }
    void this.perform(work);
  }

  /** ✓ on the question. */
  confirm(): void {
    const work = this.asked;
    this.asked = undefined;
    if (work) void this.perform(work);
  }

  /** ✕ on the question, leaving it, or Esc. */
  cancel(): void {
    if (this.status() !== "asking") return;
    this.asked = undefined;
    this.status.set("idle");
  }

  /** The label: what the control does, and once it is done, what it did. */
  says(label: string, done: string): string {
    return this.status() === "done" ? done : label;
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    clearTimeout(this.doneShown);
  }

  private async perform(work: () => Promise<unknown>): Promise<void> {
    clearTimeout(this.doneShown);
    this.status.set("busy");
    let succeeded: boolean;
    try {
      succeeded = (await work()) !== false;
    } catch {
      succeeded = false;
    }
    // The control may be gone by now, as a row whose process it ended.
    if (this.destroyed) return;
    if (!succeeded) {
      this.status.set("idle");
      return;
    }
    this.status.set("done");
    this.doneShown = setTimeout(() => this.status.set("idle"), ACTION_DONE_SHOWN_FOR_MS);
  }
}
