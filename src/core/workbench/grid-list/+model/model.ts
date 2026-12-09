import { TabId } from "@cogno/core/workbench/grid-layout";
import { BinaryTree } from "@cogno/core/workbench/grid-list/binary-tree";
import { TerminalId } from "@cogno/shared/domain";

export type GridList = Record<TabId, Grid>;

export interface Grid {
  tabId: TabId;
  tree: BinaryTree<Pane>;
}

export type Pane = {
  splitDirection?: SplitDirection;
  ratio?: number;
  shellName?: string;
  workingDir?: string;
  title?: string;
  terminalId?: TerminalId;
  /**
   * The machine from `remote.hosts` the pane's shell runs on; left out for
   * this one. Such a pane shows a shell that runs there: it starts none.
   */
  host?: string;
  isFocused?: boolean;
};

export type SplitDirection = "horizontal" | "vertical";

/** A split a pane lies behind. */
export type PaneSplit = {
  readonly direction: SplitDirection;
  /** The share of the first half. */
  readonly ratio: number;
  /** Whether the pane lies in the second half. */
  readonly second: boolean;
};
