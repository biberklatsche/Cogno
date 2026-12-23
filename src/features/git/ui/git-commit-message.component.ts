import { ChangeDetectionStrategy, Component, computed, input, output } from "@angular/core";
import { TooltipDirective } from "@cogno/shared/ui";
import { splitCommitMessage } from "../model/git-parsers";
import { GIT_SHARED_STYLES } from "./git-styles";

/** The message of a commit or stash, as a boxed text; a click on the last commit's asks to amend it. */
@Component({
  selector: "app-git-commit-message",
  standalone: true,
  imports: [TooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="message" [class.editable]="canAmend()" [attr.tabindex]="canAmend() ? 0 : null"
         [appTooltip]="canAmend() ? 'Click to amend this commit' : ''"
         (click)="click()" (keydown.enter)="ask()">
      <div class="subject">{{ parts().summary }}</div>
      @if (parts().description; as body) {
        <pre class="body">{{ body }}</pre>
      }
    </div>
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
    `,
  ],
})
export class GitCommitMessageComponent {
  readonly message = input.required<string>();
  readonly canAmend = input.required<boolean>();
  readonly amend = output<void>();

  readonly parts = computed(() => splitCommitMessage(this.message()));

  /** A click asks to amend, unless it ended a selection of the text. */
  click(): void {
    if (window.getSelection()?.isCollapsed ?? true) this.ask();
  }

  ask(): void {
    if (this.canAmend()) this.amend.emit();
  }
}
