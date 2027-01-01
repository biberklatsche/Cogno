import { CommonModule } from "@angular/common";
import {
  AnimationCallbackEvent,
  afterNextRender,
  Component,
  computed,
  ElementRef,
  effect,
  Injector,
  OnDestroy,
  Signal,
  signal,
  TemplateRef,
  ViewChild,
} from "@angular/core";
import { toSignal } from "@angular/core/rxjs-interop";
import { ActionKeybindingPipe } from "@cogno/core/infrastructure/keybindings/pipe/action-keybinding.pipe";
import { AppMenuButtonComponent } from "@cogno/core/workbench/app-menu/app-menu-button.component";
import { BusyIndicatorComponent } from "@cogno/core/workbench/busy-indicator/busy-indicator.component";
import { BusyIndicatorService } from "@cogno/core/workbench/busy-indicator/busy-indicator.service";
import { ColorSelectComponent } from "@cogno/core/workbench/color/color-select.component";
import { DragDropService } from "@cogno/core/workbench/drag-drop/drag-drop.service";
import { DropTarget, TabBarItem, TabBarPlace } from "@cogno/core/workbench/drag-drop/drop-target";
import { StackId, TabId } from "@cogno/core/workbench/grid-layout";
import { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import {
  MachineNames,
  MachinesOfShells,
  ShownElsewhere,
} from "@cogno/core/workbench/hosts/machine-names.service";
import { IdCreator } from "@cogno/core/workbench/id-creator";
import {
  flatTabs,
  isStack,
  Tab,
  TabList,
  TabStack,
} from "@cogno/core/workbench/tab-list/+model/tab";
import {
  PlacementSide,
  TabListService,
} from "@cogno/core/workbench/tab-list/+state/tab-list.service";
import { ColorName } from "@cogno/shared/support";
import {
  ContextMenuItem,
  ContextMenuOverlayService,
  IconComponent,
  MachineBadgeComponent,
  MachineBadgeKind,
  StartEllipsisDirective,
  TooltipDirective,
} from "@cogno/shared/ui";
import { combineLatest, map, Observable } from "rxjs";
import { drawnPlaces, findShown, LiftedTab, layoutPlaceOf, slideFrom } from "./tab-slide";

/** The share of a slot's width on each side that reorders; the middle stacks. */
const REORDER_EDGE_SHARE = 0.25;

/** How long a dragged pane rests on a tab before the tab is shown. */
export const SHOW_TAB_DELAY_MS = 1200;

@Component({
  selector: "app-tab-list",
  standalone: true,
  imports: [
    CommonModule,
    IconComponent,
    AppMenuButtonComponent,
    TooltipDirective,
    ActionKeybindingPipe,
    StartEllipsisDirective,
    BusyIndicatorComponent,
    ColorSelectComponent,
    MachineBadgeComponent,
  ],
  templateUrl: "./tab-list.component.html",
  styleUrl: "./tab-list.component.scss",
})
export class TabListComponent implements OnDestroy {
  /** Slightly above the 100ms slide-out animation in tab-list.component.scss. */
  private static readonly tabLeaveAnimationFallbackMs = 150;

  private readonly animationCountCache = new Map<string, Observable<number>>();
  private readonly stackBusyCache = new Map<string, Observable<TabId | undefined>>();
  private readonly machinesCache = new Map<TabId, Observable<MachinesOfShells>>();
  private readonly directoryCache = new Map<TabId, Observable<string | undefined>>();
  private readonly shownElsewhereCache = new Map<TabId, Observable<ShownElsewhere | undefined>>();

  readonly slots: Signal<TabList>;
  readonly showRename: Signal<TabId | StackId | undefined>;
  /** The slot or member being dragged, since the press turned into a drag. */
  readonly dragged: Signal<{ id: TabId | StackId; isStack: boolean } | undefined>;
  /** The tab or stack whose middle the pointer is over: a dragged tab joins it, a dragged pane goes into it. */
  readonly stackTarget: Signal<TabId | StackId | undefined>;
  /** What the new tab of a dragged pane is called, shown in its gap. */
  readonly gapTitle: Signal<string>;
  /** The slot or member a dragged pane rests on, until its tab is shown. */
  readonly resting: Signal<TabId | StackId | undefined>;
  /** The fill under a resting tab takes as long as the wait, so it is full when the tab is shown. */
  readonly showTabDelay = `${SHOW_TAB_DELAY_MS}ms`;
  readonly isStack = isStack;

  /** Shows the tab a dragged pane rests on, once it rested long enough. */
  private showTabTimer: ReturnType<typeof setTimeout> | undefined;
  /** The last placement asked of the service in this drag; the same one is not asked again. */
  private lastPlacement: string | undefined;
  /** Each target's box, read once per drag and placement: a layout flush per pointer move is too dear. */
  private readonly targetRectangles = new Map<string, { left: number; width: number }>();
  /** The dragged tab or stack, riding along with the pointer over the bar. */
  private lifted: LiftedTab | undefined;
  @ViewChild("renameInput") inputRef!: ElementRef<HTMLInputElement>;
  @ViewChild("colorPickerItem") colorPickerItemTpl!: TemplateRef<{ $implicit: ContextMenuItem }>;

  /** The tab or stack whose context menu is open; the colour picker in it works on this one. */
  private readonly contextMenuTarget = signal<
    { kind: "tab"; id: TabId } | { kind: "stack"; id: StackId } | undefined
  >(undefined);
  readonly contextMenuSelectedColor: Signal<ColorName | undefined>;

  constructor(
    private tabListService: TabListService,
    private menu: ContextMenuOverlayService,
    private readonly dragDrop: DragDropService,
    readonly busyIndicatorService: BusyIndicatorService,
    private readonly machineNames: MachineNames,
    private readonly gridList: GridListService,
    private readonly host: ElementRef<HTMLElement>,
    private readonly injector: Injector,
  ) {
    // Listened to only while a pane is dragged: a listener of the template
    // would run change detection on every move over the bar.
    effect((onCleanup) => {
      if (this.dragDrop.dragged()?.kind !== "pane") return;
      const element = host.nativeElement;
      const over = (event: MouseEvent) => this.dragOverStrip(event);
      element.addEventListener("mousemove", over);
      onCleanup(() => element.removeEventListener("mousemove", over));
    });
    this.slots = toSignal(this.tabListService.slots$, { initialValue: [] });
    this.dragged = computed(() => {
      const dragged = this.dragDrop.dragged();
      if (dragged?.kind === "tab") return { id: dragged.tabId, isStack: false };
      if (dragged?.kind === "stack") return { id: dragged.stackId, isStack: true };
      return undefined;
    });
    this.stackTarget = computed(() => {
      const target = this.dragDrop.target();
      return target?.kind === "slot" ? target.id : undefined;
    });

    this.gapTitle = computed(() => {
      const dragged = this.dragDrop.dragged();
      return dragged?.kind === "pane" ? dragged.title : "";
    });
    const restsOn = computed(() => this.draggedRestsOn());
    this.resting = computed(() => (restsOn() ? this.stackTarget() : undefined));

    // What rests on a tab shows that tab, so it can be dropped into its grid.
    effect(() => {
      clearTimeout(this.showTabTimer);
      const tabId = restsOn();
      if (!tabId) return;
      this.showTabTimer = setTimeout(() => this.tabListService.selectTab(tabId), SHOW_TAB_DELAY_MS);
    });
    this.showRename = this.tabListService.showRename$;
    this.contextMenuSelectedColor = computed(() => {
      const target = this.contextMenuTarget();
      if (!target) return undefined;
      return target.kind === "tab"
        ? flatTabs(this.slots()).find((tab) => tab.id === target.id)?.color
        : this.slots().find((slot) => slot.id === target.id && isStack(slot))?.color;
    });

    effect(() => {
      const slots = this.slots();
      const currentKeys = new Set<string>([
        ...flatTabs(slots).map((tab) => tab.id),
        ...slots.filter(isStack).map((stack) => this.stackAnimationKey(stack)),
      ]);
      for (const cache of [
        this.animationCountCache,
        this.machinesCache,
        this.directoryCache,
        this.shownElsewhereCache,
        this.stackBusyCache,
      ]) {
        for (const key of cache.keys()) {
          if (!currentKeys.has(key)) cache.delete(key);
        }
      }
    });

    // Focus the rename input when it appears
    effect(() => {
      const show = this.showRename();
      if (show) {
        // Wait for the view to render the input before focusing
        queueMicrotask(() => {
          try {
            const el = this.inputRef?.nativeElement;
            if (el) {
              el.focus();
              el.select();
            }
          } catch {
            // ignore if element is not yet available
          }
        });
      }
    });
  }

  ngOnDestroy(): void {
    clearTimeout(this.showTabTimer);
    this.dragDrop.end();
  }

  /**
   * The tab a dragged pane or tab is over the middle of, unless that tab is
   * shown already. A stack goes into no grid, so it rests nowhere.
   */
  private draggedRestsOn(): TabId | undefined {
    const target = this.dragDrop.target();
    const kind = this.dragDrop.dragged()?.kind;
    if ((kind !== "pane" && kind !== "tab") || target?.kind !== "slot") return undefined;
    const tabId = this.tabListService.currentTabOfSlot(target.id);
    const tab = flatTabs(this.slots()).find((each) => each.id === tabId);
    return tab && !tab.isActive ? tab.id : undefined;
  }

  closeTab(tabId: TabId): void {
    this.tabListService.removeTab(tabId);
  }

  toggleStack(event: MouseEvent, stackId: StackId): void {
    event.stopPropagation();
    this.tabListService.toggleStack(stackId);
  }

  colorVariable(color: ColorName | undefined): string | undefined {
    return color ? `var(--color-${color})` : undefined;
  }

  containsActiveTab(stack: TabStack): boolean {
    return stack.tabs.some((tab) => tab.isActive);
  }

  /**
   * Runs the leave animation with a guaranteed completion. The class-based
   * `[animate.leave]` waits for `animationend`, which never fires when the
   * tab strip is not being painted (minimized window, background workspace) —
   * the removed tab would then stay in the DOM forever as an inert ghost.
   */
  animateTabLeave(event: AnimationCallbackEvent): void {
    this.animateLeave(event, "animate-tab-leave");
  }

  /** The gap of a dragged pane closes as it opened, the tabs sliding back. */
  animateGapLeave(event: AnimationCallbackEvent): void {
    this.animateLeave(event, "closing");
  }

  private animateLeave(event: AnimationCallbackEvent, className: string): void {
    const element = event.target as HTMLElement;
    element.classList.add(className);
    let completed = false;
    const complete = (): void => {
      if (completed) return;
      completed = true;
      event.animationComplete();
    };
    element.addEventListener("animationend", complete, { once: true });
    setTimeout(complete, TabListComponent.tabLeaveAnimationFallbackMs);
  }

  getTabAnimationCount$(tabId: TabId): Observable<number> {
    return cached(this.animationCountCache, tabId, () =>
      this.busyIndicatorService
        .forTab$(tabId)
        .pipe(map((regs) => new Set(regs.map((r) => r.terminalId)).size)),
    );
  }

  /** The other machines of the tab's shells, those that are there and those that are missing. */
  getTabMachines$(tabId: TabId): Observable<MachinesOfShells> {
    return cached(this.machinesCache, tabId, () => this.machineNames.forTab$(tabId));
  }

  /** The tab's shells another Cogno shows right now; undefined while all are shown here. */
  getTabShownElsewhere$(tabId: TabId): Observable<ShownElsewhere | undefined> {
    return cached(this.shownElsewhereCache, tabId, () =>
      this.machineNames.shownElsewhereForTab$(tabId),
    );
  }

  /** The badges of a tab: the machines its shells run on, those that are missing, those that show them. */
  badgesOf(
    machines: MachinesOfShells | null | undefined,
    shown: ShownElsewhere | null | undefined,
  ): { kind: MachineBadgeKind; name: string }[] {
    const badges: { kind: MachineBadgeKind; name: string }[] = [];
    if (machines?.running) badges.push({ kind: "runs", name: machines.running });
    if (machines?.missing) badges.push({ kind: "missing", name: machines.missing });
    // A machine that shows a shell may have no name.
    if (shown) badges.push({ kind: "shows", name: shown.by });
    return badges;
  }

  /** Where the pane is that the tab is called after. */
  getTabDirectory$(tabId: TabId): Observable<string | undefined> {
    return cached(this.directoryCache, tabId, () => this.gridList.directoryOfTab$(tabId));
  }

  /**
   * The tab's directory - its title until that is known -, why a machine of it is
   * missing, and where its shells are shown when not all here.
   */
  tooltipOf(
    tab: Tab,
    directory: string | null | undefined,
    shown: ShownElsewhere | null | undefined,
    whyMissing?: string,
  ): string {
    const where = shown?.by ? `on ${shown.by}` : "in another Cogno";
    const shownThere = shown && `${shown.all ? "shown" : "partly shown"} ${where}`;
    return [directory || this.displayTitle(tab), whyMissing, shownThere]
      .filter(Boolean)
      .join(" - ");
  }

  /**
   * The member whose animation the head plays, undefined while none is busy:
   * the current one while it is busy, else the first busy one - so a busy
   * member shows on the collapsed head even when another one is in front.
   */
  getStackBusyTab$(stack: TabStack): Observable<TabId | undefined> {
    const key = this.stackAnimationKey(stack);
    let obs = this.stackBusyCache.get(key);
    if (!obs) {
      obs = combineLatest(stack.tabs.map((tab) => this.getTabAnimationCount$(tab.id))).pipe(
        map((counts) => {
          const busyTabIds = stack.tabs.filter((_tab, index) => counts[index] > 0);
          const shown = busyTabIds.find((tab) => tab.id === stack.currentTabId) ?? busyTabIds[0];
          return shown?.id;
        }),
      );
      this.stackBusyCache.set(key, obs);
    }
    return obs;
  }

  addTab() {
    this.tabListService.addTab({
      id: IdCreator.newTabId(),
      systemTitle: "Shell",
      activeShellType: "unknown",
      isActive: true,
    });
  }

  /**
   * A press on a tab, a stack head or a segment. Released in place it is a
   * click: a tab is selected, a stack head brings its current member to the
   * front. Moved past the threshold it drags the slot or member; see
   * `dragOver` for what happens on the way.
   */
  startSlotDrag(event: MouseEvent, id: TabId | StackId, kind: "tab" | "stack"): void {
    if (event.button !== 0 || this.showRename() === id) return;
    if (this.isInsideNonDraggableTabControl(event.target)) return;
    // Keep terminal focus while pressing and dragging a tab.
    event.preventDefault();
    this.forgetPlacement();
    this.tabListService.focusActiveTerminal();
    const dragged = kind === "stack" ? { kind, stackId: id } : { kind, tabId: id };
    this.lifted = this.liftable(id, kind, event.clientX);
    this.dragDrop.start(
      event,
      dragged,
      (wasDragged) => {
        if (!wasDragged) {
          if (kind === "stack") this.tabListService.selectStack(id);
          else this.tabListService.selectTab(id);
        }
        this.tabListService.focusActiveTerminal();
      },
      this.lifted,
    );
  }

  /** The pressed tab or stack, to ride along with the pointer once it is dragged. */
  private liftable(id: TabId | StackId, kind: "tab" | "stack", pressClientX: number) {
    const bar = this.bar();
    const selector =
      kind === "stack" ? `.stack[data-stack-id="${id}"]` : `.tab[data-tab-id="${id}"]`;
    const pressed = bar && findShown(bar, selector);
    return bar && pressed ? new LiftedTab(bar, selector, pressed, pressClientX) : undefined;
  }

  /**
   * The pointer moves over `target` while dragging. The outer quarters of a
   * slot reorder right away, as the strip always did; the middle marks the
   * slot as the stack to join on release. A segment takes the dragged tab in
   * before or after it. A dragged stack only reorders. A dragged pane does not
   * move the slots: it opens a gap over the outer quarters and goes into the
   * tab over the middle.
   */
  dragOver(event: MouseEvent, target: TabBarItem): void {
    if (event.buttons === 0) return;
    if (this.dragDrop.dragged()?.kind === "pane") {
      this.paneOver(event, target);
      return;
    }
    const dragged = this.dragged();
    if (!dragged) return;
    if (dragged.id === target.id) {
      this.dragDrop.aim(undefined);
      return;
    }
    const share = this.shareOf(event, target);
    if (target.kind === "segment") {
      this.dragDrop.aim(undefined);
      if (dragged.isStack) return;
      this.place(target, share < 0.5 ? "before" : "after", () =>
        this.tabListService.placeTabInStack(
          dragged.id,
          target.stackId,
          target.id,
          share < 0.5 ? "before" : "after",
        ),
      );
      return;
    }
    if (dragged.isStack) {
      const side = share < 0.5 ? "before" : "after";
      this.place(target, side, () => this.tabListService.placeSlot(dragged.id, target.id, side));
      return;
    }
    if (share < REORDER_EDGE_SHARE) {
      this.dragDrop.aim(undefined);
      this.place(target, "before", () =>
        this.tabListService.placeSlot(dragged.id, target.id, "before"),
      );
    } else if (share > 1 - REORDER_EDGE_SHARE) {
      this.dragDrop.aim(undefined);
      this.place(target, "after", () =>
        this.tabListService.placeSlot(dragged.id, target.id, "after"),
      );
    } else {
      // A member over the middle of its own stack's head has nothing to join.
      const ownStack = this.tabListService.stackOfTab(dragged.id);
      this.dragDrop.aim(ownStack?.id === target.id ? undefined : { kind: "slot", id: target.id });
    }
  }

  /**
   * A dragged pane over a slot or member: a gap at its edges, into it over its
   * middle. The head of an expanded stack has a gap only before it; after it
   * come its members.
   */
  private paneOver(event: MouseEvent, target: TabBarItem): void {
    const share = this.shareOf(event, target);
    const expandedHead = this.slots().some(
      (slot) => slot.id === target.id && isStack(slot) && slot.isExpanded,
    );
    let aimed: DropTarget = { kind: "slot", id: target.id };
    if (share < REORDER_EDGE_SHARE) aimed = this.gapAt(target, "before");
    else if (share > 1 - REORDER_EDGE_SHARE && !expandedHead) aimed = this.gapAt(target, "after");
    // A gap moves the slots: their boxes are read anew.
    if (this.dragDrop.aim(aimed)) this.targetRectangles.clear();
  }

  /**
   * The gap on `side` of a slot or member, named by what follows it, so the
   * place between two tabs is one gap from either side; after a stack's last
   * member and after the last slot it is named by what comes before.
   */
  private gapAt(target: TabBarItem, side: "before" | "after"): DropTarget {
    if (side === "before") return { kind: "gap", place: { ...target, side } };
    if (target.kind === "slot") {
      const slots = this.slots();
      const next = slots[slots.findIndex((slot) => slot.id === target.id) + 1];
      return next
        ? { kind: "gap", place: { kind: "slot", id: next.id, side: "before" } }
        : { kind: "gap" };
    }
    const stack = this.slots().find((slot) => slot.id === target.stackId);
    const members = stack && isStack(stack) ? stack.tabs : [];
    const next = members[members.findIndex((tab) => tab.id === target.id) + 1];
    return {
      kind: "gap",
      place: next ? { ...target, id: next.id, side: "before" } : { ...target, side: "after" },
    };
  }

  /** A dragged pane over the bar but over no tab: a new tab at the end. */
  dragOverStrip(event: MouseEvent): void {
    if (event.buttons === 0 || this.dragDrop.dragged()?.kind !== "pane") return;
    // Over a tab its own handler decides; over the open gap it stays open.
    if (event.target instanceof Element && event.target.closest(".tab, .gap")) return;
    this.dragDrop.aim({ kind: "gap" });
  }

  /** How far along `target` the pointer is, from 0 at its left edge to 1 at its right. */
  private shareOf(event: MouseEvent, target: TabBarItem): number {
    const rectangle = this.rectangleOf(target, event.currentTarget as HTMLElement);
    return rectangle.width > 0 ? (event.clientX - rectangle.left) / rectangle.width : 0.5;
  }

  /**
   * The gap a dragged pane opened in the bar (`"bar"`) or in a stack, as a
   * list of none or one, keyed by its place so a gap that moves closes and
   * opens anew. `order` puts it between the items, which have the odd orders
   * (the template); a stack's head comes first.
   */
  gapsIn(container: "bar" | StackId): { key: string; order: number }[] {
    const target = this.dragDrop.target();
    const place = target?.kind === "gap" ? this.gapPlace(target.place) : undefined;
    return place?.container === container ? [{ key: place.key, order: place.order }] : [];
  }

  /** Where the gap at `gap` stands; none given, at the end of the bar. */
  private gapPlace(gap: TabBarPlace | undefined): {
    container: "bar" | StackId;
    key: string;
    order: number;
  } {
    const slots = this.slots();
    if (!gap) return { container: "bar", key: "end", order: slots.length * 2 };
    if (gap.kind === "slot") {
      const index = slots.findIndex((slot) => slot.id === gap.id);
      return { container: "bar", key: gap.id, order: index * 2 };
    }
    const index = flatTabs(slots.filter((slot) => slot.id === gap.stackId)).findIndex(
      (tab) => tab.id === gap.id,
    );
    const order = index * 2 + (gap.side === "before" ? 1 : 3);
    return { container: gap.stackId, key: `${gap.id}:${gap.side}`, order };
  }

  /** A new drag asks anew and reads the boxes anew. */
  private forgetPlacement(): void {
    this.lastPlacement = undefined;
    this.targetRectangles.clear();
  }

  /**
   * Asks the service once per crossing: pointer moves within the same zone are
   * skipped. A placement moves the slots, so the boxes are read anew after it;
   * the slots slide from where they were to their new places.
   */
  private place(target: TabBarItem, side: PlacementSide, ask: () => void): void {
    const placement = `${target.kind}:${target.id}:${side}`;
    if (this.lastPlacement === placement) return;
    this.lastPlacement = placement;
    this.targetRectangles.clear();
    const bar = this.bar();
    if (!bar) {
      ask();
      return;
    }
    const before = drawnPlaces(bar);
    ask();
    afterNextRender(
      () => {
        slideFrom(before, bar);
        this.lifted?.relayout();
      },
      { injector: this.injector },
    );
  }

  /** Read where it stands, not where it is drawn: slots slide while the pointer moves. */
  private rectangleOf(target: TabBarItem, element: HTMLElement): { left: number; width: number } {
    const key = `${target.kind}:${target.id}`;
    let rectangle = this.targetRectangles.get(key);
    if (!rectangle) {
      const bar = this.bar();
      rectangle = bar ? layoutPlaceOf(element, bar) : element.getBoundingClientRect();
      this.targetRectangles.set(key, rectangle);
    }
    return rectangle;
  }

  private bar(): HTMLElement | undefined {
    return this.host.nativeElement.querySelector<HTMLElement>("nav.tab-list") ?? undefined;
  }

  /**
   * The pointer left a slot or member; the bar's own handler takes over
   * between them. Onto the gap a dragged pane opened, the gap stays; a gap
   * that is closing is no target any more, the slot is left.
   */
  clearStackTarget(event: MouseEvent): void {
    const onto = event.relatedTarget;
    if (onto instanceof Element && onto.closest(".gap:not(.closing)")) return;
    this.dragDrop.aim(undefined);
  }

  /** The pointer left the bar: what it aimed at in the bar is aimed at no more. */
  leaveBar(): void {
    const kind = this.dragDrop.target()?.kind;
    if (kind === "slot" || kind === "gap") this.dragDrop.aim(undefined);
  }

  closeTabMiddle(event: MouseEvent, tabId: TabId) {
    if (event.button === 1) {
      this.closeTab(tabId);
    }
  }

  buildContextMenu(event: MouseEvent, tabId: TabId) {
    event.preventDefault();
    event.stopPropagation();
    this.contextMenuTarget.set({ kind: "tab", id: tabId });
    const items: ContextMenuItem[] = this.tabListService.buildContextMenu(tabId);
    this.menu.openAtElement(event.currentTarget as HTMLElement, {
      items,
      customItemTemplate: this.colorPickerItemTpl,
    });
  }

  buildStackContextMenu(event: MouseEvent, stackId: StackId) {
    event.preventDefault();
    event.stopPropagation();
    this.contextMenuTarget.set({ kind: "stack", id: stackId });
    const items: ContextMenuItem[] = this.tabListService.buildStackContextMenu(stackId);
    this.menu.openAtElement(event.currentTarget as HTMLElement, {
      items,
      customItemTemplate: this.colorPickerItemTpl,
    });
  }

  onTabColorPick(color: ColorName | undefined) {
    const target = this.contextMenuTarget();
    if (!target) return;
    if (target.kind === "tab") this.tabListService.setColor(target.id, color);
    else this.tabListService.setStackColor(target.id, color);
  }

  closeRename() {
    this.tabListService.closeRename();
  }

  commitRename(value: string) {
    this.tabListService.commitRename(value);
  }

  displayTitle(tab: Tab): string {
    return tab.userTitle ?? tab.systemTitle;
  }

  getTabShortcutActionName(index: number): string {
    return `select_tab_${index + 1}`;
  }

  private stackAnimationKey(stack: TabStack): string {
    return `${stack.id}:${stack.currentTabId}:${stack.tabs.map((tab) => tab.id).join(",")}`;
  }

  private isInsideNonDraggableTabControl(eventTarget: EventTarget | null): boolean {
    if (!(eventTarget instanceof HTMLElement)) return false;
    return !!eventTarget.closest(".close, .inline-input, .stack-chevron");
  }
}

/** The stream kept for `key`, made the first time it is asked for: the template asks on every check. */
function cached<K, T>(
  cache: Map<K, Observable<T>>,
  key: K,
  make: () => Observable<T>,
): Observable<T> {
  let stream = cache.get(key);
  if (!stream) {
    stream = make();
    cache.set(key, stream);
  }
  return stream;
}
