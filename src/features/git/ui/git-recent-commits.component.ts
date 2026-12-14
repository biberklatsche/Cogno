import { ChangeDetectionStrategy, Component, computed } from "@angular/core";
import { TooltipDirective } from "@cogno/shared/ui";
import { GitRepositoryService } from "../git-repository.service";
import { GitUiActions } from "../git-ui-actions.service";
import { upstreamOf } from "../model/git-branch-sort";
import { recentCommits } from "../model/git-recent-commits";
import { authorInitials, formatCommitTime } from "./git-format";
import { GIT_SHARED_STYLES } from "./git-styles";

/** How many commits the compact panel lists. */
const RECENT_COMMITS = 8;

/**
 * The latest commits of the checked-out branch, for the compact panel: what
 * was committed lately and what is not pushed yet. A click shows the commit in
 * the graph, every row has the commit's context menu.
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
      @for (entry of commits(); track entry.commit.sha) {
        <div class="row" [class.unpushed]="entry.unpushed"
             [appTooltip]="entry.commit.subject" [appTooltipSecondary]="entry.unpushed ? 'Not pushed yet' : ''"
             (click)="actions.showCommit(entry.commit.sha)"
             (contextmenu)="actions.openCommitMenu($event, entry.commit)">
          <span class="mark"></span>
          <span class="ellipsis grow">{{ entry.commit.subject }}</span>
          <span class="subtle small">{{ initials(entry.commit.author) }} · {{ time(entry.commit.timestamp) }}</span>
        </div>
      } @empty {
        <div class="empty">No commits yet</div>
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
  readonly commits = computed(() => {
    const branch = this.repository.currentBranch();
    const upstream = branch ? upstreamOf(branch, this.repository.refs()) : undefined;
    return recentCommits(
      this.repository.commits(),
      this.repository.head().sha,
      upstream?.sha ?? null,
      RECENT_COMMITS,
    );
  });

  constructor(
    readonly repository: GitRepositoryService,
    readonly actions: GitUiActions,
  ) {}

  initials(name: string): string {
    return authorInitials(name);
  }

  time(seconds: number): string {
    return formatCommitTime(seconds);
  }
}
