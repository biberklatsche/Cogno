export type TerminalSearchTerminalIdContract = string;

export interface TerminalSearchLineMatchContract {
  readonly startIndex: number;
  readonly endIndex: number;
}

export interface TerminalSearchLineResultContract {
  readonly lineNumber: number;
  readonly lineText: string;
  readonly matches: ReadonlyArray<TerminalSearchLineMatchContract>;
}

export interface TerminalSearchResultContract {
  readonly terminalId: TerminalSearchTerminalIdContract;
  readonly query: string;
  readonly caseSensitive: boolean;
  readonly regularExpression: boolean;
  readonly beginBufferLine?: number;
  readonly endBufferLine?: number;
  /** All matches in what was searched, also those in lines that are not listed. */
  readonly matchCount: number;
  /** Whether older matching lines exist beyond the listed ones. */
  readonly hasMore: boolean;
  /** The matching lines, the newest first. A line that wraps is one line. */
  readonly lines: ReadonlyArray<TerminalSearchLineResultContract>;
}

/** The configured colours of a match, as hex digits without `#`. */
export interface TerminalSearchMatchColorsContract {
  readonly background?: string;
  readonly border?: string;
}

export interface TerminalSearchColorConfigContract {
  readonly match?: TerminalSearchMatchColorsContract;
  readonly activeMatch?: TerminalSearchMatchColorsContract;
}

export interface TerminalSearchPanelRequestContract {
  readonly terminalId?: TerminalSearchTerminalIdContract;
  readonly beginBufferLine?: number;
  readonly endBufferLine?: number;
}

export interface TerminalSearchRequestContract {
  readonly terminalId?: TerminalSearchTerminalIdContract;
  readonly query: string;
  readonly caseSensitive: boolean;
  readonly regularExpression: boolean;
  readonly beginBufferLine?: number;
  readonly endBufferLine?: number;
  /** How many matching lines to list, counted from the newest. */
  readonly resultLineLimit?: number;
}

/** Marks one match of the current search as the active one. */
export interface TerminalSearchRevealRequestContract {
  readonly terminalId: TerminalSearchTerminalIdContract;
  readonly lineNumber: number;
  readonly matchStartIndex: number;
  /** Whether the terminal scrolls to the match when it is not visible. */
  readonly scroll: boolean;
}
