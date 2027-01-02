import {
  TerminalSearchLineMatchContract,
  TerminalSearchLineResultContract,
  TerminalSearchResultContract,
  TerminalSearchTerminalIdContract,
} from "@cogno/shared/domain";

/** How many matching lines the panel lists at first, and how many "Load more" adds. */
export const RESULT_PAGE_LINE_LIMIT = 200;

export interface TerminalSearchState {
  readonly query: string;
  /** The matching lines, the newest first. */
  readonly results: ReadonlyArray<TerminalSearchLineResultContract>;
  /** All matches in the terminal, also those of lines that are not listed. */
  readonly matchCount: number;
  readonly caseSensitive: boolean;
  readonly regularExpression: boolean;
  readonly activeTerminalId?: TerminalSearchTerminalIdContract;
  readonly beginBufferLine?: number;
  readonly endBufferLine?: number;
  readonly hasMoreResults: boolean;
  readonly resultLineLimit: number;
}

export const initialTerminalSearchState: TerminalSearchState = {
  query: "",
  results: [],
  matchCount: 0,
  caseSensitive: false,
  regularExpression: false,
  hasMoreResults: false,
  resultLineLimit: RESULT_PAGE_LINE_LIMIT,
};

/** One match as the panel steps through them. */
export interface SearchMatch {
  readonly id: string;
  readonly lineNumber: number;
  readonly matchStartIndex: number;
}

/** The id a result line is tracked by. */
export function createSearchResultId(searchLine: TerminalSearchLineResultContract): string {
  return `${searchLine.lineNumber}:${searchLine.lineText}`;
}

/** The id a match is selected by. It holds as long as its line reads the same. */
export function createSearchMatchId(
  searchLine: TerminalSearchLineResultContract,
  match: TerminalSearchLineMatchContract,
): string {
  return `${match.startIndex}:${createSearchResultId(searchLine)}`;
}

/**
 * The matches in the order the panel steps through them: from the newest to
 * the oldest, which within one line is from right to left.
 */
export function matchesOf(results: ReadonlyArray<TerminalSearchLineResultContract>): SearchMatch[] {
  const matches: SearchMatch[] = [];
  for (const searchLine of results) {
    for (let index = searchLine.matches.length - 1; index >= 0; index--) {
      const match = searchLine.matches[index];
      matches.push({
        id: createSearchMatchId(searchLine, match),
        lineNumber: searchLine.lineNumber,
        matchStartIndex: match.startIndex,
      });
    }
  }
  return matches;
}

/**
 * Whether a terminal's answer belongs to the search the panel shows right now.
 * Answers arrive late, so one for an older query, other options, another block
 * or another terminal must not replace the list.
 */
export function isAnswerToCurrentSearch(
  state: TerminalSearchState,
  terminalSearchResult: TerminalSearchResultContract,
): boolean {
  return (
    terminalSearchResult.terminalId === state.activeTerminalId &&
    terminalSearchResult.query === state.query.trim() &&
    terminalSearchResult.caseSensitive === state.caseSensitive &&
    terminalSearchResult.regularExpression === state.regularExpression &&
    terminalSearchResult.beginBufferLine === state.beginBufferLine &&
    terminalSearchResult.endBufferLine === state.endBufferLine
  );
}
