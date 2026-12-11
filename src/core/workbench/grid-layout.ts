type TabIdentifierContract = string;
type StackIdentifierContract = string;
export type WorkspaceIdentifierContract = string;

type SplitDirection = "horizontal" | "vertical";

/** A split's ratio as the grid lays it out: neither side below a twentieth. */
export function clampSplitRatio(ratio: number): number {
  return Math.max(0.05, Math.min(0.95, ratio));
}

export interface PersistedPaneConfigurationContract {
  splitDirection?: SplitDirection;
  ratio?: number;
  leftChild?: PersistedPaneConfigurationContract;
  rightChild?: PersistedPaneConfigurationContract;
  shellName?: string;
  workingDir?: string;
  title?: string;
  terminalId?: string;
  host?: string;
}

export interface PersistedTabConfigurationContract {
  readonly tabId: TabIdentifierContract;
  readonly isActive?: boolean;
  readonly color?: string;
  readonly systemTitle?: string;
  readonly userTitle?: string;
  /** The stack this tab is a member of; members of one stack are stored next to each other. */
  readonly stackId?: StackIdentifierContract;
}

export interface PersistedTabStackConfigurationContract {
  readonly stackId: StackIdentifierContract;
  readonly name?: string;
  readonly color?: string;
  /** The member the collapsed stack stands for. */
  readonly currentTabId?: TabIdentifierContract;
  /** Shown with its members, or as its head alone. */
  readonly isExpanded?: boolean;
}

export interface PersistedGridConfigurationContract {
  readonly tabId: TabIdentifierContract;
  readonly pane: PersistedPaneConfigurationContract;
}

export type TerminalConfig = PersistedPaneConfigurationContract;
export type TabId = TabIdentifierContract;
export type StackId = StackIdentifierContract;
export type WorkspaceId = WorkspaceIdentifierContract;
export type TabConfig = PersistedTabConfigurationContract;
export type TabStackConfig = PersistedTabStackConfigurationContract;
export type GridConfig = PersistedGridConfigurationContract;
export type PaneConfig = PersistedPaneConfigurationContract;

/** A tab's panes, left to right and top to bottom: the leaves of its splits. */
export function paneLeavesOf(pane: PaneConfig): PaneConfig[] {
  if (pane.splitDirection) {
    return [pane.leftChild, pane.rightChild].flatMap((child) => (child ? paneLeavesOf(child) : []));
  }
  return [pane];
}

/** The shells of a tab's panes, as far as they name one. */
export function terminalIdsOf(pane: PaneConfig): string[] {
  return paneLeavesOf(pane).flatMap((leaf) => (leaf.terminalId ? [leaf.terminalId] : []));
}

/**
 * A pane leaf that does not show the shell it was saved with: it starts a new
 * one on this machine, under `terminalId` or one made up when it opens. What
 * a pane of another machine said about it - the machine, its directory there -
 * means nothing for that shell.
 */
export function asNewLocalPane(leaf: PaneConfig, terminalId?: string): PaneConfig {
  const { terminalId: _savedTerminalId, host, workingDir, ...rest } = leaf;
  return {
    ...rest,
    ...(terminalId === undefined ? {} : { terminalId }),
    ...(host === undefined && workingDir !== undefined ? { workingDir } : {}),
  };
}
