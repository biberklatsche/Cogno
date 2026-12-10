/** How long a tab takes to slide to its new place while a tab is dragged. */
export const TAB_SLIDE_MS = 80;

/** The tabs and stacks of the bar, and the members inside an expanded stack. */
const ITEMS = ".stack, .tab";

let reducedMotionQuery: MediaQueryList | undefined;

function prefersReducedMotion(): boolean {
  reducedMotionQuery ??= window.matchMedia("(prefers-reduced-motion: reduce)");
  return reducedMotionQuery.matches;
}

/** How far `element` is drawn off its place, by a slide or by following the pointer. */
function shiftOf(element: Element): number {
  const transform = getComputedStyle(element).transform;
  const matrix = /^matrix\(([^)]*)\)$/.exec(transform);
  return matrix ? Number(matrix[1].split(",")[4]) || 0 : 0;
}

/** The stack a member lies in; the stack itself and a slot of its own lie in none. */
function stackAround(element: Element): Element | undefined {
  return element.parentElement?.closest(".stack") ?? undefined;
}

/**
 * Where `element` stands in the layout, not where it is drawn: a sliding or
 * lifted tab, and a member of a sliding stack, are drawn off their place.
 */
export function layoutRectangleOf(element: Element): DOMRect {
  const drawn = element.getBoundingClientRect();
  const stack = stackAround(element);
  const shift = shiftOf(element) + (stack ? shiftOf(stack) : 0);
  return new DOMRect(drawn.left - shift, drawn.top, drawn.width, drawn.height);
}

/** Where each item of `bar` is drawn now; read before the order changes. */
export function drawnPlaces(bar: Element): Map<Element, number> {
  const places = new Map<Element, number>();
  for (const item of bar.querySelectorAll(ITEMS)) {
    places.set(item, item.getBoundingClientRect().left);
  }
  return places;
}

/**
 * After the order changed: every item drawn somewhere else than its new place
 * slides there from where it was drawn. A member slides only by what its stack
 * does not. The lifted item follows the pointer and slides not.
 */
export function slideFrom(before: Map<Element, number>, bar: Element): void {
  if (prefersReducedMotion()) return;
  const offsets = new Map<Element, number>();
  for (const item of bar.querySelectorAll(ITEMS)) {
    const was = before.get(item);
    if (was !== undefined) offsets.set(item, was - layoutRectangleOf(item).left);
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
  for (const running of item.getAnimations()) {
    if (running.id === "tab-slide") running.cancel();
  }
  const animation = item.animate(
    [{ transform: `translateX(${offset}px)` }, { transform: "translateX(0)" }],
    { duration: TAB_SLIDE_MS, easing: "ease-out" },
  );
  animation.id = "tab-slide";
}

/**
 * A dragged tab or stack over the bar rides along with the pointer, kept to
 * the row of tabs, while the others make room. Off the bar it slides back to
 * its place and the drag preview takes over.
 */
export class LiftedTab {
  private element: HTMLElement | undefined;
  /** Where the pointer holds the item, from its left edge; kept when the item moves into or out of a stack. */
  private grip: number | undefined;
  private lastClientX = 0;
  /** The item's place and the row's ends, read once per order: a pointer move only draws. */
  private measured: { place: DOMRect; row: { left: number; right: number } } | undefined;

  constructor(
    private readonly bar: HTMLElement,
    private readonly selector: string,
    private readonly pressClientX: number,
    private readonly showPreview: (shown: boolean) => void,
  ) {}

  move(clientX: number, clientY: number): void {
    this.lastClientX = clientX;
    const bar = this.bar.getBoundingClientRect();
    const overBar = clientY >= bar.top && clientY <= bar.bottom;
    this.showPreview(!overBar);
    if (overBar) this.follow();
    else this.settle();
  }

  /** The order changed: the item stands somewhere else now, under the same pointer. */
  relayout(): void {
    this.measured = undefined;
    if (this.element) this.follow();
  }

  /** Slides the item back onto its place. */
  settle(): void {
    const element = this.element;
    this.element = undefined;
    this.measured = undefined;
    if (!element) return;
    const shift = shiftOf(element);
    element.style.transform = "";
    element.classList.remove("is-lifted");
    if (shift && element.isConnected) slide(element, shift);
  }

  private follow(): void {
    const element = this.bar.querySelector<HTMLElement>(this.selector) ?? undefined;
    if (element !== this.element) this.settle();
    if (!element) return;
    this.element = element;
    this.measured ??= { place: layoutRectangleOf(element), row: this.rowOfTabs() };
    const { place, row } = this.measured;
    this.grip ??= this.pressClientX - place.left;
    const left = Math.min(
      Math.max(this.lastClientX - this.grip, row.left),
      row.right - place.width,
    );
    element.classList.add("is-lifted");
    element.style.transform = `translateX(${left - place.left}px)`;
  }

  /** From the left edge of the first tab to the right edge of the last. */
  private rowOfTabs(): { left: number; right: number } {
    let left = Infinity;
    let right = -Infinity;
    for (const item of this.bar.querySelectorAll(":scope > .stack, :scope > .tab")) {
      const place = layoutRectangleOf(item);
      left = Math.min(left, place.left);
      right = Math.max(right, place.right);
    }
    return { left, right };
  }
}
