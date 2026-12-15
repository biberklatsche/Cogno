import { NgComponentOutlet, NgTemplateOutlet } from "@angular/common";
import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  EffectRef,
  ElementRef,
  effect,
  input,
  OnDestroy,
  signal,
  ViewChild,
} from "@angular/core";
import { ActionKeybindingPipe } from "@cogno/core/infrastructure/keybindings/pipe/action-keybinding.pipe";
import { DragDropService } from "@cogno/core/workbench/drag-drop/drag-drop.service";
import type { PanelDropTarget } from "@cogno/core/workbench/drag-drop/drop-target";
import { IconComponent, SIDE_MENU_SEARCH_INPUT_SELECTOR, TooltipDirective } from "@cogno/shared/ui";
import { SideMenuItem, SideMenuService } from "./+state/side-menu.service";

/**
 * Takes the keyboard to the panel: to its search field when it has one, with
 * the text selected so typing replaces it, and to the panel itself otherwise.
 * Not when the keyboard is already inside: a click on a field of a panel that
 * did not have the keyboard focuses that field first, and taking it elsewhere
 * afterwards would leave the field without it.
 */
export function focusPanel(panel: HTMLElement | undefined): void {
  if (!panel || panel.contains(document.activeElement)) return;
  const searchField = panel.querySelector<HTMLInputElement>(SIDE_MENU_SEARCH_INPUT_SELECTOR);
  if (!searchField) {
    panel.focus();
    return;
  }
  searchField.focus();
  searchField.select();
}

/** The width set on a panel, without its padding and border: what `style.width` means. */
function contentWidth(panel: HTMLElement): number {
  return Number.parseFloat(getComputedStyle(panel).width);
}

/**
 * The width a panel gets while its edge is dragged: it follows the pointer,
 * but grows no further than the room the terminals have left above their floor.
 */
export function resizedPanelWidth(startWidth: number, draggedBy: number, room: number): number {
  return Math.min(startWidth + draggedBy, startWidth + Math.max(0, room));
}

/** What lies beside a panel needs this much to be read; with less it covers the panel too. */
const MINIMUM_BESIDE_WIDTH_PX = 400;

/**
 * How far from the row's right edge what lies beside a panel ends: at the
 * panel's left edge, or at its right one when there is too little room beside it.
 */
export function besideRight(
  rowWidth: number,
  panel: { readonly left: number; readonly width: number },
): number {
  return rowWidth - panel.left - (panel.left < MINIMUM_BESIDE_WIDTH_PX ? panel.width : 0);
}

/** How far left of the first panel the pointer still aims at the place before it. */
const BEFORE_FIRST_PANEL_PX = 24;

/** A pinned panel in the row, as it stands when a drag starts. */
type StandingPanel = { readonly label: string; readonly left: number; readonly width: number };

/**
 * Where a dragged panel lands among the `panels`, given left to right: between
 * the two whose middles the pointer is between. None over the terminals, nor
 * where the panel stands already.
 */
export function panelPlace(
  panels: ReadonlyArray<StandingPanel>,
  dragged: string,
  clientX: number,
): PanelDropTarget | undefined {
  const first = panels[0];
  if (!first || clientX < first.left - BEFORE_FIRST_PANEL_PX) return undefined;
  const place = panels.filter((panel) => panel.left + panel.width / 2 < clientX).length;
  const from = panels.findIndex((panel) => panel.label === dragged);
  if (place === from || place === from + 1) return undefined;
  return place < panels.length
    ? { kind: "panel", label: panels[place].label, side: "before" }
    : { kind: "panel", label: panels[place - 1].label, side: "after" };
}

@Component({
  selector: "app-side-menu",
  imports: [
    IconComponent,
    NgComponentOutlet,
    NgTemplateOutlet,
    TooltipDirective,
    ActionKeybindingPipe,
  ],
  host: {
    "[style.--panel-min-width.px]": "minimumPanelWidthInPixels",
    "[style.--open-pinned-panels]": "openPinnedPanels()",
  },
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
        @for (item of openItems(); track item.label) {
            <ng-container *ngTemplateOutlet="panel; context: { $implicit: item, floating: item.label === floatingLabel() }"></ng-container>
        }
        @if (beside(); as component) {
            <section class="beside base-overlay" [attr.data-label]="focusedLabel()" [style.right.px]="besideRight()" [style.opacity]="draggingPanel() ? 0 : null" tabindex="-1">
                <ng-container *ngComponentOutlet="component"></ng-container>
            </section>
        }
        <menu #menuCol [style.order]="panelOrder().length" [class.hidden]="railItems().length === 0">
            @for (menuItem of visibleItems(); track menuItem.id ?? menuItem.label) {
                <ng-container *ngTemplateOutlet="menuButton; context: { $implicit: menuItem }"></ng-container>
            }
            <span class="menu-spacer"></span>
            @for (menuItem of bottomItems(); track menuItem.id ?? menuItem.label) {
                <ng-container *ngTemplateOutlet="menuButton; context: { $implicit: menuItem }"></ng-container>
            }
        </menu>
        <ng-template #panel let-item let-floating="floating">
            @let expanded = isExpanded(item.label);
            @let inRow = !floating && !expanded;
            @let order = panelOrder().indexOf(item.label);
            @let landing = dropSide(item.label);
            @if (expanded && !floating) {
                <div class="row-slot" [style.order]="order" [style.width.px]="panelWidthInPixels(item.label)"></div>
            }
            <aside [attr.data-label]="item.label"
                   [class.base-overlay]="!inRow"
                   [class.in-row]="inRow"
                   [class.pane-frame]="inRow"
                   [class.floating]="floating"
                   [class.without-keyboard]="!floating && focusedLabel() !== item.label"
                   [class.expanded]="expanded"
                   [class.covered]="inRow && coveredByTerminal()"
                   [class.drop-before]="landing === 'before'"
                   [class.drop-after]="landing === 'after'"
                   [style.order]="order"
                   [style.width.px]="expanded ? null : panelWidthInPixels(item.label)"
                   tabindex="-1"
            >
                @if (!expanded) {
                    <div class="resize-handle" (pointerdown)="startResize($event, item.label)"></div>
                }
                <header (mousedown)="startDrag($event, item.label)">
                    <h3>{{ item.label }}</h3>
                    <div class="btn-list">
                        <button class="button icon-button" (click)="togglePin(item.label)"
                                [appTooltip]="isPinned(item.label) ? 'Unpin panel' : 'Pin panel beside the terminals'">
                            <app-icon [name]="isPinned(item.label) ? 'mdiPin': 'mdiPinOff'"></app-icon>
                        </button>
                        <button class="button icon-button" (click)="toggleExpanding(item.label)"
                                [appTooltip]="isExpanding(item.label) ? 'Keep panel at its width' : 'Expand panel over the terminals while it has the keyboard'">
                            <app-icon [name]="isExpanding(item.label) ? 'mdiArrowCollapse' : 'mdiArrowExpand'"></app-icon>
                        </button>
                        <button class="button icon-button" (click)="close(item.label)" appTooltip="Close">
                            <app-icon [name]="'mdiClose'"></app-icon>
                        </button>
                    </div>
                </header>
                <main>
                    @if (item.component) {
                        <ng-container *ngComponentOutlet="item.component"></ng-container>
                    }
                </main>
            </aside>
        </ng-template>
        <ng-template #menuButton let-menuItem>
                <button class="button icon-button" (click)="toggle(menuItem)"
                        [class.floating]="floatingLabel() === menuItem.label"
                        [class.standing]="isPinned(menuItem.label) && isOpen(menuItem.label)"
                        [class.keyboard]="focusedLabel() === menuItem.label"
                        [appTooltip]="isPinned(menuItem.label) ? menuItem.label + ' (pinned)' : menuItem.label"
                        [appTooltipSecondary]="menuItem.actionName | actionkeybinding">
                    <app-icon [name]="menuItem.icon || 'mdiAbTesting'"></app-icon>
                    @if (menuItem.badgeColor) {
                        <span class="badge" [style.background-color]="menuItem.badgeColor"></span>
                    }
                </button>
        </ng-template>`,
  styles: [
    `
        /* The host has no box: the panels and the rail are items of the row
           they share with the terminals (grid-list.component), and the
           floating and the expanded panel are laid out against that row. */
        :host {
            display: contents;
            /* What a pinned panel adds to its width. */
            --panel-padding: 6px;
            /* What hides the terminals under it. */
            --panel-opaque-background: color-mix(in srgb, var(--theme-lighten-color) calc(var(--background-mix-unit) * var(--mix-step-1)), var(--background-color));
            /* The width of the frame a pinned panel has (.pane-frame). */
            --panel-border: 1px;
            /* What a pinned panel keeps free on each side, half the gap between two panes. */
            --panel-gap: calc(var(--pane-gap) / 2);
        }

        h3 {
            font-weight: normal;
            opacity: 0.7;
            padding-left: 0.5rem;
        }

        menu {
            display: flex;
            flex-direction: column;
            flex-shrink: 0;
            gap: 4px;
            margin: 2px 4px 4px 2px;
            padding: 0;
            z-index: 5;
            &.hidden {
                margin: 0;
            }

            /* The floating panel's entry is a filled button: it is open like a
               dialog and its entry closes it. */
            .button.icon-button.floating {
                background-color: var(--panel-opaque-background);
            }

            /* The entry of the panel that has the keyboard is the bright one,
               whichever kind of panel it is. */
            .button.icon-button.keyboard {
                color: var(--foreground-color);
            }

            /* An open pinned panel's entry has a bar on the side where the
               panel stands: it belongs to the layout, and its entry only
               takes the keyboard there. Quiet while the panel just stands
               there, in the highlight colour while it has the keyboard. A
               closed panel's entry is unmarked, pinned or not. */
            .button.icon-button.standing::before {
                content: "";
                position: absolute;
                left: -2px;
                top: 3px;
                bottom: 3px;
                width: 2px;
                border-radius: 2px;
                background: color-mix(in srgb, var(--foreground-color) var(--opacity-subtle), transparent);
                transition: background-color 120ms ease-out;
            }

            .button.icon-button.standing.keyboard::before {
                background: var(--highlight-color);
            }

            @media (prefers-reduced-motion: reduce) {
                .button.icon-button.standing::before {
                    transition: none;
                }
            }

            .button {
                position: relative;
            }

            .menu-spacer {
                flex: 1 1 auto;
            }

            .badge {
                position: absolute;
                bottom: 2px;
                right: 2px;
                width: 8px;
                height: 8px;
                border-radius: 50%;
                /* A ring in the colour the icons lie on sets it off from its icon. */
                border: 1px solid var(--app-background);
            }
        }

        /* What stands in the row with the terminals: a pinned panel, and the
           place an expanded pinned panel keeps while it spans everything, so
           the terminals do not change their width - and are not resized -
           when it expands or goes back to its size.
           When the row is too narrow for the terminals' floor, these get
           narrower, each in proportion to its width, down to the minimum; the
           width they are set to stays. */
        aside.in-row,
        .row-slot {
            /* Shrinks long before the terminals do (grid-list.component). */
            flex: 0 100000 auto;
            /* The minimum - unless the row cannot even hold every panel at
               its minimum: then they share what is there, so nothing is
               pushed out of the window. The terminals have no width then;
               it takes closing a panel to get them back. */
            min-width: min(
                var(--panel-min-width),
                calc((100% - var(--rail-width)) / var(--open-pinned-panels) - 2 * var(--panel-padding) - 2 * var(--panel-border) - 2 * var(--panel-gap))
            );
            padding: var(--panel-padding);
            margin-inline: var(--panel-gap);
        }

        /* The place keeps the room of the panel's frame. */
        .row-slot {
            border: var(--panel-border) solid transparent;
        }

        /* A maximized terminal lies over the pinned panels (pane.component).
           They keep their place, so no terminal under it is resized. */
        aside.covered {
            visibility: hidden;
        }

        /* What a panel shows beside itself: from the window's edge to the panel,
           over the terminals and the panels between. Opaque, like an expanded panel. */
        .beside {
            position: absolute;
            left: var(--pane-edge);
            top: 2px;
            bottom: var(--pane-edge);
            z-index: 4;
            box-sizing: border-box;
            margin-right: var(--pane-gap);
            overflow: hidden;
            outline: none;
            background-color: var(--panel-opaque-background);
        }

        aside {
            /* The offsets of every panel, floating or pinned: the ones the
               terminals' panes keep from the window's edges (grid-list.component). */
            margin-top: 2px;
            margin-bottom: var(--pane-edge);
            position: relative;
            z-index: 2;
            display: flex;
            flex-direction: column;
            max-height: 100%;
            min-width: 0;

            /* Slide in from the right on open. */
            translate: 0 0;
            opacity: 1;
            transition:
                translate 120ms ease-out,
                opacity 120ms ease-out;

            @starting-style {
                translate: 24px 0;
                opacity: 0;
            }

            /* A pinned panel is no overlay but one more pane of the tab: it
               has the frame and the surface the terminals' panes have
               (.pane-frame). That it stays is visible at once. Pinned panels
               stand side by side. Its box is the floating panel's - same
               offsets, border and padding - so pinning does not move its
               content. */

            /* The floating and the expanded panel are laid out against the
               row, beside the rail, over the terminals and the pinned panels. */
            &.floating,
            &.expanded {
                position: absolute;
                /* Beside the rail: a panel is only open while its entry is there. */
                right: var(--rail-width);
                top: 0;
                bottom: 0;
                z-index: 3;
                overflow: hidden;
            }

            /* An expanded panel covers everything - the terminals and the
               other panels - so it is opaque and casts no shadow. */
            &.expanded {
                background-color: var(--panel-opaque-background);
                box-shadow: none;
                left: var(--pane-edge);
            }

            /* Where a dragged panel lands: a line in the middle of the gap.
               Not ::before, which blurs the background image (.pane-frame). */
            &.drop-before::after,
            &.drop-after::after {
                content: "";
                position: absolute;
                top: 0;
                bottom: 0;
                width: 2px;
                border-radius: 2px;
                background: var(--highlight-color);
                z-index: 3;
            }

            &.drop-before::after {
                left: calc(-1 * (var(--panel-gap) + var(--panel-border) + 1px));
            }

            &.drop-after::after {
                right: calc(-1 * (var(--panel-gap) + var(--panel-border) + 1px));
            }

            .resize-handle {
                position: absolute;
                top: 0;
                bottom: 0;
                left: -4px;
                width: 8px;
                cursor: ew-resize;
                z-index: 2;
            }

            header {
                display: flex;
                flex-direction: row;
                gap: 1rem;
                align-items: center;
                position: sticky;
                top: 0;
                z-index: 1;

                h3 {
                    flex: 1 1 auto;
                    min-width: 0;
                }

                .btn-list {
                    display: flex;
                    flex-direction: row;
                    gap: 2px;
                    margin-left: auto;

                    /* The size of the terminal pane's close button
                       (pane-header.component), so the icons match. */
                    .button.icon-button {
                        width: 20px;
                        height: 20px;
                        padding: 2px;
                    }
                }
            }
            
            main {
                padding: 0.5rem;
                flex: 1 1 auto;
                overflow: hidden;
                min-height: 0;
            }

            main > * {
                min-height: 0;
                max-height: 100%;
            }

            main :where(ul) {
                overflow: auto;
                max-height: 100%;
                min-height: 0;
            }
        }
    `,
  ],
})
export class SideMenuComponent implements OnDestroy {
  /** How much wider the panels can get before the terminals reach their floor. */
  readonly roomBesideTerminals = input<() => number>(() => Number.POSITIVE_INFINITY);
  /** A terminal is maximized and takes the pinned panels' place too. */
  readonly coveredByTerminal = input(false);
  protected readonly minimumPanelWidthInPixels = SideMenuService.minimumPanelWidthInPixels;

  readonly railItems = this.menuItemService.railItems;
  readonly visibleItems = computed(() => this.railItems().filter((item) => !item.bottom));
  /** The workbench's own entries, below the features. */
  readonly bottomItems = computed(() => this.railItems().filter((item) => item.bottom));
  readonly floatingLabel = this.menuItemService.floatingLabel;
  readonly focusedLabel = this.menuItemService.focusedLabel;
  readonly openItems = this.menuItemService.openItems;
  /**
   * Where the pinned panels stand, as the CSS order of the row's items: moving
   * a panel's element instead would lose its scroll position and its focus.
   */
  protected readonly panelOrder = this.menuItemService.panelOrder;
  readonly beside = this.menuItemService.beside;
  /** What lies beside a panel is not seen meanwhile: it would cover places to land at. */
  protected readonly draggingPanel = computed(() => this.dragDrop.dragged()?.kind === "panel");
  protected readonly besideRight = signal(0);
  /** The panel that shows something beside itself: the one with the keyboard. */
  private readonly besideLabel = computed(() => (this.beside() ? this.focusedLabel() : undefined));
  /** The pinned panels, each standing in the row with the terminals or keeping its place there. */
  protected readonly openPinnedPanels = computed(() => {
    const floating = this.floatingLabel();
    return this.openItems().filter((item) => item.label !== floating).length;
  });
  /** Flips only when the first panel opens or the last one closes, whatever else changes. */
  private readonly anyPanelOpen = computed(() => this.openItems().length > 0);

  @ViewChild("menuCol", { static: false }) menuColRef?: ElementRef<HTMLElement>;

  private outsideListenersEffect: EffectRef;
  private lastOpenTimestamp = 0;
  private resizeLabel?: string;
  private resizeStartPointerClientX = 0;
  private resizeStartPanelWidthInPixels = 0;
  private resizeRoomInPixels = 0;

  constructor(
    private menuItemService: SideMenuService,
    private host: ElementRef<HTMLElement>,
    private readonly dragDrop: DragDropService,
  ) {
    // While a panel is dragged, the place among the pinned ones follows the
    // pointer. They stand still until the drop, so they are measured once.
    effect((onCleanup) => {
      const dragged = this.dragDrop.dragged();
      if (dragged?.kind !== "panel") return;
      const panels = this.standingPanels();
      const aim = (event: MouseEvent) =>
        this.dragDrop.aim(panelPlace(panels, dragged.label, event.clientX));
      document.addEventListener("mousemove", aim);
      onCleanup(() => document.removeEventListener("mousemove", aim));
    });

    // While a panel is open, the service is told on which panel a pointer
    // press went down or where the keyboard went, or that it was beside them all.
    this.outsideListenersEffect = effect(() => {
      if (this.anyPanelOpen()) {
        this.lastOpenTimestamp = performance.now();
        document.addEventListener("pointerdown", this.onPointerDown, true);
        document.addEventListener("focusin", this.onFocusIn, true);
      } else {
        document.removeEventListener("pointerdown", this.onPointerDown, true);
        document.removeEventListener("focusin", this.onFocusIn, true);
      }
    });

    effect(() => {
      const label = this.focusedLabel();
      if (label === undefined) return;
      queueMicrotask(() => focusPanel(this.panelElement(label)));
    });

    // Where the panel stands follows from the row's width and the open panels.
    afterRenderEffect({
      read: () => {
        const label = this.besideLabel();
        if (label === undefined) return;
        this.openItems();
        this.menuItemService.panelWidths();
        this.panelOrder();
        this.isExpanded(label);
        this.placeBeside(label);
      },
    });
    afterRenderEffect({
      read: (onCleanup) => {
        const label = this.besideLabel();
        if (label === undefined) return;
        const panel = this.panelElement(label);
        const row = panel?.offsetParent;
        if (!panel || !row) return;
        const observer = new ResizeObserver(() => this.placeBeside(label));
        observer.observe(row);
        observer.observe(panel);
        onCleanup(() => observer.disconnect());
      },
    });
  }

  ngOnDestroy() {
    document.removeEventListener("pointerdown", this.onPointerDown, true);
    document.removeEventListener("focusin", this.onFocusIn, true);
    window.removeEventListener("pointermove", this.onWindowPointerMove, true);
    window.removeEventListener("pointerup", this.onWindowPointerUp, true);
    this.outsideListenersEffect.destroy();
  }

  private onPointerDown = (ev: PointerEvent) => {
    // Ignore the very event that triggered open
    if (Math.abs(ev.timeStamp - this.lastOpenTimestamp) < 10) return;

    if (this.belongsToThePanels(ev.target)) return;
    this.menuItemService.pointerDown(this.panelLabelOf(ev.target));
  };

  /**
   * The keyboard can leave a panel without a pointer press: a shortcut gives
   * it to a terminal, Tab takes it to the next panel. The panel that had it
   * must not go on believing it has - its Escape would be taken from the terminal.
   */
  private onFocusIn = (ev: FocusEvent) => {
    if (this.belongsToThePanels(ev.target)) return;
    const label = this.panelLabelOf(ev.target);
    if (label !== this.focusedLabel()) this.menuItemService.keyboardMovedTo(label);
  };

  /** The rail, and the dialogs and context menus a panel opens outside its own DOM. */
  private belongsToThePanels(target: EventTarget | null): boolean {
    if (!(target instanceof Node)) return false;
    if (this.menuColRef?.nativeElement.contains(target)) return true;
    return target instanceof Element && !!target.closest("app-dialog, .menu-overlay-host");
  }

  /** The panel the element lies in or beside, if any. */
  private panelLabelOf(target: EventTarget | null): string | undefined {
    const panel = target instanceof Element ? target.closest<HTMLElement>("[data-label]") : null;
    return panel && this.host.nativeElement.contains(panel) ? panel.dataset["label"] : undefined;
  }

  /** A click on a panel's icon does what its shortcut does. */
  toggle(menuItem: SideMenuItem) {
    this.menuItemService.toggle(menuItem.label);
  }

  isOpen(label: string): boolean {
    return this.menuItemService.isOpen(label);
  }

  isPinned(label: string): boolean {
    return this.menuItemService.isPinned(label);
  }

  isExpanding(label: string): boolean {
    return this.menuItemService.isExpanding(label);
  }

  isExpanded(label: string): boolean {
    return this.menuItemService.isExpanded(label);
  }

  panelWidthInPixels(label: string): number {
    return this.menuItemService.panelWidthInPixels(label);
  }

  close(label: string) {
    this.menuItemService.close(label);
  }

  togglePin(label: string) {
    this.menuItemService.togglePin(label);
  }

  toggleExpanding(label: string) {
    this.menuItemService.toggleExpanding(label);
  }

  /**
   * A press on a pinned panel's header drags it to another place among the
   * pinned ones. The floating and the expanded panel stand in no row.
   */
  startDrag(event: MouseEvent, label: string): void {
    if (event.button !== 0 || this.floatingLabel() === label || this.isExpanded(label)) return;
    if (event.target instanceof Element && event.target.closest("button")) return;
    event.preventDefault();
    // The press itself focuses nothing now; the panel may have lost the focus to the page.
    focusPanel(this.panelElement(label));
    this.dragDrop.start(event, { kind: "panel", label }, () => {});
  }

  /** The side of the panel the dragged one lands on when released now. */
  protected dropSide(label: string): "before" | "after" | undefined {
    const target = this.dragDrop.target();
    return target?.kind === "panel" && target.label === label ? target.side : undefined;
  }

  startResize(pointerEvent: PointerEvent, label: string): void {
    pointerEvent.preventDefault();
    pointerEvent.stopPropagation();
    this.resizeLabel = label;
    this.resizeStartPointerClientX = pointerEvent.clientX;
    // From the width it shows, which is less than the width it is set to while
    // the row is too narrow.
    const panel = (pointerEvent.currentTarget as HTMLElement).parentElement;
    this.resizeStartPanelWidthInPixels = panel
      ? contentWidth(panel)
      : this.panelWidthInPixels(label);
    // The floating panel lies over the terminals and takes no room from them.
    this.resizeRoomInPixels =
      this.floatingLabel() === label ? Number.POSITIVE_INFINITY : this.roomBesideTerminals()();
    window.addEventListener("pointermove", this.onWindowPointerMove, true);
    window.addEventListener("pointerup", this.onWindowPointerUp, true);
  }

  private onWindowPointerMove = (pointerEvent: PointerEvent): void => {
    if (this.resizeLabel === undefined) return;
    const horizontalDeltaInPixels = this.resizeStartPointerClientX - pointerEvent.clientX;
    this.menuItemService.setPanelWidthInPixels(
      this.resizeLabel,
      resizedPanelWidth(
        this.resizeStartPanelWidthInPixels,
        horizontalDeltaInPixels,
        this.resizeRoomInPixels,
      ),
    );
  };

  private onWindowPointerUp = (): void => {
    this.resizeLabel = undefined;
    window.removeEventListener("pointermove", this.onWindowPointerMove, true);
    window.removeEventListener("pointerup", this.onWindowPointerUp, true);
  };

  private placeBeside(label: string): void {
    const panel = this.panelElement(label);
    const row = panel?.offsetParent;
    if (!panel || !row) return;
    this.besideRight.set(
      besideRight(row.clientWidth, { left: panel.offsetLeft, width: panel.offsetWidth }),
    );
  }

  /** The pinned panels in the row, left to right. */
  private standingPanels(): StandingPanel[] {
    return [...this.host.nativeElement.querySelectorAll<HTMLElement>("aside.in-row")]
      .map((panel) => {
        const { left, width } = panel.getBoundingClientRect();
        return { label: panel.dataset["label"] ?? "", left, width };
      })
      .sort((one, other) => one.left - other.left);
  }

  private panelElement(label: string): HTMLElement | undefined {
    return [...this.host.nativeElement.querySelectorAll<HTMLElement>("aside[data-label]")].find(
      (panel) => panel.dataset["label"] === label,
    );
  }
}
