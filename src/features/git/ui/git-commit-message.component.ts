import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  effect,
  input,
  viewChild,
} from "@angular/core";
import { TooltipDirective } from "@cogno/shared/ui";
import { GitRepositoryService } from "../git-repository.service";
import { GitUiActions } from "../git-ui-actions.service";
import { GitViewState } from "../git-view-state.service";
import { splitCommitMessage } from "../model/git-parsers";
import { isInHistory } from "../model/git-reword";
import { GIT_SHARED_STYLES } from "./git-styles";

/** The message of a commit or stash; a click on a commit's edits it in place, as in GitKraken. */
@Component({
  selector: "app-git-commit-message",
  standalone: true,
  imports: [TooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (rewording(); as edit) {
      <form (submit)="$event.preventDefault(); updateMessage()">
        <div class="message-fields">
          <input #summaryField type="text" placeholder="Commit summary" spellcheck="false"
                 [disabled]="view.updatingMessage()" [value]="edit.summary" (keydown)="ignoreHeldEnter($event)"
                 (input)="view.rewording.set({ key: edit.key, sha: edit.sha, description: edit.description, summary: summaryField.value })" />
          <textarea #descriptionField class="description" placeholder="Description" rows="6"
                    [disabled]="view.updatingMessage()" [value]="edit.description"
                    (input)="view.rewording.set({ key: edit.key, sha: edit.sha, summary: edit.summary, description: descriptionField.value })"></textarea>
        </div>
        <div class="reword-actions">
          <button type="submit" class="button commit" [disabled]="!edit.summary.trim() || view.updatingMessage()">
            {{ view.updatingMessage() ? "Updating…" : "Update Message" }}
          </button>
          <button type="button" class="button" [disabled]="view.updatingMessage()" (click)="view.rewording.set(null)">Cancel</button>
        </div>
      </form>
    } @else {
      <div class="message" [class.editable]="canReword()" [attr.tabindex]="canReword() ? 0 : null"
           [appTooltip]="canReword() ? 'Click to edit the message' : ''"
           (click)="clickMessage()" (keydown.enter)="$event.preventDefault(); editMessage()">
        <div class="subject">{{ subject() }}</div>
        @if (body()) {
          <pre class="body">{{ body() }}</pre>
        }
      </div>
    }
  `,
  styles: [
    GIT_SHARED_STYLES,
    `
      :host { display: block; flex: 0 0 auto; }
      /* A boxed text that scrolls after a few lines. */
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
      .message-fields { gap: 0.5rem; margin: var(--git-gutter); padding: var(--git-gutter); line-height: 1.5; }
      .description { resize: vertical; }
      .reword-actions { display: flex; gap: 0.4rem; margin: 0 var(--git-gutter) var(--git-gutter); }
      .reword-actions .button { flex: 1 1 0; }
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
  readonly sha = input.required<string>();
  readonly message = input.required<string>();
  readonly isStash = input.required<boolean>();

  private readonly parts = computed(() => splitCommitMessage(this.message()));
  readonly subject = computed(() => this.parts().summary);
  readonly body = computed(() => this.parts().description);
  private readonly summaryField = viewChild<ElementRef<HTMLInputElement>>("summaryField");
  /** The form was opened here and takes the keyboard; one that comes back by itself does not. */
  private takesFocus = false;
  /** The message of a commit that HEAD builds on can change, while git is not stopped in an operation. */
  readonly canReword = computed(
    () =>
      !this.isStash() &&
      this.repository.operation() === null &&
      isInHistory(this.repository.commits(), this.repository.head().sha, this.sha()),
  );
  readonly rewording = computed(() => {
    const edit = this.view.openRewording();
    return this.canReword() && edit?.sha === this.sha() ? edit : null;
  });

  constructor(
    private readonly repository: GitRepositoryService,
    private readonly actions: GitUiActions,
    readonly view: GitViewState,
  ) {
    effect(() => {
      const field = this.summaryField();
      if (!field || !this.takesFocus) return;
      this.takesFocus = false;
      field.nativeElement.focus();
    });
  }

  /** A click edits the message, unless it ended a selection of its text. */
  clickMessage(): void {
    if (window.getSelection()?.isCollapsed ?? true) this.editMessage();
  }

  editMessage(): void {
    if (!this.canReword()) return;
    this.takesFocus = true;
    this.view.startRewording({
      key: this.repository.key(),
      sha: this.sha(),
      summary: this.subject(),
      description: this.body(),
    });
  }

  /** The Enter that opened the form, still held, does not submit it. */
  ignoreHeldEnter(event: KeyboardEvent): void {
    if (event.key === "Enter" && event.repeat) event.preventDefault();
  }

  async updateMessage(): Promise<void> {
    const edit = this.rewording();
    if (!edit?.summary.trim() || this.view.updatingMessage()) return;
    if (edit.summary === this.subject() && edit.description === this.body()) {
      this.view.rewording.set(null);
      return;
    }
    this.view.updatingMessage.set(true);
    try {
      const done = await this.actions.reword(edit.sha, edit.summary, edit.description);
      if (done && this.view.rewording() === edit) this.view.rewording.set(null);
    } finally {
      this.view.updatingMessage.set(false);
    }
  }
}
