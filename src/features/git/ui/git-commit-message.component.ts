import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  effect,
  input,
  linkedSignal,
  model,
  viewChild,
} from "@angular/core";
import { ActionComponent, ActionIconComponent, TooltipDirective } from "@cogno/shared/ui";
import { splitCommitMessage } from "../model/git-parsers";
import { GIT_SHARED_STYLES } from "./git-styles";

/** What amends the last commit with a new message; false when it failed. */
export type GitAmend = (summary: string, description: string) => Promise<boolean>;

/**
 * The message of a commit or stash, as a boxed text. The last commit's is
 * changed in place: a click turns the box into the fields, with the button
 * that amends below. Whether it is being changed is the panel's, so its
 * Escape can end it.
 */
@Component({
  selector: "app-git-commit-message",
  standalone: true,
  imports: [ActionComponent, ActionIconComponent, TooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (editing() && amend()) {
      <form class="edit" (submit)="$event.preventDefault(); amendAction.run(save)"
            (keydown.escape)="$event.stopPropagation(); editing.set(false)">
        <div class="message-fields">
          <input #summaryField class="summary" type="text" placeholder="Commit summary" spellcheck="false"
                 [value]="summary()" (input)="summary.set(value($event))" />
          <textarea class="description" placeholder="Description"
                    [value]="description()" (input)="description.set(value($event))"></textarea>
        </div>
        <div class="commit-actions">
          <app-action #amendAction="appAction">
            <button type="submit" class="button commit commit-button"
                    [disabled]="!summary().trim() || amendAction.status() === 'busy'">
              <app-action-icon [action]="amendAction"></app-action-icon>
              {{ amendAction.says("Amend Commit", "Amended") }}
            </button>
          </app-action>
          <button type="button" class="button" [disabled]="amendAction.status() === 'busy'"
                  (click)="editing.set(false)">Cancel</button>
        </div>
      </form>
    } @else {
      <div class="message" [class.editable]="amend()" [attr.tabindex]="amend() ? 0 : null"
           [appTooltip]="amend() ? 'Click to amend this commit' : ''"
           (click)="click()" (keydown.enter)="start()">
        <div class="subject">{{ parts().summary }}</div>
        @if (parts().description; as body) {
          <pre class="body">{{ body }}</pre>
        }
      </div>
    }
  `,
  styles: [
    GIT_SHARED_STYLES,
    `
      :host { display: block; flex: 0 0 auto; }
      /* Scrolls after a few lines. */
      .message {
        max-height: calc(6 * 1.5em + 2 * var(--git-gutter));
        overflow: auto;
        margin: var(--git-gutter);
        padding: var(--git-gutter);
        line-height: 1.5;
        background: var(--git-hover);
        border: 1px solid var(--git-border);
        border-radius: var(--button-border-radius);
      }
      .message.editable { cursor: text; }
      .message.editable:hover, .message.editable:focus-visible {
        outline: none;
        border-color: var(--highlight-color);
      }
      .subject { white-space: pre-wrap; word-break: break-word; }
      .body {
        margin: 0.5rem 0 0;
        white-space: pre-wrap;
        word-break: break-word;
        font: inherit;
        color: var(--git-subtle);
      }
      /* The fields and the buttons below, where the box was. */
      .edit {
        display: flex;
        flex-direction: column;
        gap: 0.4rem;
        margin: var(--git-gutter);
      }
    `,
  ],
})
export class GitCommitMessageComponent {
  readonly message = input.required<string>();
  /** Set only for the last commit, the one that can be amended. */
  readonly amend = input<GitAmend | null>(null);
  readonly editing = model(false);

  private readonly summaryField = viewChild<ElementRef<HTMLInputElement>>("summaryField");

  readonly parts = computed(() => splitCommitMessage(this.message()));
  /** The fields start with the message as it is, each time it is changed again. */
  readonly summary = linkedSignal({
    source: () => ({ editing: this.editing(), parts: this.parts() }),
    computation: ({ parts }) => parts.summary,
  });
  readonly description = linkedSignal({
    source: () => ({ editing: this.editing(), parts: this.parts() }),
    computation: ({ parts }) => parts.description,
  });

  constructor() {
    effect(() => this.summaryField()?.nativeElement.focus());
  }

  /** A click starts changing the message, unless it ended a selection of the text. */
  click(): void {
    if (window.getSelection()?.isCollapsed ?? true) this.start();
  }

  start(): void {
    if (this.amend()) this.editing.set(true);
  }

  /** What the Amend button runs. */
  readonly save = async (): Promise<boolean> =>
    (await this.amend()?.(this.summary(), this.description())) ?? false;

  value(event: Event): string {
    return (event.target as HTMLInputElement | HTMLTextAreaElement).value;
  }
}
