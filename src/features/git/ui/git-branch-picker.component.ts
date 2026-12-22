import { ChangeDetectionStrategy, Component, computed, ElementRef, signal } from "@angular/core";
import { IconComponent, SpinnerComponent, TooltipDirective } from "@cogno/shared/ui";
import { GitOperationsService } from "../git-operations.service";
import { GitRepositoryService } from "../git-repository.service";
import { GitUiActions } from "../git-ui-actions.service";
import { GitViewState } from "../git-view-state.service";
import { GitBranchChosen, GitBranchListComponent } from "./git-branch-list.component";
import { GIT_SHARED_STYLES } from "./git-styles";

/**
 * The checked-out branch of the compact panel, and on a click the list to
 * switch to another one.
 */
@Component({
  selector: "app-git-branch-picker",
  standalone: true,
  imports: [IconComponent, SpinnerComponent, TooltipDirective, GitBranchListComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { "(document:pointerdown)": "closeOutside($event)" },
  template: `
    <button type="button" class="current" [disabled]="!canSwitch()" [appTooltip]="repository.headName()"
            [attr.aria-expanded]="view.branchesOpen()" (click)="toggle()">
      @if (switching()) {
        <app-spinner class="small-icon"></app-spinner>
      } @else {
        <app-icon class="small-icon subtle" name="mdiSourceBranch"></app-icon>
      }
      <strong class="ellipsis">{{ repository.headName() }}</strong>
      <app-icon class="small-icon subtle" name="mdiChevronDown"></app-icon>
    </button>

    @if (view.branchesOpen()) {
      <app-git-branch-list (chosen)="choose($event)"></app-git-branch-list>
    }
  `,
  styles: [
    GIT_SHARED_STYLES,
    `
      :host { display: flex; flex: 1 1 auto; min-width: 0; }
      .current {
        display: flex;
        align-items: center;
        gap: 0.4rem;
        min-width: 0;
        margin-left: -0.3rem;
        padding: 0.2rem 0.3rem;
        border: none;
        border-radius: 3px;
        background: none;
        color: inherit;
        font: inherit;
      }
      .current:hover:not(:disabled), .current[aria-expanded="true"] { background: var(--git-hover); }
    `,
  ],
})
export class GitBranchPickerComponent {
  /** Git is switching; the button waits for it. */
  readonly switching = signal(false);
  /** Git switches no branch while it is stopped in an operation, and there is none before the first commit. */
  readonly canSwitch = computed(
    () =>
      this.repository.head().sha !== null &&
      this.repository.operation() === null &&
      !this.operations.busy() &&
      !this.switching(),
  );

  constructor(
    readonly repository: GitRepositoryService,
    private readonly operations: GitOperationsService,
    private readonly actions: GitUiActions,
    readonly view: GitViewState,
    private readonly host: ElementRef<HTMLElement>,
  ) {}

  toggle(): void {
    this.view.branchesOpen.update((open) => !open);
  }

  async choose(chosen: GitBranchChosen): Promise<void> {
    if (!this.canSwitch()) return;
    this.view.branchesOpen.set(false);
    // Waits for the person first, in a dialog; at HEAD there is nothing to switch.
    if (chosen.kind === "new") return this.actions.newBranch(chosen.name);
    this.switching.set(true);
    try {
      if (chosen.kind === "local") await this.actions.goToBranch(chosen.branch);
      else await this.actions.goToRemoteBranch(chosen.branch);
    } finally {
      this.switching.set(false);
    }
  }

  closeOutside(event: Event): void {
    if (!this.host.nativeElement.contains(event.target as Node)) this.view.branchesOpen.set(false);
  }
}
