import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  input,
  signal,
  viewChild,
} from "@angular/core";
import { ClipboardAccess } from "@cogno/platform";
import {
  ActionComponent,
  ActionIconComponent,
  IconComponent,
  TooltipDirective,
} from "@cogno/shared/ui";
import { GitAvatarService } from "../git-avatar.service";
import { GitContextMenus } from "../git-context-menus.service";
import { GitOperationsService } from "../git-operations.service";
import { GitRepositoryService } from "../git-repository.service";
import { GitUiActions } from "../git-ui-actions.service";
import { GitViewState } from "../git-view-state.service";
import { nextStop } from "../model/git-list-walk";
import { GitCommitDetail, GitFile } from "../model/git-model";
import { GitAmend, GitCommitMessageComponent } from "./git-commit-message.component";
import { GitFileListComponent } from "./git-file-list.component";
import { authorInitials, formatCommitTime } from "./git-format";
import { GIT_SHARED_STYLES } from "./git-styles";
import { PacedLoad } from "./paced-load";

/** A commit or stash: its message, author, parents and the files it changed. */
@Component({
  selector: "app-git-commit-panel",
  standalone: true,
  imports: [
    ActionComponent,
    ActionIconComponent,
    IconComponent,
    TooltipDirective,
    GitCommitMessageComponent,
    GitFileListComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (detail(); as commit) {
      <header class="panel-header">
        <span class="subtle">{{ stashRef() ?? "commit" }}:</span>
        <app-action #copy="appAction">
          <button type="button" class="link mono" appTooltip="Copy commit sha" (click)="copy.run(copier(commit.sha))">
            <app-action-icon [action]="copy"></app-action-icon>
            {{ copy.says(commit.sha.slice(0, 7), "Copied") }}
          </button>
        </app-action>
        <span class="grow"></span>
        <button type="button" class="button icon-button"
                [appTooltip]="view.fileListMode() === 'tree' ? 'Show as paths' : 'Show as tree'"
                (click)="view.toggleFileListMode()">
          <app-icon [name]="view.fileListMode() === 'tree' ? 'mdiFormatListBulleted' : 'mdiFileTree'"></app-icon>
        </button>
      </header>
      <app-git-commit-message [message]="commit.message" [amend]="amend()"
                              [editing]="amend() !== null && view.amending() === sha()"
                              (edit)="view.amending.set(sha())"
                              (cancel)="view.amending.set(null)"></app-git-commit-message>
      <div class="meta">
        @if (avatars.url(commit.email); as avatar) {
          <img class="avatar" [src]="avatar" alt="" [appTooltip]="commit.email"
               (error)="avatars.markFailed(commit.email)" />
        } @else {
          <span class="avatar" [appTooltip]="commit.email">{{ initials(commit.author) }}</span>
        }
        <div class="who">
          <div>
            <strong>{{ commit.author }}</strong>
            <span class="subtle"> authored {{ time(commit.authorTime) }}</span>
          </div>
          @if (commit.committer !== commit.author || commit.commitTime !== commit.authorTime) {
            <div class="subtle">{{ commit.committer }} committed {{ time(commit.commitTime) }}</div>
          }
          @if (!stashRef()) {
            <div class="parents">
              <span class="subtle">{{ commit.parents.length > 1 ? "parents:" : "parent:" }}</span>
              @for (parent of commit.parents; track parent) {
                <button type="button" class="link mono" (click)="view.revealCommit(parent)">{{ parent.slice(0, 7) }}</button>
              }
            </div>
          }
        </div>
      </div>
      <div class="section-header files-header">
        <span>{{ summary() }}</span>
      </div>
      <div class="files">
        <app-git-file-list kind="commit" [files]="commit.files" [mode]="view.fileListMode()"
                           [selectedPath]="selectedPath()"
                           (open)="openDiff($event, commit)"
                           (menu)="menus.openCommitFileMenu($event.event, $event.file, commit.sha)"></app-git-file-list>
      </div>
    } @else if (loading()) {
      <div class="empty">Loading commit…</div>
    } @else {
      <div class="empty">Commit not found</div>
    }
  `,
  styles: [
    GIT_SHARED_STYLES,
    `
      :host { display: flex; flex-direction: column; min-height: 0; height: 100%; }
      /* Three parts, each its own block: the message, the author line, and the
         files taking the rest. */
      /* Avatar on the left, name and parents beside it, as GitKraken lays it out. */
      .meta {
        flex: 0 0 auto;
        display: flex;
        flex-direction: row;
        align-items: center;
        gap: var(--git-gutter);
        padding: 0.4rem var(--git-gutter);
        border-bottom: 1px solid var(--git-border);
      }
      .who { display: flex; flex-direction: column; gap: 0.2rem; min-width: 0; }
      .avatar {
        flex: 0 0 auto;
        width: 28px;
        height: 28px;
        border-radius: 50%;
        display: inline-flex;
        align-items: center;
        justify-content: center;
        font-size: var(--git-font-small);
        line-height: 1;
        letter-spacing: 0.02em;
        color: var(--background-color);
        background: var(--highlight-color);
      }
      .files-header {
        flex: 0 0 auto;
        background: var(--git-hover);
        border-bottom: 1px solid var(--git-border);
      }
      .files { flex: 1 1 auto; min-height: 0; overflow: auto; }
      .parents { display: flex; gap: 0.4rem; align-items: center; }
      .link {
        background: none;
        border: none;
        padding: 0;
        color: var(--highlight-color);
        text-underline-offset: 2px;
      }
      .link:hover { text-decoration: underline; }
    `,
  ],
})
export class GitCommitPanelComponent {
  readonly sha = input.required<string>();
  /** Set for a stash: its ref, shown instead of "commit". */
  readonly stashRef = input<string | null>(null);

  private readonly fileList = viewChild(GitFileListComponent);
  private readonly paced = new PacedLoad();

  readonly detail = signal<GitCommitDetail | null>(null);
  readonly loading = signal(false);

  /**
   * Only the last commit can be amended, and none while git is stopped in an
   * operation. Once done, the new commit is selected in its place.
   */
  readonly amend = computed((): GitAmend | null => {
    const sha = this.sha();
    const isLast = this.stashRef() === null && sha === this.repository.head().sha;
    if (!isLast || this.repository.operation() !== null) return null;
    return async (summary, description) => {
      const git = this.operations.here();
      if ((await git.amend(sha, summary, description)) !== "ok") return false;
      const head = this.repository.head().sha;
      if (git.isShown() && head) this.view.select({ kind: "commit", sha: head });
      return true;
    };
  });
  readonly summary = computed(() => {
    const { files = [], filesError } = this.detail() ?? {};
    if (filesError) return filesError;
    const count = (statuses: string[]) =>
      files.filter((file) => statuses.includes(file.status)).length;
    const parts = [
      [count(["M"]), "modified"],
      [count(["A"]), "added"],
      [count(["D"]), "deleted"],
      [count(["R", "C"]), "renamed"],
    ]
      .filter(([value]) => (value as number) > 0)
      .map(([value, label]) => `${value} ${label}`);
    return parts.length > 0 ? parts.join(" · ") : "No file changes";
  });

  constructor(
    readonly repository: GitRepositoryService,
    readonly avatars: GitAvatarService,
    readonly actions: GitUiActions,
    readonly menus: GitContextMenus,
    readonly view: GitViewState,
    private readonly operations: GitOperationsService,
    readonly clipboard: ClipboardAccess,
  ) {
    effect((onCleanup) => {
      const sha = this.sha();
      // What is shown belongs to the commit before; the new one is read once
      // the selection rests.
      this.loading.set(true);
      this.detail.set(null);
      this.paced.start(() => void this.load(sha));
      onCleanup(() => this.paced.cancel());
    });
  }

  /** What the Copy button runs: puts `text` into the clipboard. */
  copier(text: string): () => Promise<void> {
    return () => this.clipboard.writeText(text);
  }

  selectedPath(): string | null {
    const diff = this.view.diff();
    return diff?.kind === "commit" && diff.sha === this.sha() ? diff.file.path : null;
  }

  openDiff(file: GitFile, commit: GitCommitDetail): void {
    this.actions.showDiff({
      kind: "commit",
      file,
      sha: commit.sha,
      parent: commit.parents[0] ?? null,
    });
  }

  /** An arrow key in the files: the diff of the file above or below the open one, or of the first. */
  stepFile(step: 1 | -1): void {
    const commit = this.detail();
    if (!commit) return;
    const files = this.fileList()?.stops() ?? [];
    const open = this.selectedPath();
    const file = nextStop(
      files,
      files.findIndex((candidate) => candidate.path === open),
      step,
    );
    if (file) this.openDiff(file, commit);
  }

  hasFiles(): boolean {
    return this.detail() !== null && (this.fileList()?.stops().length ?? 0) > 0;
  }

  initials(name: string): string {
    return authorInitials(name);
  }

  time(seconds: number): string {
    return formatCommitTime(seconds);
  }

  private async load(sha: string): Promise<void> {
    try {
      const detail = await this.repository.loadCommitDetail(sha);
      // A newer selection replaced this one while git was running.
      if (sha === this.sha()) this.detail.set(detail);
    } finally {
      if (sha === this.sha()) this.loading.set(false);
    }
  }
}
