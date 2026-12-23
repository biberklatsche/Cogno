import { ChangeDetectionStrategy, Component, computed } from "@angular/core";
import {
  ActionComponent,
  ActionIconComponent,
  IconComponent,
  SpinnerComponent,
  TooltipDirective,
} from "@cogno/shared/ui";
import { GitCommitDraft } from "../git-commit-draft.service";
import { GitContextMenus } from "../git-context-menus.service";
import { GitOperationsService } from "../git-operations.service";
import { GitRefActions } from "../git-ref-actions.service";
import { GitRepositoryService } from "../git-repository.service";
import { GitUiActions } from "../git-ui-actions.service";
import { GitViewState } from "../git-view-state.service";
import { folderName } from "../model/git-parsers";
import { GIT_SHARED_STYLES } from "./git-styles";

/** Repository and branch, and the everyday actions: Pull, Push, Branch, Stash, Pop. */
@Component({
  selector: "app-git-toolbar",
  standalone: true,
  imports: [
    ActionComponent,
    ActionIconComponent,
    IconComponent,
    SpinnerComponent,
    TooltipDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { "[class.compact]": "view.compact()" },
  template: `
    <div class="start">
      <button type="button" class="button icon-button wide-only" appTooltip="Toggle branches panel"
              (click)="view.toggleRefs()">
        <app-icon name="mdiFormatListBulleted"></app-icon>
      </button>
      <div class="repo ellipsis" [appTooltip]="repository.root() ?? ''">
        <app-icon class="small-icon subtle" name="mdiSourceRepository"></app-icon>
        <span class="ellipsis">{{ repositoryName() }}</span>
        <!-- Compact, the changes right below name the branch. -->
        <app-icon class="small-icon subtle wide-only" name="mdiSourceBranch"></app-icon>
        <span class="ellipsis wide-only">{{ repository.headName() }}</span>
      </div>
    </div>

    <div class="actions">
      <div class="split">
        <app-action #pull="appAction">
          <button type="button" class="tool" [disabled]="!onBranch() || !!operations.busy()"
                  [appTooltip]="pullTooltip()" (click)="pull.run(pullNow)">
            <span class="label">{{ view.pullMode() === "fetch" ? pull.says("Fetch", "Fetched") : pull.says("Pull", "Pulled") }}</span>
            <app-action-icon class="tool-icon" [action]="pull" [busy]="pulling()" name="mdiCloudDownloadOutline"></app-action-icon>
          </button>
        </app-action>
        <button type="button" class="tool caret" appTooltip="Pull options" [disabled]="!!operations.busy()"
                (click)="menus.openPullMenu($event)">
          <app-icon name="mdiChevronDown"></app-icon>
        </button>
      </div>
      <app-action #push="appAction">
        <button type="button" class="tool" [disabled]="!onBranch() || !!operations.busy()"
                [appTooltip]="pushTooltip()" (click)="push.run(pushNow)">
          <span class="label">{{ push.says("Push", "Pushed") }}</span>
          <app-action-icon class="tool-icon" [action]="push" [busy]="pushing()" name="mdiCloudUploadOutline"></app-action-icon>
        </button>
      </app-action>
      <button type="button" class="tool wide-only" appTooltip="Create a branch at HEAD" [disabled]="!repository.head().sha"
              (click)="refs.beginBranch(repository.head().sha)">
        <span class="label">Branch</span>
        <app-icon class="tool-icon" name="mdiSourceBranch"></app-icon>
      </button>
      <button type="button" class="tool" [appTooltip]="stashTooltip()" [disabled]="repository.changeCount() === 0"
              (click)="actions.stash()">
        <span class="label">Stash</span>
        <app-icon class="tool-icon" name="mdiArchiveArrowDownOutline"></app-icon>
      </button>
      <button type="button" class="tool" appTooltip="Pop Stash" [disabled]="repository.stashes().length === 0"
              (click)="actions.popLatestStash()">
        <span class="label">Pop</span>
        <app-icon class="tool-icon" name="mdiArchiveArrowUpOutline"></app-icon>
      </button>
    </div>

    <div class="end">
      <button type="button" class="button icon-button wide-only" appTooltip="Clone a repository"
              [disabled]="cloning()" (click)="actions.clone()">
        @if (cloning()) {
          <app-spinner></app-spinner>
        } @else {
          <app-icon name="mdiDownload"></app-icon>
        }
      </button>
      <button type="button" class="button icon-button" appTooltip="Refresh" [disabled]="repository.loading()"
              (click)="actions.refresh()">
        @if (repository.loading()) {
          <app-spinner></app-spinner>
        } @else {
          <app-icon name="mdiRefresh"></app-icon>
        }
      </button>
    </div>
  `,
  styles: [
    GIT_SHARED_STYLES,
    `
      /* The actions sit in the middle of the toolbar: the two sides share the rest equally,
         whatever is in them. */
      :host {
        display: grid;
        grid-template-columns: minmax(0, 1fr) auto minmax(0, 1fr);
        align-items: center;
        gap: 0.5rem;
        min-height: 44px;
        padding: 0 0.25rem;
        border-bottom: 1px solid var(--git-border);
        container-type: inline-size;
      }
      .start { display: flex; align-items: center; gap: 0.5rem; min-width: 0; }
      .repo {
        display: flex;
        align-items: center;
        gap: 0.3rem;
        /* As wide as its text and no wider: the tooltip opens only over it. */
        flex: 0 1 auto;
        min-width: 4rem;
      }
      .actions { display: flex; align-items: center; gap: 2px; }
      /* Flat tools as in GitKraken's toolbar: the name above the icon,
         lifted on hover the way a tab is. Pull and its caret share one shape. */
      .tool {
        display: inline-flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 1px;
        min-width: 3rem;
        height: 40px;
        padding: 0 0.5rem;
        border: 1px solid transparent;
        border-radius: var(--button-border-radius);
        background: none;
        color: var(--git-subtle);
        font: inherit;
        transition: background 120ms ease, border-color 120ms ease, color 120ms ease;
      }
      .tool:hover:not(:disabled) {
        color: var(--foreground-color);
        border-color: color-mix(in srgb, var(--theme-lighten-color) calc(var(--background-mix-unit) * var(--mix-step-4)), var(--background-color));
        background: color-mix(in srgb, var(--theme-lighten-color) calc(var(--background-mix-unit) * var(--mix-step-3)), var(--background-color));
      }
      .tool:disabled { opacity: 0.3; }
      .label { font-size: var(--git-font-small); line-height: 1.1; }
      .tool-icon { width: 1.25rem; height: 1.25rem; }
      .split { display: flex; }
      .split .tool:not(.caret) { border-top-right-radius: 0; border-bottom-right-radius: 0; }
      .caret {
        min-width: 0;
        padding: 0 0.1rem;
        border-top-left-radius: 0;
        border-bottom-left-radius: 0;
      }
      .caret app-icon { width: 1rem; height: 1rem; }
      .end {
        justify-self: end;
        display: flex;
        align-items: center;
        gap: 2px;
        padding-left: 0.5rem;
        border-left: 1px solid var(--git-border);
      }
      @container (max-width: 640px) {
        .label { display: none; }
      }
      /* Compact, the tools are icons only and as narrow as their icon, and the name gets
         all the room they leave. */
      :host(.compact) { grid-template-columns: minmax(0, 1fr) auto auto; gap: 0.25rem; }
      :host(.compact) .end { padding-left: 0; border-left: none; }
      :host(.compact) .tool { min-width: 2.25rem; padding: 0 0.25rem; }
      :host(.compact) .wide-only { display: none; }
    `,
  ],
})
export class GitToolbarComponent {
  readonly repositoryName = computed(() => folderName(this.repository.root() ?? ""));
  readonly onBranch = computed(() => this.repository.currentBranch() !== null);
  readonly pullTooltip = computed(() => {
    if (!this.onBranch()) return "Pull is not available in a detached HEAD state";
    return this.repository.currentBranch()?.upstream
      ? `Pull from ${this.repository.currentBranch()?.upstream}`
      : "No upstream set";
  });
  readonly pushTooltip = computed(() => {
    if (!this.onBranch()) return "Push is not available in a detached HEAD state";
    const upstream = this.repository.currentBranch()?.upstream;
    return upstream ? `Push to ${upstream}` : "Publish this branch";
  });

  readonly stashTooltip = computed(() => {
    const name = this.draft.stashName();
    return name ? `Stash all changes as "${name}"` : "Stash all changes";
  });

  /** The running network operation shows as a spinner in its own button. */
  readonly pulling = computed(() => this.operations.busy()?.kind === "pull");
  readonly pushing = computed(() => this.operations.busy()?.kind === "push");
  /** What Pull and Push run; their buttons say when it is done. */
  readonly pullNow = async (): Promise<boolean> => (await this.actions.pull()) === "ok";
  readonly pushNow = (): Promise<boolean> => this.refs.pushCurrentBranch();
  readonly cloning = computed(() => this.operations.busy()?.kind === "clone");

  constructor(
    readonly repository: GitRepositoryService,
    readonly operations: GitOperationsService,
    readonly actions: GitUiActions,
    readonly refs: GitRefActions,
    readonly menus: GitContextMenus,
    readonly view: GitViewState,
    private readonly draft: GitCommitDraft,
  ) {}
}
