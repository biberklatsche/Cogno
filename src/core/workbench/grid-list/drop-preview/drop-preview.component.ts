import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  effect,
  OnDestroy,
  signal,
  untracked,
} from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { DragDropService } from "@cogno/core/workbench/drag-drop/drag-drop.service";
import type { Dragged, PaneDropTarget } from "@cogno/core/workbench/drag-drop/drop-target";
import { type PaneConfig, terminalIdsOf } from "@cogno/core/workbench/grid-layout";
import { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import { afterDrop, Box, boxesOf, edgeOf, leafOf } from "./drop-layout";

/** How long a box takes to its new place; the same in the CSS below. */
const MOVE_MS = 150;
/** How long the overlay takes to fade; the same in the CSS below. */
const FADE_MS = 120;

/** A pane of the layout after the drop: where it stands now and where it is going. */
type Item = {
  readonly key: string;
  readonly label: string;
  /** Where it starts: its place now, or the edge it grows from. */
  readonly home: Box;
  readonly box: Box;
  /** It is what comes in. */
  readonly land: boolean;
  readonly gone: boolean;
};

type Plan = Omit<Item, "box" | "gone"> & { readonly to: Box };

/**
 * What the shown grid will look like when the dragged pane or tab is dropped
 * on the pane under the pointer: a box for every pane of the layout after the
 * drop, laid over the grid. The boxes move from where the panes stand now;
 * what comes in grows from the edge it lands on. Only the overlay moves - the
 * terminals under it keep their size until the drop.
 */
@Component({
  selector: "app-drop-preview",
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { "[class.on]": "on()", "aria-hidden": "true" },
  template: `
    @for (item of items(); track item.key) {
      <div
        class="box"
        [class.land]="item.land"
        [class.gone]="item.gone"
        [style.left.px]="item.box.x"
        [style.top.px]="item.box.y"
        [style.width.px]="item.box.w"
        [style.height.px]="item.box.h"
      >
        <span class="label">{{ item.label }}</span>
      </div>
    }
  `,
  styles: `
    :host {
      position: absolute;
      inset: 0;
      z-index: 40;
      pointer-events: none;
      background: var(--app-background);
      opacity: 0;
      transition: opacity ${FADE_MS}ms ease-out;
    }
    :host(.on) {
      opacity: 1;
    }

    /* Width and height move, not a scale: a scaled box would stretch its frame
       and corners. They are empty boxes, so laying them out costs little. */
    .box {
      position: absolute;
      box-sizing: border-box;
      display: flex;
      align-items: flex-start;
      justify-content: center;
      padding-top: 4px;
      overflow: hidden;
      border: 1px solid var(--unselected-border-color);
      border-radius: var(--frame-border-radius);
      background: var(--background-color);
      transition:
        left ${MOVE_MS}ms ease-out,
        top ${MOVE_MS}ms ease-out,
        width ${MOVE_MS}ms ease-out,
        height ${MOVE_MS}ms ease-out,
        opacity ${FADE_MS}ms ease-out;
    }
    .box.land {
      border-color: var(--highlight-color);
      background: color-mix(in srgb, var(--highlight-color) 14%, var(--background-color));
    }
    .box.gone {
      opacity: 0;
    }

    .label {
      max-width: 90%;
      overflow: hidden;
      white-space: nowrap;
      text-overflow: ellipsis;
      font-family: var(--font-family);
      font-size: calc(var(--font-size) * 0.9);
      color: var(--foreground-color);
      opacity: 0.6;
    }
    .land .label {
      color: var(--highlight-color);
      opacity: 1;
    }

    @media (prefers-reduced-motion: reduce) {
      :host,
      .box {
        transition: none;
      }
    }
  `,
})
export class DropPreviewComponent implements OnDestroy {
  readonly items = signal<readonly Item[]>([]);
  readonly on = signal(false);

  private readonly activeTabId;
  private readonly maximizedTerminalId;
  /** The grid's box and the gap between its panes, read once per drag. */
  private measured: { box: Box; gap: number } | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private frame: number | undefined;

  constructor(
    private readonly gridListService: GridListService,
    private readonly dragDrop: DragDropService,
    private readonly host: ElementRef<HTMLElement>,
  ) {
    this.activeTabId = toSignal(gridListService.activeTabId$);
    this.maximizedTerminalId = toSignal(gridListService.maximizedTerminalId$);
    effect(() => {
      const dragged = this.dragDrop.dragged();
      const target = this.dragDrop.target();
      untracked(() => {
        if (!dragged) {
          // Released: the grid shows the drop itself.
          this.clear();
          return;
        }
        const plans = target?.kind === "pane" ? this.plan(dragged, target) : undefined;
        if (plans) this.show(plans);
        else this.retreat();
      });
    });
  }

  ngOnDestroy(): void {
    this.clear();
  }

  /** The panes of the shown grid after the drop, each with where it starts and where it goes. */
  private plan(dragged: Dragged, drop: PaneDropTarget): Plan[] | undefined {
    const grids = this.gridListService.getGridConfigs();
    const shown = grids.find((grid) => grid.tabId === this.activeTabId())?.pane;
    const incoming =
      dragged.kind === "pane"
        ? grids.map((grid) => leafOf(grid.pane, dragged.terminalId)).find((leaf) => !!leaf)
        : grids.find((grid) => dragged.kind === "tab" && grid.tabId === dragged.tabId)?.pane;
    if (!shown || !incoming) return undefined;
    const { box, gap } = this.measure();
    const now = this.boxesNow(shown, box, gap);
    const target = now.get(drop.terminalId);
    if (!target) return undefined;
    const next = boxesOf(afterDrop(shown, incoming, drop), box, gap);
    const coming = new Set(terminalIdsOf(incoming));
    return [...next].map(([key, to]) => ({
      key,
      label: this.gridListService.findTitleByTerminalId(key) ?? "",
      // What comes in grows from the edge it lands on; a pane a maximized one hid, in its place.
      home: now.get(key) ?? (coming.has(key) ? edgeOf(target, drop.side) : { ...to, w: 0 }),
      to,
      land: coming.has(key),
    }));
  }

  /** Where the panes stand now: a maximized one fills the grid alone, the drop restores the others. */
  private boxesNow(shown: PaneConfig, box: Box, gap: number): Map<string, Box> {
    const maximized = this.maximizedTerminalId();
    return maximized && leafOf(shown, maximized)
      ? new Map([[maximized, box]])
      : boxesOf(shown, box, gap);
  }

  private measure(): { box: Box; gap: number } {
    if (!this.measured) {
      const host = this.host.nativeElement;
      const gap = Number.parseFloat(getComputedStyle(host).getPropertyValue("--pane-gap"));
      this.measured = {
        box: { x: 0, y: 0, w: host.clientWidth, h: host.clientHeight },
        gap: Number.isFinite(gap) ? gap : 0,
      };
    }
    return this.measured;
  }

  /**
   * Boxes already shown move on to their new place; new ones appear where they
   * start and move a frame later, so the move is seen; the others fade.
   */
  private show(plans: Plan[]): void {
    this.cancel();
    this.on.set(true);
    const shown = new Map(this.items().map((item) => [item.key, item]));
    const planned = new Set(plans.map((plan) => plan.key));
    const items: Item[] = plans.map(({ to, ...plan }) => {
      const before = shown.get(plan.key);
      return { ...plan, box: before && !before.gone ? before.box : plan.home, gone: false };
    });
    const leaving = [...shown.values()].filter((item) => !planned.has(item.key));
    this.items.set([...items, ...leaving.map((item) => ({ ...item, gone: true }))]);
    this.nextFrame(() => {
      const target = new Map(plans.map((plan) => [plan.key, plan.to]));
      this.items.update((all) =>
        all.map((item) => {
          const to = target.get(item.key);
          return to ? { ...item, box: to } : item;
        }),
      );
    });
    this.later(MOVE_MS + 10, () =>
      this.items.update((all) => all.filter((item) => planned.has(item.key))),
    );
  }

  /** The pointer left every pane: the boxes go back to where they started, then the overlay fades. */
  private retreat(): void {
    if (this.items().length === 0) return;
    this.cancel();
    this.items.update((all) =>
      all.map((item) => ({
        ...item,
        box: item.home,
        gone: item.home.w === 0 || item.home.h === 0,
      })),
    );
    this.later(MOVE_MS, () => {
      this.on.set(false);
      this.later(FADE_MS + 10, () => this.items.set([]));
    });
  }

  private clear(): void {
    this.cancel();
    this.measured = undefined;
    this.on.set(false);
    this.items.set([]);
  }

  private nextFrame(callback: () => void): void {
    this.frame = requestAnimationFrame(() => {
      this.frame = requestAnimationFrame(() => {
        this.frame = undefined;
        callback();
      });
    });
  }

  private later(ms: number, callback: () => void): void {
    this.timer = setTimeout(callback, ms);
  }

  private cancel(): void {
    if (this.frame !== undefined) cancelAnimationFrame(this.frame);
    this.frame = undefined;
    clearTimeout(this.timer);
    this.timer = undefined;
  }
}
