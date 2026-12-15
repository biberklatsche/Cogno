import { ChangeDetectionStrategy, Component, computed } from "@angular/core";
import { IconComponent } from "@cogno/shared/ui";
import { GitOperationsService } from "../git-operations.service";
import { GitRepositoryService } from "../git-repository.service";
import { GitUiActions } from "../git-ui-actions.service";
import { GitViewState } from "../git-view-state.service";
import { GitFile, GitOperation } from "../model/git-model";
import { GIT_SHARED_STYLES } from "./git-styles";

/** The merge, rebase, cherry pick or revert git stopped in, and the ways on from it. */
@Component({
  selector: "app-git-operation-banner",
  standalone: true,
  imports: [IconComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (repository.operation(); as operation) {
      <div class="banner">
        <app-icon class="small-icon" name="mdiAlert"></app-icon>
        <span class="ellipsis">{{ labels[operation] }} - {{ state() }}</span>
        <span class="grow"></span>
        @if (repository.status().conflicted[0]; as file) {
          <button type="button" class="button small" (click)="viewConflicts(file)">View Conflicts</button>
        }
        <button type="button" class="button small" (click)="operations.here().abortOperation(operation)">Abort</button>
        @if (operation === "rebase" || operation === "cherry-pick") {
          <button type="button" class="button small" (click)="operations.here().skipCommit(operation)">Skip Commit</button>
        }
        <button type="button" class="button small primary" [disabled]="repository.status().conflicted.length > 0"
                (click)="operations.here().continueOperation(operation)">Continue</button>
      </div>
    }
  `,
  styles: [
    GIT_SHARED_STYLES,
    `
      .banner {
        display: flex;
        flex-wrap: wrap;
        align-items: center;
        gap: 0.5rem;
        padding: 0.3rem 0.5rem;
        background: color-mix(in srgb, var(--color-warning) 15%, transparent);
        border-bottom: 1px solid var(--git-border);
      }
      .button.small { padding: 0.1rem 0.6rem; font-size: 0.85em; }
    `,
  ],
})
export class GitOperationBannerComponent {
  readonly labels: Readonly<Record<GitOperation, string>> = {
    merge: "Merge in progress",
    rebase: "Rebase in progress",
    "cherry-pick": "Cherry pick in progress",
    revert: "Revert in progress",
  };
  readonly state = computed(() => {
    const conflicts = this.repository.status().conflicted.length;
    return conflicts > 0
      ? `${conflicts} conflicted file${conflicts === 1 ? "" : "s"} to resolve`
      : "resolved, ready to continue";
  });

  constructor(
    readonly repository: GitRepositoryService,
    readonly operations: GitOperationsService,
    private readonly view: GitViewState,
    private readonly actions: GitUiActions,
  ) {}

  viewConflicts(file: GitFile): void {
    this.view.select({ kind: "wip" });
    this.actions.showDiff({ kind: "conflicted", file });
  }
}
