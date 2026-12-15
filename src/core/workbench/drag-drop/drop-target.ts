import type { StackId, TabId } from "@cogno/core/workbench/grid-layout";
import type { TerminalId } from "@cogno/shared/domain";

/**
 * What is being dragged: a pane or a pinned side panel by its header, a tab or
 * a stack by its slot.
 */
export type Dragged =
  | { readonly kind: "pane"; readonly terminalId: TerminalId; readonly title: string }
  | { readonly kind: "tab"; readonly tabId: TabId }
  | { readonly kind: "stack"; readonly stackId: StackId }
  | { readonly kind: "panel"; readonly label: string };

/** The edge of a pane a dropped pane is split onto. */
export type PaneSide = "left" | "right" | "top" | "bottom";

/** The split a drop on `side` makes: its direction, and whether what comes in is its first part. */
export function splitOn(side: PaneSide): {
  splitDirection: "vertical" | "horizontal";
  first: boolean;
} {
  return {
    splitDirection: side === "left" || side === "right" ? "vertical" : "horizontal",
    first: side === "left" || side === "top",
  };
}

/** What the pointer is over in the tab bar: a slot, or a member of an expanded stack. */
export type TabBarItem =
  | { readonly kind: "slot"; readonly id: TabId | StackId }
  | { readonly kind: "segment"; readonly id: TabId; readonly stackId: StackId };

/** A place in the tab bar: before or after a slot or a member of an expanded stack. */
export type TabBarPlace = TabBarItem & { readonly side: "before" | "after" };

/**
 * Where the dragged thing lands when released now.
 * - `pane`: next to that pane, on `side`; `swap` trades places with it.
 * - `slot`: the middle of a tab or a stack in the bar - a dragged tab joins it
 *   as a stack, a dragged pane goes into its grid.
 * - `gap`: a new tab at that place in the bar; none given, at the end.
 * - `panel`: directly before or after that side panel.
 */
export type DropTarget =
  | PaneDropTarget
  | { readonly kind: "slot"; readonly id: TabId | StackId }
  | { readonly kind: "gap"; readonly place?: TabBarPlace }
  | PanelDropTarget;

/** A pane under the pointer: split on one of its edges, or swapped with. */
export type PaneDropTarget = {
  readonly kind: "pane";
  readonly terminalId: TerminalId;
  readonly side: PaneSide | "swap";
};

/** A place among the pinned side panels: before or after one of them. */
export type PanelDropTarget = {
  readonly kind: "panel";
  readonly label: string;
  readonly side: "before" | "after";
};

/** The share of a pane's size, from its middle, that swaps instead of splitting. */
const SWAP_SHARE = 0.5;

/**
 * The zone of a pane the pointer is in: the middle swaps (when `canSwap`),
 * the rest splits on the nearest edge.
 */
export function paneZone(
  rectangle: Pick<DOMRect, "left" | "top" | "width" | "height">,
  clientX: number,
  clientY: number,
  canSwap: boolean,
): PaneSide | "swap" {
  const x = rectangle.width > 0 ? (clientX - rectangle.left) / rectangle.width : 0.5;
  const y = rectangle.height > 0 ? (clientY - rectangle.top) / rectangle.height : 0.5;
  const margin = (1 - SWAP_SHARE) / 2;
  if (canSwap && x > margin && x < 1 - margin && y > margin && y < 1 - margin) return "swap";
  const toSide = Math.min(x, 1 - x);
  const toTopOrBottom = Math.min(y, 1 - y);
  if (toSide <= toTopOrBottom) return x < 0.5 ? "left" : "right";
  return y < 0.5 ? "top" : "bottom";
}

/**
 * Whether `dragged` may land on the pane of `terminalId`, and whether it may
 * swap there: a pane lands on any other pane and swaps within its own grid; a
 * tab lands on the panes of another tab. A stack and a side panel land on no pane.
 */
export function paneLanding(
  dragged: Dragged,
  terminalId: TerminalId,
  tabOf: (terminalId: TerminalId) => TabId | undefined,
): { canSwap: boolean } | undefined {
  if (dragged.kind === "stack" || dragged.kind === "panel") return undefined;
  if (dragged.kind === "tab") {
    return dragged.tabId === tabOf(terminalId) ? undefined : { canSwap: false };
  }
  if (dragged.terminalId === terminalId) return undefined;
  return { canSwap: tabOf(dragged.terminalId) === tabOf(terminalId) };
}

export function sameDropTarget(a: DropTarget | undefined, b: DropTarget | undefined): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}
