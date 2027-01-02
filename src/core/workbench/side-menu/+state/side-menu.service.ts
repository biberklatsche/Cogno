import { computed, Injectable, Signal, signal, Type, WritableSignal } from "@angular/core";
import { ActionName } from "@cogno/core/workbench/bus/action.models";
import { AppBus } from "@cogno/core/workbench/bus/app-bus";
import { KeybindService } from "@cogno/core/workbench/keybindings/keybind.service";
import { Icon } from "@cogno/shared/ui";

export type SideMenuItem = {
  /** What the panel is known by: everything kept about it goes by this. */
  id: string;
  /** What the panel is called: its heading and its tooltip. Only ever shown. */
  label: string;
  icon: Icon;
  order?: number;
  actionName: ActionName;
  separator?: boolean;
  // Optional component to render in the side "aside" area when this item is active
  component: Type<unknown> | null;
  // Optional badge color indicator
  badgeColor?: string;
  /** Shown below the feature entries, apart from them: the workbench's own panels. */
  bottom?: boolean;
  /** The panel's width before the user resized it; the common default otherwise. */
  defaultPanelWidthInPixels?: number;
};

/**
 * The side panels: pinned ones stand beside the terminals, side by side in the
 * rail's order or the one the user dragged them into, until each is closed
 * with X; one floating panel at a time lies over the terminals and the pinned
 * ones, and another floating one replaces it.
 * A pinned panel is like one more pane: Escape and a press elsewhere only take
 * the keyboard from it. The floating one is like a dialog: they close it.
 * A panel set to expand spans everything while it has the keyboard and stands
 * at its size otherwise, so the terminal is never hidden while it has the
 * keyboard and only one panel is expanded at a time. A pinned one is back
 * among the panes then and no longer set to expand, so a press on it later
 * leaves it at its size; a floating one opens expanded again. Pin, width and a
 * floating panel's expanding belong to the panel and outlive its being open and
 * its menu item. At most one panel has the keyboard, and every panel loses it
 * the same way, whoever it belongs to.
 */
@Injectable({ providedIn: "root" })
export class SideMenuService {
  private static readonly defaultPanelWidthInPixels = 360;
  static readonly minimumPanelWidthInPixels = 280;
  private static readonly dismissKeyListenerId = "side-menu.dismiss";

  private readonly _menuItems: WritableSignal<SideMenuItem[]> = signal<SideMenuItem[]>([]);
  /** The pinned panels that are open. */
  private readonly _openPinnedIds = signal<ReadonlySet<string>>(new Set());
  /** Pinned panels of the last run whose menu item is not there yet; they open when it comes. */
  private readonly _idsToReopen = signal<ReadonlySet<string>>(new Set());
  private readonly _floatingId = signal<string | undefined>(undefined);
  private readonly _focusedId = signal<string | undefined>(undefined);
  /** Each panel's own width, by id; a panel without one has the default. */
  private readonly _panelWidths = signal<ReadonlyMap<string, number>>(new Map());
  private readonly _pinnedIds = signal<ReadonlySet<string>>(new Set());
  /** Expanding panels: set to span the whole area, the terminals and the other panels, while they have the keyboard. */
  private readonly _expandingIds = signal<ReadonlySet<string>>(new Set());
  /** What the panel with the keyboard shows beside itself until it loses it (`showBeside`). */
  private readonly _beside = signal<Type<unknown> | undefined>(undefined);

  /** The order the user dragged the panels into; empty until one was dragged. */
  private readonly _draggedOrder = signal<ReadonlyArray<string>>([]);

  readonly focusedId: Signal<string | undefined> = this._focusedId.asReadonly();
  readonly beside: Signal<Type<unknown> | undefined> = this._beside.asReadonly();
  readonly panelWidths: Signal<ReadonlyMap<string, number>> = this._panelWidths.asReadonly();
  readonly pinnedIds: Signal<ReadonlySet<string>> = this._pinnedIds.asReadonly();
  readonly expandingIds: Signal<ReadonlySet<string>> = this._expandingIds.asReadonly();
  readonly draggedOrder: Signal<ReadonlyArray<string>> = this._draggedOrder.asReadonly();
  /**
   * A pinned panel has the keyboard. It is one of the panes then, and the
   * terminals show that they do not have it, as they do among themselves.
   */
  readonly keyboardInPinnedPanel: Signal<boolean> = computed(() => {
    const focused = this._focusedId();
    return focused !== undefined && focused !== this._floatingId();
  });
  /** A pinned panel stands beside the terminals. */
  readonly hasOpenPinnedPanel: Signal<boolean> = computed(() => this._openPinnedIds().size > 0);
  /**
   * The panels to bring back after a restart: the open pinned ones, and those
   * of the last run still waiting for their menu item. A floating panel is a
   * quick look and is not brought back.
   */
  readonly idsToBringBack: Signal<ReadonlySet<string>> = computed(
    () => new Set([...this._openPinnedIds(), ...this._idsToReopen()]),
  );

  /** The rail's entries in the rail's order: the features, then the workbench's own. */
  readonly railItems: Signal<ReadonlyArray<SideMenuItem>> = computed(() => {
    const items = this._menuItems();
    return [
      ...byOrder(items.filter((item) => !item.bottom)),
      ...byOrder(items.filter((item) => item.bottom)),
    ];
  });

  /**
   * Every open panel in the rail's order; `panelOrder` says where the pinned
   * ones stand. The floating one is among them and laid out apart, so pinning
   * or unpinning an open panel changes its place and look and nothing else.
   */
  readonly openItems: Signal<ReadonlyArray<SideMenuItem>> = computed(() => {
    const pinned = this._openPinnedIds();
    const floating = this._floatingId();
    return this.railItems().filter((item) => pinned.has(item.id) || item.id === floating);
  });

  /**
   * All panels in the order the pinned ones stand in: as the user dragged them,
   * those that came later - a feature switched on - after them in the rail's order.
   */
  readonly panelOrder: Signal<ReadonlyArray<string>> = computed(() => [
    ...new Set([...this._draggedOrder(), ...this.railItems().map((item) => item.id)]),
  ]);

  readonly floatingId: Signal<string | undefined> = this._floatingId.asReadonly();

  /** How many are showing a terminal for the panel that has the keyboard; see `keepKeyboardInPanel`. */
  private keyboardKeepers = 0;

  constructor(
    private readonly bus: AppBus,
    private readonly keybinds: KeybindService,
  ) {}

  /**
   * A panel shows a terminal and goes on working with it - the git panel going
   * to a worktree. Until the returned function is called, a terminal that is
   * shown leaves the keyboard with the panel that has it, so an expanded panel
   * does not collapse.
   */
  keepKeyboardInPanel(): () => void {
    this.keyboardKeepers++;
    return () => {
      this.keyboardKeepers--;
    };
  }

  /** A terminal about to take the keyboard leaves it with the panel that has it. */
  keepsKeyboardInPanel(): boolean {
    return this.keyboardKeepers > 0 && this._focusedId() !== undefined;
  }

  addMenuItem(item: SideMenuItem): void {
    this._menuItems.update((s) => {
      const index = s.findIndex((s) => s.id === item.id);
      if (index > -1) {
        s[index] = { ...s[index], ...item };
        return [...s];
      }
      return [...s, item];
    });
    this.reopenIfDue(item.id);
  }

  resolveComponent(id: string, component: Type<unknown>): void {
    this._menuItems.update((items) =>
      items.map((item) => (item.id === id ? { ...item, component } : item)),
    );
  }

  removeMenuItem(id: string) {
    this._menuItems.update((s) => {
      const index = s.findIndex((s) => s.id === id);
      if (index === -1) {
        return s;
      }
      s.splice(index, 1);
      return [...s];
    });
  }

  isOpen(id: string): boolean {
    return this._openPinnedIds().has(id) || this._floatingId() === id;
  }

  isPinned(id: string): boolean {
    return this._pinnedIds().has(id);
  }

  /** Set to expand while it has the keyboard; whether it is expanded right now is `isExpanded`. */
  isExpanding(id: string): boolean {
    return this._expandingIds().has(id);
  }

  isExpanded(id: string): boolean {
    return this.isExpanding(id) && this._focusedId() === id;
  }

  /**
   * The panel shows a component beside itself, over the terminals, or nothing
   * any more. Like an expanded panel it covers them only while the panel has
   * the keyboard, which the panel takes for that.
   */
  showBeside(id: string, component: Type<unknown> | null): void {
    if (component === null) {
      if (this._focusedId() === id) this._beside.set(undefined);
      return;
    }
    if (!this.isOpen(id)) return;
    this.focus(id);
    this._beside.set(component);
  }

  panelWidthInPixels(id: string): number {
    return (
      this._panelWidths().get(id) ??
      this._menuItems().find((item) => item.id === id)?.defaultPanelWidthInPixels ??
      SideMenuService.defaultPanelWidthInPixels
    );
  }

  /**
   * Opens a panel: a pinned one beside the others, a floating one in place of
   * the floating one. `focusView` is false only when panels come back on their
   * own (`reopen`): they show but leave the keyboard to the terminal.
   */
  open(id: string, focusView = true): void {
    if (!this._menuItems().some((item) => item.id === id)) return;

    if (!this.isOpen(id)) {
      if (this.isPinned(id)) {
        this._openPinnedIds.update((ids) => withId(ids, id));
      } else {
        this.float(id);
      }
      this.bus.publish({ type: "SideMenuViewOpened", payload: { id } });
    }

    if (focusView) this.focus(id);
  }

  /**
   * A panel's shortcut and its icon in the rail: opens the panel and takes the
   * keyboard to it - which shows it, should another panel lie over it. On the
   * panel that has the keyboard it is done with the panel as Escape is: the
   * floating one closes, a pinned one stays and the terminal gets the
   * keyboard back. Only its X closes a pinned panel.
   */
  toggle(id: string): void {
    if (this._focusedId() === id) this.dismiss(id);
    else this.open(id);
  }

  /** Closes the panel, pinned or not, as its X does. */
  close(id: string): void {
    if (!this.isOpen(id)) return;
    this.hide(id);
    if (this._focusedId() === undefined) this.bus.publish({ type: "FocusActiveTerminal" });
  }

  /**
   * Done with the panel for now (Escape, a click elsewhere): a floating one
   * closes, a pinned one stays and gives the keyboard back to the terminal.
   */
  dismiss(id: string): void {
    if (this._floatingId() === id) {
      this.close(id);
      return;
    }
    if (this._focusedId() !== id) return;
    this.blur();
    this.bus.publish({ type: "FocusActiveTerminal" });
  }

  /**
   * A pointer went down on the panel `id`, or beside every panel when there
   * is none. The panel takes the keyboard; beside every panel, the floating
   * one and the one with the keyboard are dismissed.
   */
  pointerDown(id: string | undefined): void {
    if (id !== undefined) {
      this.focus(id);
      return;
    }
    const floating = this._floatingId();
    if (floating !== undefined) this.dismiss(floating);
    const focused = this._focusedId();
    if (focused !== undefined) this.dismiss(focused);
  }

  /**
   * The keyboard went somewhere by itself: into the panel `id`, by Tab, or
   * out of every panel when there is none - a terminal took it. Nothing is
   * dismissed for that; the panel only stops having the keyboard.
   */
  keyboardMovedTo(id: string | undefined): void {
    if (id !== undefined) this.focus(id);
    else this.blur();
  }

  /** Gives the keyboard to an open panel. */
  private focus(id: string): void {
    if (this._focusedId() === id) return;
    this.blur();
    this.uncover(id);
    this._focusedId.set(id);
    // Before the panel hears of its focus: a panel that binds Escape itself
    // there lies on top of this and decides when to dismiss.
    this.keybinds.registerListener(SideMenuService.dismissKeyListenerId, ["Escape"], () =>
      this.dismiss(id),
    );
    this.bus.publish({ type: "SideMenuViewFocused", payload: { id } });
  }

  private blur(): void {
    const id = this._focusedId();
    if (id === undefined) return;
    this._focusedId.set(undefined);
    if (this.isPinned(id)) {
      this._expandingIds.update((ids) => withoutId(ids, id));
    }
    this._beside.set(undefined);
    this.keybinds.unregisterListener(SideMenuService.dismissKeyListenerId);
    this.bus.publish({ type: "SideMenuViewBlurred", payload: { id } });
  }

  /**
   * An open panel changes sides and stays open: pinned it joins the others,
   * unpinned it becomes the floating one and replaces the panel floating so far.
   */
  togglePin(id: string): void {
    const pinned = !this.isPinned(id);
    this._pinnedIds.update((ids) => (pinned ? withId(ids, id) : withoutId(ids, id)));
    if (!this.isOpen(id)) return;

    if (pinned) {
      this.moveToPinned(id);
      return;
    }
    this._openPinnedIds.update((ids) => withoutId(ids, id));
    this.float(id);
  }

  /** Puts a panel directly before or after another one. */
  placePanel(id: string, beside: string, side: "before" | "after"): void {
    const order = this.panelOrder().filter((each) => each !== id);
    const index = order.indexOf(beside);
    if (index === -1) return;
    order.splice(side === "before" ? index : index + 1, 0, id);
    this._draggedOrder.set(order);
  }

  /** The order of the last run. */
  restoreOrder(ids: ReadonlyArray<string>): void {
    this._draggedOrder.set(ids);
  }

  /** Makes the panel an expanding one, expanded while it has the keyboard, or takes that back. */
  toggleExpanding(id: string): void {
    const expanding = this.isExpanding(id);
    this._expandingIds.update((ids) => (expanding ? withoutId(ids, id) : withId(ids, id)));
  }

  /**
   * The expanding panels of the last run, added to those set since the start.
   * Not the pinned ones (`restorePinnedIds` comes first): they return
   * without the keyboard, which ends their expanding.
   */
  restoreExpandingIds(ids: ReadonlyArray<string>): void {
    const floating = ids.filter((id) => !this.isPinned(id));
    this._expandingIds.update((expanding) => new Set([...expanding, ...floating]));
  }

  /**
   * The pins of the last run, added to those set since the start. A panel
   * opened floating before they arrived goes where it is pinned, so where a
   * panel lies always follows its pin.
   */
  restorePinnedIds(ids: ReadonlyArray<string>): void {
    this._pinnedIds.update((pinned) => new Set([...pinned, ...ids]));
    const floating = this._floatingId();
    if (floating !== undefined && this.isPinned(floating)) this.moveToPinned(floating);
  }

  /**
   * Brings the pinned panels of the last run back, beside the terminals, which
   * keep the keyboard. A panel whose menu item is not there yet - its feature
   * is still starting - comes back as soon as it is.
   */
  reopen(ids: ReadonlyArray<string>): void {
    this._idsToReopen.set(new Set(ids));
    for (const id of ids) this.reopenIfDue(id);
  }

  updateBadgeColor(id: string, color?: string) {
    this._menuItems.update((s) => s.map((i) => (i.id === id ? { ...i, badgeColor: color } : i)));
  }

  setPanelWidthInPixels(id: string, panelWidthInPixels: number): void {
    const width = this.clampPanelWidthInPixels(panelWidthInPixels);
    this._panelWidths.update((widths) =>
      widths.get(id) === width ? widths : new Map(widths).set(id, width),
    );
  }

  setPanelWidths(widths: ReadonlyMap<string, number>): void {
    this._panelWidths.set(
      new Map([...widths].map(([id, width]) => [id, this.clampPanelWidthInPixels(width)])),
    );
  }

  private reopenIfDue(id: string): void {
    if (!this._idsToReopen().has(id)) return;
    if (!this._menuItems().some((item) => item.id === id)) return;
    this._idsToReopen.update((ids) => withoutId(ids, id));
    if (this.isPinned(id)) this.open(id, false);
  }

  /**
   * Closes the floating panel for another panel. The panel with the keyboard
   * is there to be seen, and the floating one lies over the pinned ones; and
   * only one panel floats.
   */
  private uncover(id: string): void {
    const floating = this._floatingId();
    if (floating !== undefined && floating !== id) this.hide(floating);
  }

  /** The floating panel takes its place among the pinned ones and stays open. */
  private moveToPinned(id: string): void {
    this._floatingId.set(undefined);
    this._openPinnedIds.update((ids) => withId(ids, id));
  }

  /** Makes the panel the floating one, in place of the one floating so far. */
  private float(id: string): void {
    this.uncover(id);
    this._floatingId.set(id);
  }

  /** Takes an open panel away, its keyboard focus first. */
  private hide(id: string): void {
    if (this._focusedId() === id) this.blur();
    if (this._floatingId() === id) this._floatingId.set(undefined);
    this._openPinnedIds.update((ids) => withoutId(ids, id));
    this.bus.publish({ type: "SideMenuViewClosed", payload: { id } });
  }

  private clampPanelWidthInPixels(panelWidthInPixels: number): number {
    return Math.max(SideMenuService.minimumPanelWidthInPixels, Math.round(panelWidthInPixels));
  }
}

function withId(ids: ReadonlySet<string>, id: string): ReadonlySet<string> {
  return ids.has(id) ? ids : new Set(ids).add(id);
}

function withoutId(ids: ReadonlySet<string>, id: string): ReadonlySet<string> {
  if (!ids.has(id)) return ids;
  const next = new Set(ids);
  next.delete(id);
  return next;
}

function byOrder(items: SideMenuItem[]): SideMenuItem[] {
  return items.sort((left, right) => (left.order ?? 0) - (right.order ?? 0));
}
