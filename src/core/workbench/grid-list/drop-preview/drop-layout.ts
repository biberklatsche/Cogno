import type { PaneSide } from "@cogno/core/workbench/drag-drop/drop-target";
import type { PaneConfig } from "@cogno/core/workbench/grid-layout";

/** A pane's place in the grid, in pixels from the grid's top left corner. */
export type Box = {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
};

/** The boxes of a grid's panes by terminal, laid out as the grid lays them out: by ratio, `gap` apart. */
export function boxesOf(pane: PaneConfig, box: Box, gap: number): Map<string, Box> {
  const boxes = new Map<string, Box>();
  const lay = (node: PaneConfig, at: Box): void => {
    if (!node.splitDirection || !node.leftChild || !node.rightChild) {
      if (node.terminalId) boxes.set(node.terminalId, at);
      return;
    }
    const ratio = Math.max(0.05, Math.min(0.95, node.ratio ?? 0.5));
    if (node.splitDirection === "vertical") {
      const first = (at.w - gap) * ratio;
      lay(node.leftChild, { ...at, w: first });
      lay(node.rightChild, { ...at, x: at.x + first + gap, w: at.w - gap - first });
    } else {
      const first = (at.h - gap) * ratio;
      lay(node.leftChild, { ...at, h: first });
      lay(node.rightChild, { ...at, y: at.y + first + gap, h: at.h - gap - first });
    }
  };
  lay(pane, box);
  return boxes;
}

/** The leaf of `terminalId` in `pane`. */
export function leafOf(pane: PaneConfig, terminalId: string): PaneConfig | undefined {
  if (pane.terminalId === terminalId) return pane;
  return (
    (pane.leftChild && leafOf(pane.leftChild, terminalId)) ||
    (pane.rightChild && leafOf(pane.rightChild, terminalId)) ||
    undefined
  );
}

/** `pane` without the leaf of `terminalId`: its sibling takes the split's place. */
export function withoutLeaf(pane: PaneConfig, terminalId: string): PaneConfig {
  const { leftChild, rightChild } = pane;
  if (!leftChild || !rightChild) return pane;
  if (leftChild.terminalId === terminalId) return rightChild;
  if (rightChild.terminalId === terminalId) return leftChild;
  return {
    ...pane,
    leftChild: withoutLeaf(leftChild, terminalId),
    rightChild: withoutLeaf(rightChild, terminalId),
  };
}

/** `pane` with the leaf of `terminalId` split on `side`, `added` there - as the grid service splits. */
export function withBeside(
  pane: PaneConfig,
  terminalId: string,
  side: PaneSide,
  added: PaneConfig,
): PaneConfig {
  if (pane.terminalId === terminalId) {
    const first = side === "left" || side === "top";
    return {
      splitDirection: side === "left" || side === "right" ? "vertical" : "horizontal",
      ratio: 0.5,
      leftChild: first ? added : pane,
      rightChild: first ? pane : added,
    };
  }
  if (!pane.leftChild || !pane.rightChild) return pane;
  return {
    ...pane,
    leftChild: withBeside(pane.leftChild, terminalId, side, added),
    rightChild: withBeside(pane.rightChild, terminalId, side, added),
  };
}

/** `pane` with the terminals `a` and `b` in each other's place. */
export function withSwapped(pane: PaneConfig, a: string, b: string): PaneConfig {
  if (!pane.leftChild || !pane.rightChild) {
    if (pane.terminalId === a) return { ...pane, terminalId: b };
    if (pane.terminalId === b) return { ...pane, terminalId: a };
    return pane;
  }
  return {
    ...pane,
    leftChild: withSwapped(pane.leftChild, a, b),
    rightChild: withSwapped(pane.rightChild, a, b),
  };
}

/** A box of no width or height on `side` of `box`: where a pane that comes in grows from. */
export function edgeOf(box: Box, side: PaneSide | "swap"): Box {
  switch (side) {
    case "left":
      return { ...box, w: 0 };
    case "right":
      return { ...box, x: box.x + box.w, w: 0 };
    case "top":
      return { ...box, h: 0 };
    case "bottom":
      return { ...box, y: box.y + box.h, h: 0 };
    default:
      return box;
  }
}

/**
 * The grid `shown` after `incoming` - a dragged pane's leaf or a dragged tab's
 * grid - is dropped on `target`: swapped, or split beside the target, out of
 * its old place when it was in `shown` already.
 */
export function afterDrop(
  shown: PaneConfig,
  incoming: PaneConfig,
  target: { readonly terminalId: string; readonly side: PaneSide | "swap" },
): PaneConfig {
  const moved = incoming.terminalId;
  if (target.side === "swap") return moved ? withSwapped(shown, moved, target.terminalId) : shown;
  const rest = moved && leafOf(shown, moved) ? withoutLeaf(shown, moved) : shown;
  return withBeside(rest, target.terminalId, target.side, incoming);
}
