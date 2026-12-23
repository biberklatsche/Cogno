import { ChangeDetectionStrategy, Component, computed, signal, viewChildren } from "@angular/core";
import {
  ActionComponent,
  ActionIconComponent,
  IconComponent,
  ToggleSwitchComponent,
  TooltipDirective,
} from "@cogno/shared/ui";
import { GitCommitDraft } from "../git-commit-draft.service";
import { GitContextMenus } from "../git-context-menus.service";
import { GitOperationsService } from "../git-operations.service";
import { GitRepositoryService } from "../git-repository.service";
import { GitUiActions } from "../git-ui-actions.service";
import { GitViewState, GitWipFileGroup } from "../git-view-state.service";
import { nextStop } from "../model/git-list-walk";
import { GitFile, GitOperation } from "../model/git-model";
import { toggled } from "../model/toggled";
import { GitBranchPickerComponent } from "./git-branch-picker.component";
import { GitFileListComponent } from "./git-file-list.component";
import { GIT_SHARED_STYLES } from "./git-styles";

const OPERATION_NAMES: Record<GitOperation, string> = {
  merge: "Merge",
  rebase: "Rebase",
  "cherry-pick": "Cherry Pick",
  revert: "Revert",
};

/** The working tree: conflicts, unstaged and staged files, and the commit form. */
@Component({
  selector: "app-git-wip-panel",
  standalone: true,
  imports: [
    ActionComponent,
    ActionIconComponent,
    IconComponent,
    ToggleSwitchComponent,
    TooltipDirective,
    GitBranchPickerComponent,
    GitFileListComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="panel-header" [class.stopped]="operation()">
      @if (operation(); as operation) {
        <span class="merge-title grow">
          <span class="merge-state" [class.status-conflict]="hasConflicts()">
            @if (hasConflicts()) {
              <app-icon class="small-icon" name="mdiAlert"></app-icon>
              {{ operationName() }} conflicts detected
            } @else {
              Conflicts resolved - ready to {{ operation === "merge" ? "merge" : "continue" }}
            }
          </span>
          @if (operation === "merge") {
            <span class="ellipsis merge-sides">
              Merging <span class="ref">{{ repository.incoming()?.name ?? repository.incoming()?.sha?.slice(0, 7) ?? "?" }}</span>
              into <span class="ref">{{ repository.head().branch ?? "detached HEAD" }}</span>
            </span>
          } @else if (view.compact()) {
            <app-git-branch-picker></app-git-branch-picker>
          }
        </span>
      } @else if (view.compact()) {
        <!-- The toolbar has no room for the branch then, and a long name needs most of this row. -->
        <app-git-branch-picker></app-git-branch-picker>
        <span class="small subtle">{{ repository.changeCount() }} {{ repository.changeCount() === 1 ? "change" : "changes" }}</span>
      } @else {
        <span class="ellipsis grow">
          {{ repository.changeCount() }} file changes on
          <strong>{{ repository.head().branch ?? "detached HEAD" }}</strong>
        </span>
      }
      <button type="button" class="button icon-button"
              [appTooltip]="view.fileListMode() === 'tree' ? 'Show as paths' : 'Show as tree'"
              (click)="view.toggleFileListMode()">
        <app-icon [name]="view.fileListMode() === 'tree' ? 'mdiFormatListBulleted' : 'mdiFileTree'"></app-icon>
      </button>
    </header>

    @if (repository.statusCut()) {
      <div class="cut-note">Too many changes to show them all</div>
    }
    <div class="lists">
      @if (hasConflicts()) {
        <section class="section" [class.open]="isOpen('conflicted')">
        <div class="section-header">
          <button type="button" class="toggle" (click)="toggle('conflicted')">
            <app-icon class="small-icon" [name]="isOpen('conflicted') ? 'mdiChevronDown' : 'mdiChevronRight'"></app-icon>
            Conflicted Files ({{ status().conflicted.length }})
          </button>
          <span class="grow"></span>
          <button type="button" class="button small" (click)="markAllResolved()">Mark All Resolved</button>
        </div>
        @if (isOpen("conflicted")) {
          <app-git-file-list class="body" kind="conflicted" [files]="status().conflicted" [mode]="view.fileListMode()"
                             [selectedPath]="selectedPath('conflicted')"
                             (open)="openDiff($event, 'conflicted')"
                             (primary)="actions.markResolved($event)"
                             (menu)="menus.openWipFileMenu($event.event, $event.file, 'conflicted')"></app-git-file-list>
        }
        </section>
      }

      <section class="section" [class.open]="isOpen('unstaged')">
      <div class="section-header">
        <button type="button" class="toggle" (click)="toggle('unstaged')">
          <app-icon class="small-icon" [name]="isOpen('unstaged') ? 'mdiChevronDown' : 'mdiChevronRight'"></app-icon>
          Unstaged Files ({{ unstaged().length }})
        </button>
        <span class="grow"></span>
        <button type="button" class="button icon-button" appTooltip="Discard all unstaged changes"
                [disabled]="unstaged().length === 0" (click)="actions.discardAllUnstaged()">
          <app-icon name="mdiTrashCanOutline"></app-icon>
        </button>
        <button type="button" class="button small" [disabled]="unstaged().length === 0" (click)="operations.here().stageAll()">
          {{ view.compact() ? "Stage All" : "Stage All Changes" }}
        </button>
      </div>
      @if (isOpen("unstaged")) {
        <app-git-file-list class="body" kind="unstaged" [files]="unstaged()" [mode]="view.fileListMode()"
                           [selectedPath]="selectedPath('unstaged')"
                           (open)="openDiff($event, 'unstaged')"
                           (primary)="operations.here().stage($event)"
                           (discard)="actions.discardFile($event)"
                           (menu)="menus.openWipFileMenu($event.event, $event.file, 'unstaged')"></app-git-file-list>
      }
      </section>

      <section class="section" [class.open]="isOpen('staged')">
      <div class="section-header">
        <button type="button" class="toggle" (click)="toggle('staged')">
          <app-icon class="small-icon" [name]="isOpen('staged') ? 'mdiChevronDown' : 'mdiChevronRight'"></app-icon>
          {{ operation() ? "Resolved Files" : "Staged Files" }} ({{ status().staged.length }})
        </button>
        <span class="grow"></span>
        <button type="button" class="button small" [disabled]="status().staged.length === 0" (click)="operations.here().unstageAll()">
          {{ view.compact() ? "Unstage All" : "Unstage All Changes" }}
        </button>
      </div>
      @if (isOpen("staged")) {
        <app-git-file-list class="body" kind="staged" [files]="status().staged" [mode]="view.fileListMode()"
                           [selectedPath]="selectedPath('staged')"
                           (open)="openDiff($event, 'staged')"
                           (primary)="operations.here().unstage($event)"
                           (menu)="menus.openWipFileMenu($event.event, $event.file, 'staged')"></app-git-file-list>
      }
      </section>
    </div>

    <form class="commit" (submit)="$event.preventDefault(); commitAction.run(commit)">
      <div class="message">
        <input class="summary" type="text" placeholder="Commit summary" spellcheck="false"
               [value]="draft.summary()" (input)="draft.summary.set(value($event))" />
        <textarea class="description" placeholder="Description"
                  [value]="draft.description()" (input)="draft.description.set(value($event))"></textarea>
      </div>
      @if (draft.canAmend()) {
        <button type="button" class="amend" [disabled]="commitAction.status() === 'busy'"
                (click)="draft.setAmending(!draft.amending())">
          <app-toggle-switch [checked]="draft.amending()"></app-toggle-switch>
          Amend previous commit
        </button>
      }
      <div class="commit-actions">
        <!-- Disabled once the form is empty again, but not while it says it is done. -->
        <app-action #commitAction="appAction">
          <button type="submit" class="button commit commit-button"
                  [disabled]="commitAction.status() !== 'done' && (!canCommit() || commitAction.status() === 'busy')">
            <app-action-icon [action]="commitAction"></app-action-icon>
            {{ commitAction.says(commitLabel(), committedAs()) }}
          </button>
        </app-action>
        @if (operation(); as operation) {
          <button type="button" class="button danger" [disabled]="commitAction.status() === 'busy'"
                  (click)="operations.here().abortOperation(operation)">Abort {{ operationName() }}</button>
        }
      </div>
    </form>
  `,
  styles: [
    GIT_SHARED_STYLES,
    `
      :host {
        display: flex;
        flex-direction: column;
        min-height: 0;
        height: 100%;
      }
      /* An accordion as in GitKraken: the headers stay in view, the open lists share the
         height equally and each scrolls on its own. */
      .lists { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; }
      .section { display: flex; flex-direction: column; flex: 0 0 auto; min-height: 0; }
      .section.open { flex: 1 1 0; }
      .section-header { flex: 0 0 auto; border-top: 1px solid var(--git-border); }
      .section-header .toggle { overflow: hidden; white-space: nowrap; }
      .section:first-child .section-header { border-top: none; }
      .body { flex: 1 1 auto; min-height: 0; overflow: auto; }
      .commit {
        flex: 0 0 auto;
        display: flex;
        flex-direction: column;
        gap: 0.4rem;
        padding: var(--git-gutter);
        border-top: 1px solid var(--git-border);
      }
      /* Summary and description as one field, as in GitKraken: one frame around both, the
         summary larger than the description. */
      .message {
        display: flex;
        flex-direction: column;
        gap: 0.3rem;
        padding: 0.4rem 0.5rem;
        background: var(--background-color);
        border: 1px solid var(--git-border);
        border-radius: var(--button-border-radius);
      }
      .message:focus-within { border-color: var(--highlight-color); }
      .summary, .description {
        padding: 0;
        border: none;
        outline: none;
        background: none;
        color: var(--foreground-color);
        font: inherit;
      }
      .summary { font-size: 1.1em; }
      .description {
        height: 64px;
        font-size: var(--git-font-small);
        resize: none;
      }
      .commit-actions { display: flex; gap: 0.4rem; }
      .amend {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        align-self: flex-start;
        padding: 0;
        border: none;
        background: none;
        color: var(--git-subtle);
        font: inherit;
      }
      .amend:hover:not(:disabled) { color: var(--foreground-color); }
      .commit-actions .button { flex: 1 1 0; }
      /* What the list of branches opens below. */
      .panel-header { position: relative; }
      .panel-header.stopped { padding-top: 0.3rem; padding-bottom: 0.3rem; }
      .merge-title { display: flex; flex-direction: column; gap: 0.2rem; min-width: 0; }
      .merge-state { display: inline-flex; align-items: center; gap: 0.3rem; }
      .merge-sides { font-size: var(--git-font-small); }
      .ref {
        padding: 0 0.3rem;
        border-radius: 2px;
        background: color-mix(in srgb, var(--highlight-color) 25%, transparent);
      }
      .commit-button {
        align-self: stretch;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        gap: 0.4rem;
      }
      .commit-button app-action-icon { width: 1rem; height: 1rem; }
    `,
  ],
})
export class GitWipPanelComponent {
  /** The open lists, top to bottom. */
  private readonly fileLists = viewChildren(GitFileListComponent);

  readonly status = this.repository.status;
  readonly unstaged = computed(() => [...this.status().unstaged, ...this.status().untracked]);

  /** What the Commit button says once it is done: "Committed" or "Amended". */
  readonly committedAs = signal("Committed");

  /** The merge, rebase, cherry pick or revert git stopped in. */
  readonly operation = this.repository.operation;
  readonly operationName = computed(() => OPERATION_NAMES[this.operation() ?? "merge"]);
  readonly hasConflicts = computed(() => this.status().conflicted.length > 0);
  /**
   * A merge commits even with nothing staged: taking the current side everywhere
   * is a merge too. An amend may change only the message.
   */
  readonly canCommit = computed(
    () =>
      this.draft.summary().trim().length > 0 &&
      !this.hasConflicts() &&
      (this.status().staged.length > 0 ||
        // The staged ones may be among those not shown.
        this.repository.statusCut() ||
        this.operation() === "merge" ||
        // Not while another repository is still being read.
        (this.draft.amending() && this.draft.canAmend())),
  );
  readonly commitLabel = computed(() => {
    if (this.draft.amending()) return "Amend Previous Commit";
    if (this.operation() && this.hasConflicts()) return "Resolve Conflicts First";
    if (this.operation() === "merge") return "Commit and Merge";
    if (this.repository.statusCut()) return "Commit Staged Changes";
    const staged = this.status().staged.length;
    return staged === 0
      ? "Stage Changes to Commit"
      : `Commit Changes to ${staged} File${staged === 1 ? "" : "s"}`;
  });

  constructor(
    readonly repository: GitRepositoryService,
    readonly operations: GitOperationsService,
    readonly actions: GitUiActions,
    readonly menus: GitContextMenus,
    readonly view: GitViewState,
    readonly draft: GitCommitDraft,
  ) {}

  isOpen(group: GitWipFileGroup): boolean {
    return !this.view.closedWipGroups().has(group);
  }

  toggle(group: GitWipFileGroup): void {
    this.view.closedWipGroups.update((closed) => toggled(closed, group));
  }

  selectedPath(kind: GitWipFileGroup): string | null {
    const diff = this.view.diff();
    return diff?.kind === kind ? diff.file.path : null;
  }

  openDiff(file: GitFile, kind: GitWipFileGroup): void {
    this.actions.showDiff({ kind, file });
  }

  /** As in a commit's files; the open lists are walked as one, top to bottom. */
  stepFile(step: 1 | -1): void {
    const files = this.fileLists().flatMap((list) => {
      const group = list.kind();
      // Never the case here; said for the types.
      return group === "commit" ? [] : list.stops().map((file) => ({ file, group }));
    });
    const next = nextStop(
      files,
      files.findIndex(({ file, group }) => this.selectedPath(group) === file.path),
      step,
    );
    if (next) this.openDiff(next.file, next.group);
  }

  hasFiles(): boolean {
    return this.fileLists().some((list) => list.stops().length > 0);
  }

  markAllResolved(): Promise<void> {
    return this.actions.markResolved(this.status().conflicted.map((file) => file.path));
  }

  /**
   * What the Commit button runs, the commit and the re-read after it; true once
   * it is committed, which the button then says.
   */
  readonly commit = async (): Promise<boolean> => {
    if (!this.canCommit()) return false;
    const message = this.draft.message();
    const amended = this.draft.amended();
    const git = this.operations.here();
    this.committedAs.set(amended === null ? "Committed" : "Amended");
    const outcome = await (amended === null
      ? git.commit(message.summary, message.description, true)
      : git.amend(amended, message.summary, message.description, true));
    if (outcome !== "ok") return false;
    this.draft.used(git.place.key, message);
    if (git.isShown()) this.view.closeDiff();
    return true;
  };

  value(event: Event): string {
    return (event.target as HTMLInputElement | HTMLTextAreaElement).value;
  }
}
