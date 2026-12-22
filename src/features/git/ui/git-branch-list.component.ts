import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  effect,
  output,
  signal,
  viewChild,
} from "@angular/core";
import { IconComponent, TooltipDirective } from "@cogno/shared/ui";
import { scrollSelectedListItemIntoView } from "@cogno/shared/ui/common/navigation/scroll-selected-list-item";
import { GitRepositoryService } from "../git-repository.service";
import { branchChoices, GitBranchChoice } from "../model/git-branch-choices";
import { GIT_SHARED_STYLES } from "./git-styles";
import { GitTrackComponent } from "./git-track.component";

/** A branch to switch to, or a new one to create, named as typed so far. */
export type GitBranchChosen = GitBranchChoice | { readonly kind: "new"; readonly name: string };

/**
 * The branches to switch to: a filter, the branches, and a new branch at the
 * end. The arrow keys and Enter choose from the filter field.
 */
@Component({
  selector: "app-git-branch-list",
  standalone: true,
  imports: [IconComponent, TooltipDirective, GitTrackComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="filter">
      <app-icon class="small-icon subtle" name="mdiMagnify"></app-icon>
      <input #field class="text-input" type="text" placeholder="Switch to branch" spellcheck="false"
             [value]="filter()" (input)="setFilter(field.value)" (keydown)="press($event)" />
    </div>
    @if (repository.refsCut()) {
      <div class="cut-note">Too many branches and tags to show them all</div>
    }
    <div #list class="choices">
      @for (choice of choices(); track choice.kind + choice.branch.name; let index = $index) {
        <div class="row choice" [class.active]="index === active()" (click)="chosen.emit(choice)">
          <app-icon class="small-icon subtle"
                    [name]="choice.kind === 'local' ? 'mdiSourceBranch' : 'mdiCloudOutline'"></app-icon>
          <span class="ellipsis grow" [appTooltip]="choice.branch.name">{{ choice.branch.name }}</span>
          @if (choice.kind === "local") {
            @if (choice.branch.worktree; as worktree) {
              <app-icon class="small-icon subtle" name="mdiPineTreeVariantOutline"
                        [appTooltip]="'Go to worktree ' + worktree"></app-icon>
            }
            <app-git-track [branch]="choice.branch"></app-git-track>
            @if (choice.branch.name === repository.head().branch) {
              <app-icon class="small-icon" name="mdiCheck" appTooltip="Checked out"></app-icon>
            }
          }
        </div>
      }
    </div>
    <div class="row choice new" [class.active]="active() === choices().length" (click)="chosen.emit(newBranch())">
      <app-icon class="small-icon subtle" name="mdiPlus"></app-icon>
      <span class="ellipsis grow">{{ newBranchLabel() }}</span>
    </div>
  `,
  styles: [
    GIT_SHARED_STYLES,
    `
      /* As wide as the panel, below the row it belongs to. */
      :host {
        position: absolute;
        z-index: 4;
        top: 100%;
        left: 0;
        right: 0;
        display: flex;
        flex-direction: column;
        background: var(--background-color);
        border: 1px solid var(--git-border);
        border-radius: 0 0 var(--button-border-radius) var(--button-border-radius);
        box-shadow: 0 6px 12px rgba(0, 0, 0, 0.3);
      }
      .filter { display: flex; align-items: center; gap: 0.3rem; padding: 0.3rem var(--git-gutter); }
      .choices { max-height: min(20rem, 50vh); overflow: auto; }
      .choice.active { background: var(--git-selected); }
      .new { border-top: 1px solid var(--git-border); }
    `,
  ],
})
export class GitBranchListComponent {
  readonly chosen = output<GitBranchChosen>();

  private readonly field = viewChild<ElementRef<HTMLInputElement>>("field");
  private readonly list = viewChild<ElementRef<HTMLElement>>("list");
  readonly filter = signal("");
  readonly choices = computed(() => branchChoices(this.repository.refs(), this.filter()));
  readonly newBranch = computed(() => ({ kind: "new", name: this.filter().trim() }) as const);
  readonly newBranchLabel = computed(() => {
    const { name } = this.newBranch();
    return name ? `New branch "${name}"…` : "New branch…";
  });
  /** The row Enter chooses; the one after the branches is the new branch. */
  readonly active = signal(0);

  constructor(readonly repository: GitRepositoryService) {
    effect(() => this.field()?.nativeElement.focus());
  }

  setFilter(text: string): void {
    this.filter.set(text);
    this.active.set(0);
  }

  press(event: KeyboardEvent): void {
    if (event.key === "Enter") this.chosen.emit(this.choices()[this.active()] ?? this.newBranch());
    else if (event.key === "ArrowDown") this.step(1);
    else if (event.key === "ArrowUp") this.step(-1);
    else return;
    event.preventDefault();
  }

  private step(by: 1 | -1): void {
    const last = this.choices().length;
    this.active.update((active) => Math.min(last, Math.max(0, active + by)));
    scrollSelectedListItemIntoView(this.list()?.nativeElement, this.active());
  }
}
