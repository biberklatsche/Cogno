import { NgTemplateOutlet } from "@angular/common";
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  effect,
  OnDestroy,
  untracked,
  viewChild,
} from "@angular/core";
import { IconComponent } from "@cogno/shared/ui";
import { GitArrowKeys } from "./git-arrow-keys.service";
import { GitPanelHost } from "./git-panel-host.service";
import { GitRepositoryService } from "./git-repository.service";
import { GitUiActions } from "./git-ui-actions.service";
import { GitLayout, GitSidePanel, GitViewState } from "./git-view-state.service";
import { GitCommitPanelComponent } from "./ui/git-commit-panel.component";
import { GitDiffPanelComponent } from "./ui/git-diff-panel.component";
import { GitGraphComponent } from "./ui/git-graph.component";
import { GitOperationBannerComponent } from "./ui/git-operation-banner.component";
import { GitRecentCommitsComponent } from "./ui/git-recent-commits.component";
import { GitRefsPanelComponent } from "./ui/git-refs-panel.component";
import { GitRepositoriesPanelComponent } from "./ui/git-repositories-panel.component";
import { GIT_SHARED_STYLES } from "./ui/git-styles";
import { GitToolbarComponent } from "./ui/git-toolbar.component";
import { GitWipPanelComponent } from "./ui/git-wip-panel.component";
import { PointerResize } from "./ui/pointer-resize";

/** Below this panel width the branches panel becomes a drawer over the graph. */
const NARROW_WIDTH_PX = 760;
/** Below this width the panel shows only the changes and the latest commits. */
const COMPACT_WIDTH_PX = 560;
const MIN_PANEL_WIDTH = 160;
/** What the graph in the middle keeps at least while a side panel is dragged wider. */
const MIN_CENTER_WIDTH = 240;
const PANEL_SELECTORS: Record<GitSidePanel, string> = {
  refs: ".refs",
  detail: ".detail",
  repositories: ".repositories",
};

/**
 * The git panel of the focused terminal's repository, laid out like
 * GitKraken's main view: toolbar on top, branches on the left, the commit
 * graph - or a file's diff in its place - in the middle, the working tree
 * or the selected commit on the right, and at the right edge the
 * repositories of all open terminals.
 */
@Component({
  selector: "app-git-side",
  standalone: true,
  imports: [
    NgTemplateOutlet,
    IconComponent,
    GitToolbarComponent,
    GitRefsPanelComponent,
    GitGraphComponent,
    GitDiffPanelComponent,
    GitOperationBannerComponent,
    GitWipPanelComponent,
    GitRecentCommitsComponent,
    GitCommitPanelComponent,
    GitRepositoriesPanelComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    "[style.--git-refs-width]": "panelWidth('refs')",
    "[style.--git-detail-width]": "panelWidth('detail')",
    "[style.--git-repositories-width]": "panelWidth('repositories')",
  },
  template: `
    <!-- The changes, or the commit or stash selected. -->
    <ng-template #detail>
      @if (view.selection().kind === "wip") {
        <app-git-wip-panel></app-git-wip-panel>
      } @else {
        <app-git-commit-panel [sha]="selectedSha()" [stashRef]="selectedStashRef()"></app-git-commit-panel>
      }
    </ng-template>

    @if (repository.root()) {
      <app-git-toolbar></app-git-toolbar>

      <app-git-operation-banner></app-git-operation-banner>

      @if (view.compact()) {
        <!-- A commit takes the changes' place; a diff stands beside the panel. -->
        <div class="compact-body" [class.clean]="clean()">
          <div class="compact-changes">
            @if (view.selection().kind !== "wip") {
              <div class="section-header">
                <button type="button" class="button small" (click)="view.select({ kind: 'wip' })">
                  <app-icon class="small-icon" name="mdiArrowLeft"></app-icon>
                  Changes
                </button>
              </div>
            }
            <ng-container *ngTemplateOutlet="detail"></ng-container>
          </div>
          <app-git-recent-commits class="compact-history"></app-git-recent-commits>
        </div>
      } @else {
      <div class="body" [class.narrow]="narrow()" [class.with-refs]="view.refsVisible()"
           [class.with-repositories]="!narrow()">
        @if (view.refsVisible()) {
          <app-git-refs-panel class="refs"></app-git-refs-panel>
        }
        <div class="center">
          @if (view.diff()) {
            <app-git-diff-panel></app-git-diff-panel>
          } @else {
            <app-git-graph></app-git-graph>
          }
        </div>
        <div class="detail">
          <ng-container *ngTemplateOutlet="detail"></ng-container>
        </div>
        @if (!narrow()) {
          <app-git-repositories-panel class="repositories"></app-git-repositories-panel>
          @if (view.refsVisible()) {
            <span class="splitter refs-splitter"
                  (pointerdown)="startResize('refs', $event)" (pointermove)="resize($event)"
                  (pointerup)="endResize($event)" (pointercancel)="endResize($event)"
                  (dblclick)="resetWidth('refs')"></span>
          }
          <span class="splitter detail-splitter"
                (pointerdown)="startResize('detail', $event)" (pointermove)="resize($event)"
                (pointerup)="endResize($event)" (pointercancel)="endResize($event)"
                (dblclick)="resetWidth('detail')"></span>
          <span class="splitter repositories-splitter"
                (pointerdown)="startResize('repositories', $event)" (pointermove)="resize($event)"
                (pointerup)="endResize($event)" (pointercancel)="endResize($event)"
                (dblclick)="resetWidth('repositories')"></span>
        }
      </div>
      }
    } @else {
      <div class="unavailable">
        @switch (repository.error()) {
          @case ("not_installed") {
            <app-icon name="mdiAlert"></app-icon>
            <span>Git is not installed or not in PATH</span>
          }
          @case ("unavailable") {
            <app-icon name="mdiGit"></app-icon>
            <span>Git is not available in a remote session</span>
          }
          @case ("repo_unreadable") {
            <app-icon name="mdiAlert"></app-icon>
            <span>Git refuses this repository</span>
          }
          @case ("status_failed") {
            <app-icon name="mdiAlert"></app-icon>
            <span>Git status failed</span>
          }
          @case ("timed_out") {
            <app-icon name="mdiAlert"></app-icon>
            <span>Git did not answer in time</span>
          }
          @case ("no_repo") {
            <app-icon name="mdiGit"></app-icon>
            <span>Not a git repository</span>
            <div class="start">
              <button type="button" class="button" (click)="actions.init()">Initialize a repository here</button>
              <button type="button" class="button" (click)="actions.clone()">Clone a repository</button>
            </div>
          }
          @default {
            <app-icon name="mdiGit"></app-icon>
            <span>{{ repository.loading() ? "Reading repository…" : "No terminal focused" }}</span>
          }
        }
        @if (repository.errorDetail(); as detail) {
          <pre class="detail">{{ detail }}</pre>
        }
      </div>
    }
  `,
  styles: [
    GIT_SHARED_STYLES,
    `
      :host {
        font-size: var(--panel-font-size);
        display: flex;
        flex-direction: column;
        height: 100%;
        min-height: 0;
        overflow: hidden;
      }
      /* Compact: the changes and the commit form take the height, the latest commits a fixed part below. */
      .compact-body { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
      .compact-changes { flex: 1 0 20rem; min-height: 0; display: flex; flex-direction: column; }
      .compact-changes > :not(.section-header) { flex: 1 1 0; min-height: 0; }
      .compact-history { flex: 0 1 11rem; overflow: hidden; }
      /* Nothing to commit: the changes need no height, the commits follow right below. */
      .clean .compact-changes, .clean .compact-changes > * { flex: 0 0 auto; }
      .clean .compact-history { flex: 1 1 11rem; }
      /* The side panels follow the available width until the user drags them. */
      .body {
        --refs-width: var(--git-refs-width, clamp(11rem, 18%, 16rem));
        --detail-width: var(--git-detail-width, clamp(16rem, 30%, 24rem));
        /* Zero while the repositories are hidden, so the detail splitter sits at the edge. */
        --repositories-width: 0px;
        position: relative;
        flex: 1 1 auto;
        min-height: 0;
        display: grid;
        grid-template-columns: minmax(0, 1fr) var(--detail-width);
        grid-template-areas: "center detail";
      }
      .body.with-refs {
        grid-template-columns: var(--refs-width) minmax(0, 1fr) var(--detail-width);
        grid-template-areas: "refs center detail";
      }
      .body.with-repositories {
        --repositories-width: var(--git-repositories-width, clamp(12rem, 20%, 18rem));
        grid-template-columns: minmax(0, 1fr) var(--detail-width) var(--repositories-width);
        grid-template-areas: "center detail repositories";
      }
      .body.with-refs.with-repositories {
        grid-template-columns: var(--refs-width) minmax(0, 1fr) var(--detail-width) var(--repositories-width);
        grid-template-areas: "refs center detail repositories";
      }
      .refs { grid-area: refs; min-height: 0; border-right: 1px solid var(--git-border); }
      .center { grid-area: center; min-height: 0; min-width: 0; }
      .detail { grid-area: detail; min-height: 0; min-width: 0; border-left: 1px solid var(--git-border); }
      .repositories { grid-area: repositories; min-height: 0; min-width: 0; border-left: 1px solid var(--git-border); }
      /* The drag handles sit over the two dividers; the divider itself lights up while dragging. */
      .splitter {
        position: absolute;
        z-index: 3;
        top: 0;
        bottom: 0;
        width: 7px;
        cursor: col-resize;
        touch-action: none;
      }
      .refs-splitter { left: calc(var(--refs-width) - 4px); }
      .detail-splitter { right: calc(var(--detail-width) + var(--repositories-width) - 4px); }
      .repositories-splitter { right: calc(var(--repositories-width) - 4px); }
      .splitter::before {
        content: "";
        position: absolute;
        top: 0;
        bottom: 0;
        left: 3px;
        width: 1px;
        background: var(--git-border);
      }
      .splitter.active::before { width: 2px; left: 2.5px; background: var(--highlight-color); }

      /* Narrow: graph above, details below; branches slide in over the graph. */
      .body.narrow, .body.narrow.with-refs {
        grid-template-columns: minmax(0, 1fr);
        grid-template-rows: minmax(0, 1fr) minmax(0, 1fr);
        grid-template-areas: "center" "detail";
      }
      .body.narrow .detail { border-left: none; border-top: 1px solid var(--git-border); }
      .body.narrow .refs {
        position: absolute;
        z-index: 2;
        top: 0;
        bottom: 0;
        left: 0;
        width: min(16rem, 80%);
        background: var(--background-color);
        box-shadow: 4px 0 12px rgba(0, 0, 0, 0.3);
      }

      .unavailable {
        display: flex;
        flex-direction: column;
        align-items: center;
        justify-content: center;
        gap: 0.5rem;
        flex: 1;
        color: var(--git-subtle);
        text-align: center;
        padding: 1rem;
      }
      .unavailable > app-icon { width: 1.5rem; height: 1.5rem; opacity: 0.4; }
      .unavailable > .detail {
        max-width: 100%;
        margin: 0.25rem 0 0;
        font-size: 0.8em;
        text-align: left;
        white-space: pre-wrap;
        overflow-wrap: anywhere;
        user-select: text;
      }
      .start { display: flex; flex-wrap: wrap; justify-content: center; gap: 0.5rem; margin-top: 0.5rem; }
    `,
  ],
})
export class GitSideComponent implements OnDestroy {
  readonly narrow = computed(() => this.view.layout() === "narrow");
  /** The compact panel shows the changes, and there are none. */
  readonly clean = computed(
    () => this.view.selection().kind === "wip" && this.repository.changeCount() === 0,
  );
  readonly selectedSha = computed(() => {
    const selection = this.view.selection();
    return selection.kind === "wip" ? "" : selection.sha;
  });
  readonly selectedStashRef = computed(() => {
    const selection = this.view.selection();
    return selection.kind === "stash" ? selection.ref : null;
  });
  private readonly commitPanel = viewChild(GitCommitPanelComponent);
  private readonly wipPanel = viewChild(GitWipPanelComponent);

  private readonly resizeObserver: ResizeObserver;
  private readonly resizing = new PointerResize<GitSidePanel>();
  /** How wide the dragged panel may get before the middle falls below its minimum. */
  private maxWidth = Infinity;

  constructor(
    readonly repository: GitRepositoryService,
    readonly actions: GitUiActions,
    readonly view: GitViewState,
    private readonly host: ElementRef<HTMLElement>,
    private readonly arrowKeys: GitArrowKeys,
    panel: GitPanelHost,
  ) {
    effect(() => {
      const beside =
        this.view.compact() && this.view.diff() !== null && this.repository.root() !== null;
      untracked(() => panel.showBeside(beside ? GitDiffPanelComponent : null));
    });
    // The arrow keys reach the files through whichever panel lists them.
    effect(() => this.arrowKeys.walkFilesWith(this.commitPanel() ?? this.wipPanel() ?? null));
    this.resizeObserver = new ResizeObserver(([entry]) =>
      this.view.setLayout(layoutFor(entry?.contentRect.width ?? 0)),
    );
    this.resizeObserver.observe(host.nativeElement);
  }

  ngOnDestroy(): void {
    this.arrowKeys.walkFilesWith(null);
    this.resizeObserver.disconnect();
  }

  /** The dragged width as a CSS length, or null to leave the panel its default. */
  panelWidth(panel: GitSidePanel): string | null {
    const width = this.view.panelWidths()[panel];
    return width === undefined ? null : `${width}px`;
  }

  startResize(panel: GitSidePanel, event: PointerEvent): void {
    event.preventDefault();
    const element = this.host.nativeElement.querySelector<HTMLElement>(PANEL_SELECTORS[panel]);
    const body = this.host.nativeElement.querySelector<HTMLElement>(".body");
    if (!element || !body) return;
    // What the other side panels take stays theirs; the middle keeps its minimum.
    const others = (Object.keys(PANEL_SELECTORS) as GitSidePanel[])
      .filter((other) => other !== panel)
      .map(
        (other) =>
          this.host.nativeElement
            .querySelector<HTMLElement>(PANEL_SELECTORS[other])
            ?.getBoundingClientRect().width ?? 0,
      );
    this.maxWidth = body.clientWidth - others.reduce((sum, w) => sum + w, 0) - MIN_CENTER_WIDTH;
    // The branches panel grows to the right, the panels on the right to the left.
    this.resizing.start(
      event,
      panel,
      element.getBoundingClientRect().width,
      panel === "refs" ? 1 : -1,
    );
  }

  resize(event: PointerEvent): void {
    const drag = this.resizing.move(event);
    if (!drag) return;
    const width = Math.min(this.maxWidth, Math.max(MIN_PANEL_WIDTH, drag.width));
    this.view.panelWidths.update((widths) => ({ ...widths, [drag.target]: Math.round(width) }));
  }

  endResize(event: PointerEvent): void {
    this.resizing.end(event);
  }

  /** Back to following the available width. */
  resetWidth(panel: GitSidePanel): void {
    this.view.panelWidths.update(({ [panel]: _dropped, ...rest }) => rest);
  }
}

function layoutFor(width: number): GitLayout {
  if (width < COMPACT_WIDTH_PX) return "compact";
  return width < NARROW_WIDTH_PX ? "narrow" : "full";
}
