import {
  CdkFixedSizeVirtualScroll,
  CdkVirtualForOf,
  CdkVirtualScrollViewport,
} from "@angular/cdk/scrolling";
import { NgTemplateOutlet } from "@angular/common";
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  effect,
  signal,
  untracked,
  viewChild,
} from "@angular/core";
import { Icon, IconComponent, SpinnerComponent, TooltipDirective } from "@cogno/shared/ui";
import { GitAvatarService } from "../git-avatar.service";
import { GitContextMenus } from "../git-context-menus.service";
import { GitRefActions } from "../git-ref-actions.service";
import { GitRepositoryService } from "../git-repository.service";
import { GitGraphColumn, GitViewState } from "../git-view-state.service";
import { GitWorktreeActions } from "../git-worktree-actions.service";
import {
  GraphRow,
  GraphSegment,
  layoutWips,
  PlacedWip,
  WipLink,
  WipSlot,
} from "../model/git-graph";
import { GitCommit, GitRefLabel, GitWorktree } from "../model/git-model";
import { folderName } from "../model/git-parsers";
import { authorInitials, formatCommitTime, graphColor } from "./git-format";
import { GIT_SHARED_STYLES } from "./git-styles";
import { PointerResize } from "./pointer-resize";

/** GitKraken's measures: the row, a lane as wide as an avatar, the avatar filling its lane. */
const ROW_HEIGHT = 28;
/** The next page of commits loads once the scroll gets this close to the end. */
const PREFETCH_ROWS = 50;
const LANE_WIDTH = 22;
const AVATAR_RADIUS = 11;
/** The graph column grows with the lanes up to this many, then clips. */
const MAX_VISIBLE_LANES = 12;
/** Room for the "Graph" header even with a single lane. */
const MIN_GRAPH_LANES = 3;
const MIN_COLUMN_WIDTH = 40;
const MAX_COLUMN_WIDTH = 800;
const DEFAULT_WIDTHS: Readonly<Record<Exclude<GitGraphColumn, "graph">, number>> = {
  refs: 144,
  author: 128,
  date: 152,
  sha: 72,
};

type GraphItem = {
  readonly kind: "commit";
  readonly commit: GitCommit;
  readonly row: GraphRow;
  readonly labels: ReadonlyArray<GitRefLabel>;
  /** The dashed lines of the work in progress rows above, in this row. */
  readonly wipLinks: ReadonlyArray<WipLink>;
};

/**
 * A row of the tree: a commit, the own work in progress, or another
 * worktree's with how many files differ there.
 */
type TreeRow =
  | GraphItem
  | { readonly kind: "wip"; readonly graph: WipSlot }
  | {
      readonly kind: "worktree-wip";
      readonly worktree: GitWorktree;
      readonly changes: number;
      readonly graph: WipSlot;
    };

/**
 * The commit graph: one row per commit with its branch and tag labels, the
 * lanes, message, author, date and sha. Only the visible rows are rendered.
 * The "Work in progress" row on top of the tree stands for the working tree
 * while there is something to commit, and scrolls with it. Another
 * worktree's stands right above the commit that worktree is on, as GitKraken
 * shows it.
 */
@Component({
  selector: "app-git-graph",
  standalone: true,
  imports: [
    CdkVirtualScrollViewport,
    CdkFixedSizeVirtualScroll,
    CdkVirtualForOf,
    IconComponent,
    SpinnerComponent,
    NgTemplateOutlet,
    TooltipDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    "[style.--graph-template]": "gridTemplate()",
    "[style.--git-row-height]": "rowHeight + 'px'",
  },
  template: `
    @if (repository.logError(); as error) {
      <div class="log-error" [title]="error">Commit graph could not be read: {{ error }}</div>
    }
    <div class="header section-header" (contextmenu)="menus.openColumnMenu($event)">
      <div class="columns header-cells">
      @if (visible("refs")) {
        <span class="col-refs"><span class="title">Branch / Tag</span><ng-container *ngTemplateOutlet="resizer; context: { $implicit: 'refs' }"></ng-container></span>
      }
      @if (visible("graph")) {
        <span class="col-graph"><span class="title">Graph</span><ng-container *ngTemplateOutlet="resizer; context: { $implicit: 'graph' }"></ng-container></span>
      }
      <span class="col-message"><span class="title">Commit Message</span></span>
      @if (visible("author")) {
        <span class="col-author"><ng-container *ngTemplateOutlet="resizer; context: { $implicit: 'author', side: 'left' }"></ng-container><span class="title">Author</span><ng-container *ngTemplateOutlet="resizer; context: { $implicit: 'author' }"></ng-container></span>
      }
      @if (visible("date")) {
        <span class="col-date"><span class="title">Date / Time</span><ng-container *ngTemplateOutlet="resizer; context: { $implicit: 'date' }"></ng-container></span>
      }
      @if (visible("sha")) {
        <span class="col-sha"><span class="title">SHA</span><ng-container *ngTemplateOutlet="resizer; context: { $implicit: 'sha' }"></ng-container></span>
      }
      </div>
      <button type="button" class="button icon-button column-settings" appTooltip="Column settings"
              (click)="menus.openColumnMenu($event)">
        <app-icon name="mdiCog"></app-icon>
      </button>
    </div>
    <ng-template #resizer let-column let-side="side">
      <span class="resizer" [class.left]="side === 'left'"
            (pointerdown)="startResize(column, $event, side === 'left' ? -1 : 1)" (pointermove)="resize($event)"
            (pointerup)="endResize($event)" (pointercancel)="endResize($event)" (dblclick)="resetWidth(column)"></span>
    </ng-template>
    <!-- A work in progress node: the graph's lines and the dashed ones of other rows passing by, its own running down to its commit. -->
    <ng-template #wipGraph let-wip>
      <span class="col-graph">
        <svg [attr.width]="width('graph')" [attr.height]="rowHeight">
          @for (line of wip.through; track $index) {
            <path [attr.d]="straightPath(line.lane)" [attr.stroke]="color(line.color)"></path>
          }
          @for (lane of wip.passing; track $index) {
            <path [attr.d]="straightPath(lane)" class="wip-link"></path>
          }
          @if (wip.linked) {
            <line [attr.x1]="laneX(wip.lane)" [attr.y1]="rowHeight / 2 + avatarRadius - 1" [attr.x2]="laneX(wip.lane)"
                  [attr.y2]="rowHeight" class="wip-link"></line>
          }
          <circle [attr.cx]="laneX(wip.lane)" [attr.cy]="rowHeight / 2" [attr.r]="avatarRadius - 1" class="wip-node"></circle>
        </svg>
      </span>
    </ng-template>

    <!-- The round cut for every avatar, in the image's own box so one serves all lanes. -->
    <svg class="defs" width="0" height="0" aria-hidden="true">
      <clipPath id="git-avatar-clip" clipPathUnits="objectBoundingBox">
        <circle cx="0.5" cy="0.5" r="0.5"></circle>
      </clipPath>
    </svg>

    @if (repository.reading()) {
      <div class="empty"><app-spinner class="small-icon"></app-spinner> Reading repository…</div>
    }
    <cdk-virtual-scroll-viewport class="viewport" [itemSize]="rowHeight" [minBufferPx]="400" [maxBufferPx]="800"
                                 (scrolledIndexChange)="loadMoreNearEnd()">
      <ng-container *cdkVirtualFor="let item of items(); trackBy: trackByRow; templateCacheSize: 0">
      <!-- The own work in progress row is the first row of the tree and scrolls with it. -->
      @if (item.kind === "wip") {
      <div class="columns row wip" [class.selected]="view.selection().kind === 'wip'" (click)="view.select({ kind: 'wip' })">
        @if (visible("refs")) {
          <span class="col-refs"></span>
        }
        @if (visible("graph")) {
          <ng-container *ngTemplateOutlet="wipGraph; context: { $implicit: item.graph }"></ng-container>
        }
        @if (conflictText(); as text) {
        <span class="col-message ellipsis wip-conflicts">
          <app-icon class="small-icon" name="mdiAlert"></app-icon>
          {{ text }}
        </span>
        } @else {
        <span class="col-message ellipsis">
          Work in progress
          <span class="wip-count subtle">
            @if (repository.changeCount() > 0) {
              {{ repository.changeCount() }} uncommitted {{ repository.changeCount() === 1 ? "change" : "changes" }}
            } @else {
              nothing to commit
            }
          </span>
        </span>
        }
      </div>
      } @else if (item.kind === "worktree-wip") {
      <!-- Another worktree's changes can only be worked on there: a double click goes to it, to its tab or a new one. -->
      <div class="columns row wip" [appTooltip]="item.worktree.path"
           (dblclick)="worktrees.goToWorktree(item.worktree.path)"
           (contextmenu)="menus.openWorktreeMenu($event, item.worktree)">
        @if (visible("refs")) {
          <span class="col-refs"></span>
        }
        @if (visible("graph")) {
          <ng-container *ngTemplateOutlet="wipGraph; context: { $implicit: item.graph }"></ng-container>
        }
        <span class="col-message ellipsis">
          <app-icon class="small-icon subtle" name="mdiPineTreeVariantOutline"></app-icon>
          Work in progress in {{ folder(item.worktree.path) }}
          <span class="wip-count subtle">
            {{ item.changes }} uncommitted {{ item.changes === 1 ? "change" : "changes" }}
          </span>
        </span>
      </div>
      } @else {
      <div class="columns row" [class.selected]="isSelected(item.commit.sha)"
           [style.--lane-color]="color(item.row.color)"
           (click)="view.select({ kind: 'commit', sha: item.commit.sha })"
           (contextmenu)="menus.openCommitMenu($event, item.commit)">
        @if (visible("refs")) {
        <span class="col-refs"
              (mouseenter)="showRefs(item, $event)" (mouseleave)="scheduleHideRefs()">
          @if (view.newBranchAt() === item.commit.sha) {
            <input class="text-input branch-input" type="text" placeholder="enter branch name"
                   spellcheck="false" autocomplete="off"
                   (click)="$event.stopPropagation()"
                   (keydown.enter)="$event.preventDefault(); refs.finishBranch(branchName.value)"
                   (keydown.escape)="$event.stopPropagation(); refs.cancelBranch()"
                   (blur)="refs.cancelBranch()" #branchName />
          } @else if (item.labels.length > 0) {
            <span class="label small" [class.head-label]="item.labels[0].isHead"
                  (dblclick)="$event.stopPropagation(); refs.goToLabel(item.labels[0])"
                  (contextmenu)="openLabelMenu($event, item.labels[0])">
              <app-icon class="label-icon" [name]="labelIcon(item.labels[0])"></app-icon>
              @if (item.labels[0].remotes.length > 0) {
                <app-icon class="label-icon" name="mdiCloudOutline" [appTooltip]="item.labels[0].remotes.join(', ')"></app-icon>
              }
              <span class="ellipsis">{{ item.labels[0].name }}</span>
              @if (worktreeTooltip(item.labels[0]); as tooltip) {
                <app-icon class="label-icon" name="mdiPineTreeVariantOutline" [appTooltip]="tooltip"></app-icon>
              }
            </span>
            @if (item.labels.length > 1) {
              <span class="more small subtle">+{{ item.labels.length - 1 }}</span>
            }
          }
        </span>
        }
        @if (visible("graph")) {
          <span class="col-graph">
            <svg [attr.width]="width('graph')" [attr.height]="rowHeight">
              @for (segment of item.row.segments; track $index) {
                <path [attr.d]="segmentPath(segment)" [attr.stroke]="color(segment.color)"></path>
              }
              @for (link of item.wipLinks; track $index) {
                <path [attr.d]="wipLinkPath(link)" class="wip-link"></path>
              }
              <g [appTooltip]="item.commit.author + ' <' + item.commit.email + '>'">
                @if (item.commit.parents.length > 1) {
                  <circle [attr.cx]="laneX(item.row.lane)" [attr.cy]="rowHeight / 2" r="3"
                          [attr.fill]="color(item.row.color)"></circle>
                } @else if (avatars.url(item.commit.email); as avatar) {
                  <image [attr.href]="avatar" clip-path="url(#git-avatar-clip)"
                         [attr.x]="laneX(item.row.lane) - avatarRadius" [attr.y]="rowHeight / 2 - avatarRadius"
                         [attr.width]="avatarRadius * 2" [attr.height]="avatarRadius * 2"
                         (error)="avatars.markFailed(item.commit.email)"></image>
                  <circle [attr.cx]="laneX(item.row.lane)" [attr.cy]="rowHeight / 2" [attr.r]="avatarRadius - 1"
                          [attr.stroke]="color(item.row.color)" class="avatar-ring"></circle>
                } @else {
                  <!-- The author's initials on the lane colour until the avatar is there. -->
                  <circle [attr.cx]="laneX(item.row.lane)" [attr.cy]="rowHeight / 2" [attr.r]="avatarRadius"
                          [attr.fill]="color(item.row.color)"></circle>
                  <text [attr.x]="laneX(item.row.lane)" [attr.y]="rowHeight / 2" class="avatar-initials">
                    {{ initials(item.commit.author) }}
                  </text>
                }
              </g>
            </svg>
          </span>
        }
        <span class="col-message stripe ellipsis" [class.subtle]="item.commit.parents.length > 1">{{ item.commit.subject }}</span>
        @if (visible("author")) {
          <span class="col-author ellipsis subtle" [appTooltip]="item.commit.email">{{ item.commit.author }}</span>
        }
        @if (visible("date")) {
          <span class="col-date ellipsis subtle">{{ time(item.commit.timestamp) }}</span>
        }
        @if (visible("sha")) {
          <span class="col-sha mono subtle">{{ item.commit.sha.slice(0, 7) }}</span>
        }
      </div>
      }
      </ng-container>
    </cdk-virtual-scroll-viewport>

    <!-- All refs of a commit, unfolded in place over the hovered label like
         GitKraken does: the stack starts where the label is, so the pointer is
         already inside it. Rendered outside the viewport, whose transform and
         clipping would hide it. -->
    @if (refsPopover(); as popover) {
      <div class="refs-stack" [style.left.px]="popover.x" [style.top.px]="popover.y"
           [style.--lane-color]="color(popover.color)"
           (mouseenter)="keepRefs()" (mouseleave)="scheduleHideRefs()">
        @for (label of popover.labels; track label.kind + label.name) {
          <span class="label small stacked" [class.head-label]="label.isHead"
                (dblclick)="refs.goToLabel(label)" (contextmenu)="openLabelMenu($event, label)">
            <app-icon class="label-icon" [name]="labelIcon(label)"></app-icon>
            @if (label.remotes.length > 0) {
              <app-icon class="label-icon" name="mdiCloudOutline" [appTooltip]="label.remotes.join(', ')"></app-icon>
            }
            <span class="ellipsis">{{ label.name }}</span>
            @if (worktreeTooltip(label); as tooltip) {
              <app-icon class="label-icon" name="mdiPineTreeVariantOutline" [appTooltip]="tooltip"></app-icon>
            }
            @if (label.isHead) {
              <app-icon class="label-icon head-check" name="mdiCheck"></app-icon>
            }
          </span>
        }
      </div>
    }
  `,
  styles: [
    GIT_SHARED_STYLES,
    `
      :host {
        position: relative;
        display: flex;
        flex-direction: column;
        min-height: 0;
        min-width: 0;
        height: 100%;
        container-type: inline-size;
      }
      .columns {
        display: grid;
        grid-template-columns: var(--graph-template);
        align-items: center;
        column-gap: var(--git-gutter);
        padding: 0 var(--git-gutter);
      }
      .columns > span { position: relative; min-width: 0; }
      .header {
        padding: 0;
        gap: 0;
        font-size: 0.72em;
        border-bottom: 1px solid var(--git-border);
      }
      /* The fixed column widths may exceed the panel: the viewport clips the rows, this clips the
         header cells in front of the settings button, which always stays in view. */
      .header-cells { flex: 1 1 auto; min-width: 0; overflow: hidden; }
      /* The cell stays open for its handle, which sits in the gap beside it; the text clips on its own. */
      .header-cells > span { white-space: nowrap; }
      /* The title keeps its distance from the divider in front of it, as in GitKraken. */
      .title { display: block; padding-left: 0.4rem; overflow: hidden; text-overflow: ellipsis; }
      .column-settings {
        flex: none;
        width: 22px;
        height: 22px;
        margin-right: 2px;
        color: var(--git-subtle);
      }
      .column-settings app-icon { width: 0.9rem; height: 0.9rem; }
      .resizer {
        position: absolute;
        top: 0;
        bottom: 0;
        right: calc(var(--git-gutter) * -0.5 - 3px);
        width: 7px;
        cursor: col-resize;
        touch-action: none;
      }
      .resizer.left { right: auto; left: calc(var(--git-gutter) * -0.5 - 3px); }
      /* The column divider, through the middle of the handle. */
      .resizer::before {
        content: "";
        position: absolute;
        top: 0;
        bottom: 0;
        left: 3px;
        width: 1px;
        background: var(--git-border);
      }
      .resizer.active::before { width: 2px; left: 2.5px; background: var(--highlight-color); }
      .row { height: var(--git-row-height); display: grid; }
      .viewport { flex: 1 1 auto; min-height: 0; }
      .log-error {
        padding: 0.25rem 0.5rem;
        font-size: 0.85em;
        color: var(--git-subtle);
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .row .col-graph { height: var(--git-row-height); overflow: hidden; }
      /* The commit's lane colour, as a stripe in front of its message like in GitKraken;
         a little shorter than the row so the stripes of neighbouring rows stay apart. */
      .row .stripe {
        height: calc(var(--git-row-height) - 8px);
        line-height: calc(var(--git-row-height) - 8px);
        padding-left: 0.4rem;
        border-left: 2px solid var(--lane-color);
      }
      .col-graph svg { display: block; }
      .defs { position: absolute; }
      .col-graph path { fill: none; stroke-width: 2; }
      /* The lane colour framing the avatar, over its edge. */
      .avatar-ring { fill: none; stroke-width: 2; }
      .avatar-initials {
        fill: var(--background-color);
        font-size: 9px;
        font-weight: 600;
        text-anchor: middle;
        dominant-baseline: central;
        pointer-events: none;
      }
      .wip-node { fill: none; stroke: var(--git-subtle); stroke-width: 2; stroke-dasharray: 3 2; }
      .wip-link { stroke: var(--git-subtle); stroke-width: 2; stroke-dasharray: 3 2; }
      .wip-count { margin-left: var(--git-gutter); font-style: italic; }
      .wip-conflicts {
        display: flex;
        align-items: center;
        gap: 0.35rem;
        padding-left: var(--git-gutter);
        color: var(--background-color);
        background: var(--git-conflict);
      }
      .row .col-refs { display: flex; align-items: center; gap: 0.25rem; overflow: hidden; }
      .label {
        display: inline-flex;
        align-items: center;
        gap: 0.2rem;
        min-width: 0;
        max-width: 100%;
        padding: 0 0.35rem;
        border-radius: 3px;
        line-height: 18px;
        /* A label is clicked, not read: the arrow, and a double click checks out instead of selecting. */
        cursor: default;
        user-select: none;
        /* The colored tabs' scheme: the lane colour shows a little on every label, fully on the
           checked-out one, with the same steps on hover. */
        color: color-mix(in srgb, var(--foreground-color) var(--opacity-subtle), transparent);
        border: 1px solid color-mix(in srgb, var(--lane-color) calc(var(--menu-opacity-ct2) * 0.6), transparent);
        background: color-mix(in srgb, var(--lane-color) calc(var(--menu-opacity-ct2) * 0.45), transparent);
      }
      .label:hover {
        color: var(--foreground-color);
        border-color: color-mix(in srgb, var(--lane-color) var(--menu-opacity-ct), transparent);
        background: color-mix(in srgb, var(--lane-color) calc(var(--menu-opacity-ct) * 0.7), transparent);
      }
      .label.head-label {
        color: var(--foreground-color);
        border-color: var(--lane-color);
        background: color-mix(in srgb, var(--lane-color) var(--menu-opacity-ct), transparent);
      }
      .label.head-label:hover {
        background: color-mix(in srgb, var(--lane-color) calc(var(--menu-opacity-ct) * 1.15), transparent);
      }
      .branch-input { height: 22px; padding: 0 0.4rem; font-size: var(--git-font-small); }
      .label-icon { width: 12px; height: 12px; flex: 0 0 auto; }
      .refs-stack {
        position: absolute;
        z-index: 20;
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 8rem;
        max-width: 22rem;
        max-height: 50vh;
        overflow: auto;
        padding: 2px;
        margin: -3px 0 0 -3px;
        background: var(--background-color);
        border: 1px solid var(--git-border);
        border-radius: 4px;
        box-shadow: 0 6px 18px rgba(0, 0, 0, 0.35);
      }
      .label.stacked { max-width: none; }
      .head-check { color: var(--color-green); margin-left: auto; }
    `,
  ],
})
export class GitGraphComponent {
  readonly rowHeight = ROW_HEIGHT;
  readonly avatarRadius = AVATAR_RADIUS;
  private readonly viewport = viewChild(CdkVirtualScrollViewport);

  /** The linked worktree this tab stands in; none in the repository's main worktree. */
  private readonly linkedWorktree = computed(() => {
    const current = this.repository.worktrees().find((worktree) => worktree.isCurrent);
    return current && !current.isMain ? current.path : undefined;
  });
  /** The work in progress row says so when git stopped on conflicts. */
  readonly conflictText = computed(() => {
    const count = this.repository.status().conflicted.length;
    const operation = this.repository.operation();
    if (count === 0 || !operation) return null;
    const files = `${count} file conflict${count === 1 ? " was" : "s were"} found`;
    const branch = this.repository.head().branch;
    return operation === "merge" && branch
      ? `${files} when attempting to merge into ${branch}`
      : `${files} during the ${operation.replace("-", " ")}`;
  });

  /** The other worktrees with changes, and where the work in progress rows go. */
  private readonly wipLayout = computed(() => {
    const indexBySha = new Map(
      this.repository.commits().map((commit, index) => [commit.sha, index]),
    );
    /** The commit's row, null while it is not loaded. */
    const indexOf = (sha: string | null) => (sha === null ? null : (indexBySha.get(sha) ?? null));
    const changes = this.repository.worktreeChanges();
    const wips = this.repository.worktrees().flatMap((worktree) => {
      const count = changes.get(worktree.path);
      return count === undefined
        ? []
        : [{ worktree, changes: count, commitIndex: indexOf(worktree.head) }];
    });
    const layout = layoutWips(
      this.repository.graph(),
      this.view.wipVisible() ? indexOf(this.repository.head().sha) : null,
      wips.map((wip) => wip.commitIndex),
    );
    return { wips, layout };
  });

  /**
   * The rows of the tree. On top this worktree's work in progress while it
   * has something to commit, hanging from HEAD by a dashed line. Each other
   * worktree with changes stands right above the commit it is on; one whose
   * commit is not loaded waits on top, without a line.
   */
  readonly items = computed<TreeRow[]>(() => {
    const rows = this.repository.graph();
    const labels = this.repository.refLabels();
    const { wips, layout } = this.wipLayout();
    const worktreeRow = (placed: PlacedWip): TreeRow => {
      const wip = wips[placed.worktree] as (typeof wips)[number];
      return {
        kind: "worktree-wip",
        worktree: wip.worktree,
        changes: wip.changes,
        graph: placed.slot,
      };
    };

    const items: TreeRow[] = this.view.wipVisible() ? [{ kind: "wip", graph: layout.own }] : [];
    for (const placed of layout.top) items.push(worktreeRow(placed));
    this.repository.commits().forEach((commit, index) => {
      for (const placed of layout.above[index] ?? []) items.push(worktreeRow(placed));
      items.push({
        kind: "commit",
        commit,
        row: rows[index] as GraphRow,
        labels: labels.get(commit.sha) ?? [],
        wipLinks: layout.inCommitRows[index] ?? [],
      });
    });
    return items;
  });
  /** The row the selection stands for, named as `rowKey` names it. */
  private selectedRow(): string {
    const selection = this.view.selection();
    return selection.kind === "wip" ? WIP_ROW : selection.sha;
  }
  /** The graph column follows the lanes unless the user dragged it. */
  private readonly graphWidth = computed(() => {
    const lanes = this.repository
      .graph()
      .reduce((max, row) => Math.max(max, row.width), this.wipLayout().layout.width);
    const visible = Math.min(Math.max(lanes, MIN_GRAPH_LANES), MAX_VISIBLE_LANES);
    return visible * LANE_WIDTH + LANE_WIDTH / 2;
  });
  /** The grid of the visible columns; the message column takes what is left. */
  readonly gridTemplate = computed(() => {
    const hidden = this.view.hiddenColumns();
    const tracks: string[] = [];
    if (!hidden.has("refs")) tracks.push(`${this.width("refs")}px`);
    if (!hidden.has("graph")) tracks.push(`${this.width("graph")}px`);
    tracks.push("minmax(6rem, 1fr)");
    if (!hidden.has("author")) tracks.push(`${this.width("author")}px`);
    if (!hidden.has("date")) tracks.push(`${this.width("date")}px`);
    if (!hidden.has("sha")) tracks.push(`${this.width("sha")}px`);
    return tracks.join(" ");
  });
  private readonly resizing = new PointerResize<GitGraphColumn>();
  /** The hovered commit's refs, positioned under its cell. */
  readonly refsPopover = signal<{
    labels: ReadonlyArray<GitRefLabel>;
    color: number;
    x: number;
    y: number;
  } | null>(null);
  private hideRefsTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    readonly repository: GitRepositoryService,
    readonly avatars: GitAvatarService,
    readonly refs: GitRefActions,
    readonly menus: GitContextMenus,
    readonly worktrees: GitWorktreeActions,
    readonly view: GitViewState,
    private readonly host: ElementRef<HTMLElement>,
  ) {
    // The name field appears once the row is rendered, which the reveal above may delay.
    effect(() => {
      if (!this.view.newBranchAt()) return;
      let attempts = 0;
      const focus = () => {
        const input = this.host.nativeElement.querySelector<HTMLInputElement>(".branch-input");
        if (input) input.focus();
        else if (attempts++ < 10) requestAnimationFrame(focus);
      };
      requestAnimationFrame(focus);
    });
    // A row the person selects comes into view: it moves with the arrow keys,
    // and a tree that takes a diff's place again starts where the selection
    // is. Scrolls just far enough, and not at all for a row that is seen.
    // Follows what the person chose, not the row it stands for: that one
    // changes by itself between the work in progress and HEAD whenever the
    // working tree gets dirty or clean, and must not take the tree away from
    // where the person reads.
    effect((onCleanup) => {
      this.view.choice();
      const viewport = this.viewport();
      if (!viewport) return;
      // Once the viewport knows its size, which it does not while it is created.
      const frame = requestAnimationFrame(() => {
        const visibleHeight = viewport.getViewportSize();
        const selected = this.selectedRow();
        const index = this.items().findIndex((item) => rowKey(item) === selected);
        if (index === -1 || visibleHeight === 0) return;
        const top = index * this.rowHeight;
        const visibleTop = viewport.measureScrollOffset("top");
        if (top < visibleTop) viewport.scrollToOffset(top);
        else if (top + this.rowHeight > visibleTop + visibleHeight) {
          viewport.scrollToOffset(top + this.rowHeight - visibleHeight);
        }
      });
      onCleanup(() => cancelAnimationFrame(frame));
    });
    effect(() => {
      const sha = this.view.reveal();
      const items = this.items();
      const viewport = this.viewport();
      if (!sha || !viewport) return;
      const index = items.findIndex((item) => item.kind === "commit" && item.commit.sha === sha);
      if (index === -1) return;
      untracked(() => {
        viewport.scrollToIndex(Math.max(0, index - 3));
        this.view.reveal.set(null);
      });
    });
  }

  trackByRow = (_index: number, item: TreeRow) => rowKey(item);

  folder(path: string): string {
    return folderName(path);
  }

  /** The next page follows the scroll instead of a button; one request at a time. */
  loadMoreNearEnd(): void {
    const viewport = this.viewport();
    if (!viewport || !this.repository.hasMoreCommits() || this.repository.loading()) return;
    if (viewport.getRenderedRange().end < this.items().length - PREFETCH_ROWS) return;
    void this.repository.loadMoreCommits();
  }

  visible(column: GitGraphColumn): boolean {
    return !this.view.hiddenColumns().has(column);
  }

  width(column: GitGraphColumn): number {
    const dragged = this.view.columnWidths()[column];
    if (dragged !== undefined) return dragged;
    return column === "graph" ? this.graphWidth() : DEFAULT_WIDTHS[column];
  }

  /** `direction` is 1 for a handle on the column's right edge, -1 on its left: dragging left widens it. */
  startResize(column: GitGraphColumn, event: PointerEvent, direction: 1 | -1 = 1): void {
    event.stopPropagation();
    this.resizing.start(event, column, this.width(column), direction);
  }

  resize(event: PointerEvent): void {
    const drag = this.resizing.move(event);
    if (!drag) return;
    this.view.columnWidths.update((widths) => ({
      ...widths,
      [drag.target]: Math.round(Math.min(MAX_COLUMN_WIDTH, Math.max(MIN_COLUMN_WIDTH, drag.width))),
    }));
  }

  endResize(event: PointerEvent): void {
    this.resizing.end(event);
  }

  /** Back to the default width, or for the graph to following the lanes. */
  resetWidth(column: GitGraphColumn): void {
    this.view.columnWidths.update(({ [column]: _dropped, ...rest }) => rest);
  }

  isSelected(sha: string): boolean {
    const selection = this.view.selection();
    return selection.kind === "commit" && selection.sha === sha;
  }

  laneX(lane: number): number {
    return lane * LANE_WIDTH + LANE_WIDTH / 2 + 2;
  }

  /** A straight line, or a curve between two lanes in the half of the row it belongs to. */
  segmentPath(segment: Pick<GraphSegment, "half" | "from" | "to">): string {
    const x1 = this.laneX(segment.from);
    const x2 = this.laneX(segment.to);
    const middle = ROW_HEIGHT / 2;
    const [y1, y2] = segment.half === "top" ? [0, middle] : [middle, ROW_HEIGHT];
    if (x1 === x2) return `M ${x1} ${y1} L ${x2} ${y2}`;
    const bend = (y2 - y1) / 2;
    return `M ${x1} ${y1} C ${x1} ${y1 + bend} ${x2} ${y2 - bend} ${x2} ${y2}`;
  }

  /** Straight through the row, or from the row's top into the commit's node. */
  wipLinkPath(link: WipLink): string {
    return link.end
      ? this.segmentPath({ half: "top", from: link.from, to: link.to })
      : this.straightPath(link.from);
  }

  /** Straight through the row in one lane. */
  straightPath(lane: number): string {
    const x = this.laneX(lane);
    return `M ${x} 0 L ${x} ${ROW_HEIGHT}`;
  }

  color(index: number): string {
    return graphColor(index);
  }

  time(seconds: number): string {
    return formatCommitTime(seconds);
  }

  initials(author: string): string {
    return authorInitials(author);
  }

  /** What the label is: a local branch, a remote one or a tag. */
  labelIcon(label: GitRefLabel): Icon {
    if (label.kind === "tag") return "mdiTagOutline";
    if (label.kind === "remote") return "mdiCloudOutline";
    return "mdiLaptop";
  }

  /**
   * A branch a linked worktree has checked out carries a tree after its name,
   * as in GitKraken: another worktree's, and this tab's own branch when the tab
   * stands in one. Empty for any other label.
   */
  worktreeTooltip(label: GitRefLabel): string {
    const worktree = this.worktreeOf(label);
    if (!worktree) return "";
    return label.isHead
      ? `This tab is in the worktree ${worktree}`
      : `Checked out in worktree ${worktree}`;
  }

  private worktreeOf(label: GitRefLabel): string | undefined {
    return label.isHead ? this.linkedWorktree() : label.worktree;
  }

  showRefs(item: GraphItem, event: MouseEvent): void {
    this.keepRefs();
    if (item.labels.length < 2) {
      this.refsPopover.set(null);
      return;
    }
    const cell = event.currentTarget as HTMLElement;
    const label = cell.querySelector(".label") ?? cell;
    // Coordinates relative to the host: it is the containing block of the stack.
    const host = this.host.nativeElement.getBoundingClientRect();
    const rect = label.getBoundingClientRect();
    this.refsPopover.set({
      labels: item.labels,
      color: item.row.color,
      x: rect.left - host.left,
      y: rect.top - host.top,
    });
  }

  keepRefs(): void {
    if (this.hideRefsTimer !== null) clearTimeout(this.hideRefsTimer);
    this.hideRefsTimer = null;
  }

  /** A short grace period lets the pointer travel from the cell into the popover. */
  scheduleHideRefs(): void {
    this.keepRefs();
    this.hideRefsTimer = setTimeout(() => this.refsPopover.set(null), 150);
  }

  openLabelMenu(event: MouseEvent, label: GitRefLabel): void {
    const refs = this.repository.refs();
    if (label.kind === "branch") {
      const branch = refs.branches.find((b) => b.name === label.name);
      if (branch) this.menus.openBranchMenu(event, branch);
    } else if (label.kind === "remote") {
      const remoteBranch = refs.remoteBranches.find((b) => b.name === label.name);
      if (remoteBranch) this.menus.openRemoteBranchMenu(event, remoteBranch);
    } else {
      const tag = refs.tags.find((t) => t.name === label.name);
      if (tag) this.menus.openTagMenu(event, tag);
    }
  }
}

const WIP_ROW = "wip";

/** What names a row of the tree: a commit's sha, or which work in progress it is. */
function rowKey(item: TreeRow): string {
  if (item.kind === "wip") return WIP_ROW;
  return item.kind === "worktree-wip" ? `wip:${item.worktree.path}` : item.commit.sha;
}
