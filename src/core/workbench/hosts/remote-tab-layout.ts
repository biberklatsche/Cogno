import { PaneConfig } from "@cogno/core/workbench/grid-layout";
import { SessionPlacementContract } from "@cogno/platform";

/** A shell of a tab on another machine, and where in that tab it lies. */
export type PlacedShell = {
  readonly terminalId: string;
  readonly splits: SessionPlacementContract["splits"];
};

/** No half of a split gets smaller than this. */
const LEAST_SHARE = 0.05;

/**
 * The panes of a tab of `host` with these shells, split as they are there.
 * What the other machine says is no more than a wish: shares are kept within
 * bounds, every shell gets one pane, and shells whose splits do not fit
 * together stand side by side. `shells` is never empty.
 */
export function panesOf(host: string, shells: readonly PlacedShell[]): PaneConfig {
  const [first, ...others] = shells;
  if (others.length === 0) return { terminalId: first.terminalId, host };
  const depth = commonDepth(shells);
  const split = first.splits[depth];
  const halves = [false, true].map((second) =>
    shells.filter(({ splits }) => splits[depth]?.second === second),
  );
  const fits =
    halves[0].length + halves[1].length === shells.length &&
    shells.every(({ splits }) => splits[depth]?.direction === split?.direction);
  if (!split || !fits || split.direction === "unknown") return sideBySide(host, shells);
  const beyond = (half: readonly PlacedShell[]) =>
    half.map((shell) => ({ ...shell, splits: shell.splits.slice(depth + 1) }));
  return {
    splitDirection: split.direction,
    ratio: shareOf(split.ratio),
    leftChild: panesOf(host, beyond(halves[0])),
    rightChild: panesOf(host, beyond(halves[1])),
  };
}

/** How many splits all shells lie in the same half of: the rest of the tab is not shown. */
function commonDepth(shells: readonly PlacedShell[]): number {
  const [first, ...others] = shells;
  const apart = first.splits.findIndex((split, depth) =>
    others.some(({ splits }) => splits[depth]?.second !== split.second),
  );
  return apart < 0 ? first.splits.length : apart;
}

function sideBySide(host: string, shells: readonly PlacedShell[]): PaneConfig {
  const [first, ...others] = shells;
  const leaf: PaneConfig = { terminalId: first.terminalId, host };
  if (others.length === 0) return leaf;
  return {
    splitDirection: "vertical",
    ratio: 1 / shells.length,
    leftChild: leaf,
    rightChild: sideBySide(host, others),
  };
}

function shareOf(ratio: unknown): number {
  if (typeof ratio !== "number" || !Number.isFinite(ratio)) return 0.5;
  return Math.max(LEAST_SHARE, Math.min(1 - LEAST_SHARE, ratio));
}
