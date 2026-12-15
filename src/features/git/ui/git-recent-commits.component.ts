import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  signal,
  untracked,
} from "@angular/core";
import { TooltipDirective } from "@cogno/shared/ui";
import { GitRepositoryService } from "../git-repository.service";
import { GitUiActions } from "../git-ui-actions.service";
import { GitViewState } from "../git-view-state.service";
import { upstreamOf } from "../model/git-branch-sort";
import { GitRecentCommit } from "../model/git-model";
import { authorInitials, formatCommitTime } from "./git-format";
import { GIT_SHARED_STYLES } from "./git-styles";

/** How many commits the compact panel lists. */
const RECENT_COMMITS = 8;

/**
 * The latest commits of the checked-out branch, for the compact panel: what
 * was committed lately and what is not pushed yet. A click shows the commit
 * with its files, every row has the commit's context menu.
 */
@Component({
  selector: "app-git-recent-commits",
  standalone: true,
  imports: [TooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="section-header">
      <span class="grow">Recent Commits</span>
      @if (repository.currentBranch()?.ahead; as ahead) {
        <span class="subtle">{{ ahead }} not pushed</span>
      }
    </div>
    <div class="list">
      <!-- Nothing until git answered: "No commits yet" would flash first. -->
      @for (entry of commits() ?? []; track entry.commit.sha) {
        <div class="row" [class.unpushed]="entry.unpushed"
             [appTooltip]="entry.commit.subject" [appTooltipSecondary]="entry.unpushed ? 'Not pushed yet' : ''"
             (click)="view.revealCommit(entry.commit.sha)"
             (contextmenu)="actions.openCommitMenu($event, entry.commit)">
          <span class="mark"></span>
          <span class="ellipsis grow">{{ entry.commit.subject }}</span>
          <span class="subtle small">{{ initials(entry.commit.author) }} · {{ time(entry.commit.timestamp) }}</span>
        </div>
      } @empty {
        @if (commits()) {
          <div class="empty">No commits yet</div>
        }
      }
    </div>
  `,
  styles: [
    GIT_SHARED_STYLES,
    `
      :host { display: flex; flex-direction: column; min-height: 0; }
      .section-header { flex: 0 0 auto; border-top: 1px solid var(--git-border); }
      .list { flex: 1 1 auto; min-height: 0; overflow: auto; }
      .row { gap: 0.4rem; }
      /* A commit not pushed yet carries a dot in the highlight colour; the others keep its place. */
      .mark { flex: 0 0 auto; width: 6px; height: 6px; border-radius: 50%; }
      .unpushed .mark { background: var(--highlight-color); }
    `,
  ],
})
export class GitRecentCommitsComponent {
  readonly commits = signal<ReadonlyArray<GitRecentCommit> | null>(null);
  /** The upstream's commit, while the branch has one: what is not pushed is measured against it. */
  private readonly upstream = computed(() => {
    const branch = this.repository.currentBranch();
    return (branch && upstreamOf(branch, this.repository.refs())?.sha) ?? null;
  });
  /** What the list depends on: it is read again only when one of them moves, not on every refresh. */
  private readonly source = computed(() =>
    [this.repository.root(), this.repository.head().sha, this.upstream()].join("\0"),
  );

  constructor(
    readonly repository: GitRepositoryService,
    readonly actions: GitUiActions,
    readonly view: GitViewState,
  ) {
    effect(() => {
      const source = this.source();
      untracked(() => void this.load(source));
    });
  }

  private async load(source: string): Promise<void> {
    const loaded = this.repository.head().sha
      ? await this.repository.loadRecentCommits(this.upstream(), RECENT_COMMITS)
      : [];
    // Out of date once the source moved on while git was asked.
    if (loaded && this.source() === source) this.commits.set(loaded);
  }

  initials(name: string): string {
    return authorInitials(name);
  }

  time(seconds: number): string {
    return formatCommitTime(seconds);
  }
}
