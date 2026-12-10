import { DragFollower } from "@cogno/core/workbench/drag-drop/pointer-drag";

/** How long a tab takes to slide to its new place while a tab is dragged. */
export const TAB_SLIDE_MS = 80;

/** The tabs and stacks of the bar, and the members inside an expanded stack. */
const ITEMS = ".stack, .tab";

/** A tab on its way out (`animateTabLeave`): it still stands in the bar while it fades. */
const LEAVING = "animate-tab-leave";

/** The slide each item plays now; a new one replaces it. */
const slides = new WeakMap<Element, Animation>();

type Place = { left: number; width: number };
type RowOfTabs = { left: number; right: number };

/** The stack a member lies in; the stack itself and a slot of its own lie in none. */
function stackAround(element: Element): Element | undefined {
  return element.parentElement?.closest(".stack") ?? undefined;
}

/**
 * Where `element` stands in the layout of `bar`, in window coordinates, not
 * where it is drawn: offsets leave out the transforms of sliding and lifted
 * items. The bar is the offset parent of its slots, a stack that of its members.
 */
export function layoutPlaceOf(element: HTMLElement, bar: HTMLElement): Place {
  let left = 0;
  for (let node: HTMLElement | null = element; node && node !== bar; ) {
    left += node.offsetLeft;
    node = node.offsetParent as HTMLElement | null;
  }
  const origin = bar.getBoundingClientRect().left + bar.clientLeft - bar.scrollLeft;
  return { left: origin + left, width: element.offsetWidth };
}

/** The item `selector` names in `bar`, leaving out one that fades out. */
export function findShown(bar: HTMLElement, selector: string): HTMLElement | undefined {
  return bar.querySelector<HTMLElement>(`${selector}:not(.${LEAVING})`) ?? undefined;
}

/** Where each item of `bar` is drawn now; read before the order changes. */
export function drawnPlaces(bar: HTMLElement): Map<HTMLElement, number> {
  const places = new Map<HTMLElement, number>();
  for (const item of bar.querySelectorAll<HTMLElement>(ITEMS)) {
    places.set(item, item.getBoundingClientRect().left);
  }
  return places;
}

/**
 * After the order changed: every item drawn somewhere else than its new place
 * slides there from where it was drawn. A member slides only by what its stack
 * does not. The lifted item follows the pointer and slides not.
 */
export function slideFrom(before: Map<HTMLElement, number>, bar: HTMLElement): void {
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const offsets = new Map<Element, number>();
  for (const item of bar.querySelectorAll<HTMLElement>(ITEMS)) {
    const was = before.get(item);
    if (was !== undefined) offsets.set(item, was - layoutPlaceOf(item, bar).left);
  }
  for (const [item, offset] of offsets) {
    const stack = stackAround(item);
    const own = offset - (stack ? (offsets.get(stack) ?? 0) : 0);
    if (item.classList.contains("is-lifted") || Math.abs(own) < 0.5) continue;
    slide(item, own);
  }
}

/** Plays `item` from `offset` pixels off its place back onto it. */
function slide(item: Element, offset: number): void {
  slides.get(item)?.cancel();
  slides.set(
    item,
    item.animate([{ transform: `translateX(${offset}px)` }, { transform: "translateX(0)" }], {
      duration: TAB_SLIDE_MS,
      easing: "ease-out",
    }),
  );
}

/**
 * A dragged tab or stack over the bar rides along with the pointer, kept to
 * the row of tabs, while the others make room. Off the bar it slides back to
 * its place and the drag preview takes over.
 */
export class LiftedTab implements DragFollower {
  private element: HTMLElement | undefined;
  /** How far it is drawn off its place. */
  private shift = 0;
  private lastClientX = 0;
  /** The item's place and the row's ends, read once per order: a pointer move only draws. */
  private measured: { place: Place; row: RowOfTabs } | undefined;
  /** Where the pointer holds the item, from its left edge; kept when it moves into or out of a stack. */
  private readonly grip: number;
  /** The bar's top and bottom: the bar does not move while a tab is dragged. */
  private readonly top: number;
  private readonly bottom: number;

  constructor(
    private readonly bar: HTMLElement,
    private readonly selector: string,
    pressed: HTMLElement,
    pressClientX: number,
  ) {
    this.grip = pressClientX - layoutPlaceOf(pressed, bar).left;
    const { top, bottom } = bar.getBoundingClientRect();
    this.top = top;
    this.bottom = bottom;
  }

  /** True while the item shows itself over the bar; off the bar, or not found, the preview shows. */
  follow(event: MouseEvent): boolean {
    this.lastClientX = event.clientX;
    const overBar = event.clientY >= this.top && event.clientY <= this.bottom;
    if (overBar) this.ride();
    else this.settle();
    return overBar && this.element !== undefined;
  }

  /** The order changed: the item stands somewhere else now, under the same pointer. */
  relayout(): void {
    this.measured = undefined;
    if (this.element) this.ride();
  }

  /** Slides the item back onto its place. */
  settle(): void {
    const element = this.element;
    this.element = undefined;
    this.measured = undefined;
    if (!element) return;
    element.style.transform = "";
    element.classList.remove("is-lifted");
    if (this.shift && element.isConnected) slide(element, this.shift);
    this.shift = 0;
  }

  private ride(): void {
    let element = this.element;
    // A member that leaves its stack, or joins one, is drawn anew; the old one fades out.
    if (!element?.isConnected || element.classList.contains(LEAVING)) {
      this.settle();
      element = findShown(this.bar, this.selector);
      if (!element) return;
      this.element = element;
      element.classList.add("is-lifted");
    }
    this.measured ??= { place: layoutPlaceOf(element, this.bar), row: this.rowOfTabs() };
    const { place, row } = this.measured;
    const left = Math.min(
      Math.max(this.lastClientX - this.grip, row.left),
      row.right - place.width,
    );
    this.shift = left - place.left;
    // A slide still running would hold it where it slides to.
    slides.get(element)?.cancel();
    element.style.transform = `translateX(${this.shift}px)`;
  }

  /** From the left edge of the first tab to the right edge of the last. */
  private rowOfTabs(): RowOfTabs {
    let left = Infinity;
    let right = -Infinity;
    for (const item of this.bar.querySelectorAll<HTMLElement>(":scope > .stack, :scope > .tab")) {
      const place = layoutPlaceOf(item, this.bar);
      left = Math.min(left, place.left);
      right = Math.max(right, place.left + place.width);
    }
    return { left, right };
  }
}
