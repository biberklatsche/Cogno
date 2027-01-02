import { ConfigService } from "@cogno/core/infrastructure/config/config.service";
import type { MachineTerminal, TerminalBufferLine } from "@cogno/core/terminal/machine-terminal";
import { ITerminalHandler } from "@cogno/core/terminal/terminal-handler";
import {
  TerminalSearchLineMatchContract as TerminalSearchLineMatch,
  TerminalSearchLineResultContract as TerminalSearchLineResult,
  TerminalSearchRequestContract,
  TerminalSearchRevealRequestContract,
} from "@cogno/shared/domain";
import { IDisposable } from "@cogno/shared/support";
import { Subscription } from "rxjs";
import { SessionModel } from "../model/session-model";

/** Output has to pause this long before the search runs again over it. */
export const SEARCH_REFRESH_DELAY_MS = 200;
/** Matches are highlighted this many screens above and below the visible one. */
const HIGHLIGHTED_SCREENS = 2;
/** The scrollbar gets at most this many marks for matches outside the highlighted part. */
const SCROLLBAR_MARKS = 300;

/**
 * Searches this session's scrollback, whole or within one command block, and
 * highlights what it finds. `search()` and `reveal()` are asked for; the result
 * is stated as a fact.
 *
 * The matches are found in the text of the buffer and mapped to its cells, so
 * a match across a wrap or behind wide characters lands where it is. Only the
 * matches around the viewport are highlighted; the scrollbar shows marks for
 * the rest. New output runs the search again once it pauses.
 */
export class TerminalSearchHandler implements ITerminalHandler {
  private readonly subscription: Subscription = new Subscription();
  private readonly matchDecorations = new Decorations();
  private readonly activeMatchDecorations = new Decorations();
  private terminal?: MachineTerminal;
  private colors?: SearchColors;
  private current?: CurrentSearch;
  private refreshTimer?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly model: SessionModel,
    private readonly configService: ConfigService,
  ) {}

  private get terminalId(): string {
    return this.model.terminalId;
  }

  registerTerminal(terminal: MachineTerminal): IDisposable {
    this.terminal = terminal;
    const disposables = [
      terminal.onWriteParsed(() => this.scheduleRefresh()),
      terminal.onResize(() => this.scheduleRefresh()),
      terminal.onScroll(() => this.highlightAfterScroll()),
    ];
    this.subscription.add(() => {
      for (const disposable of disposables) disposable.dispose();
    });

    this.subscription.add(
      this.configService.config$.subscribe((config) => {
        const decoration = config.terminal?.decoration;
        this.colors = searchColorsOf(decoration?.color, decoration?.active_color);
      }),
    );

    return this;
  }

  dispose(): void {
    this.cancelRefresh();
    this.clearDecorations();
    this.current = undefined;
    this.subscription.unsubscribe();
  }

  /** Runs a search; an empty query clears the highlights. */
  search(request: TerminalSearchRequestContract): void {
    this.cancelRefresh();
    this.clearDecorations();
    const query = request.query.trim();
    const expression =
      query.length > 0
        ? createSearchExpression(query, request.caseSensitive, request.regularExpression)
        : undefined;
    const terminal = this.terminal;
    const rows = this.searchedRows(request);

    if (!expression || !terminal || !rows) {
      this.current = undefined;
      // A request without a terminal clears every session and is not answered.
      if (request.terminalId === this.terminalId) {
        this.publish(request, query, { lines: [], matchCount: 0, hasMore: false });
      }
      return;
    }

    const found = this.findMatches(terminal, expression, rows, request.resultLineLimit);
    this.current = { request, expression, rows, scrollbarRows: found.scrollbarRows };
    this.highlight();
    this.publish(request, query, found);
  }

  /** Marks one match of the current search as the active one and scrolls to it if asked. */
  reveal(request: TerminalSearchRevealRequestContract): void {
    this.activeMatchDecorations.clear();
    const terminal = this.terminal;
    const current = this.current;
    if (!terminal || !current) {
      return;
    }

    const firstRow = request.lineNumber - 1;
    const lineText = lineTextOf(
      terminal,
      firstRow,
      lastRowOfLine(terminal, firstRow, current.rows),
    );
    const match = findLineMatches(lineText, current.expression).find(
      (lineMatch) => lineMatch.startIndex === request.matchStartIndex,
    );
    if (!match) {
      return;
    }

    const cells = cellsOfMatch(terminal, firstRow, match);
    const colors = this.colors;
    if (colors) {
      for (const cellRange of cells) {
        this.decorate(this.activeMatchDecorations, cellRange, colors.activeMatch, true);
      }
    }
    if (request.scroll && cells.length > 0) {
      this.scrollIntoView(terminal, cells[0].row);
    }
  }

  private publish(
    request: TerminalSearchRequestContract,
    query: string,
    found: Pick<FoundMatches, "lines" | "matchCount" | "hasMore">,
  ): void {
    this.model.report({
      type: "searchResult",
      result: {
        terminalId: this.terminalId,
        query,
        caseSensitive: request.caseSensitive,
        regularExpression: request.regularExpression,
        beginBufferLine: request.beginBufferLine,
        endBufferLine: request.endBufferLine,
        matchCount: found.matchCount,
        hasMore: found.hasMore,
        lines: found.lines,
      },
    });
  }

  /** The rows a request searches: its block, or the whole buffer. */
  private searchedRows(request: TerminalSearchRequestContract): RowRange | undefined {
    const buffer = this.terminal?.buffer.active;
    if (!buffer) {
      return undefined;
    }
    return {
      first: Math.max(1, request.beginBufferLine ?? 1) - 1,
      last: Math.min(buffer.length, request.endBufferLine ?? buffer.length) - 1,
    };
  }

  /** Goes through the rows from the newest to the oldest, line by line. */
  private findMatches(
    terminal: MachineTerminal,
    expression: RegExp,
    rows: RowRange,
    resultLineLimit: number | undefined,
  ): FoundMatches {
    const lineLimit = Math.max(1, resultLineLimit ?? Number.MAX_SAFE_INTEGER);
    const rowsPerScrollbarMark = Math.max(
      1,
      Math.ceil(terminal.buffer.active.length / SCROLLBAR_MARKS),
    );
    const found: FoundMatches = { lines: [], matchCount: 0, hasMore: false, scrollbarRows: [] };
    let lastScrollbarMark: number | undefined;

    forEachLineUpwards(terminal, rows, (firstRow, lineText) => {
      const matches = findLineMatches(lineText, expression);
      if (matches.length === 0) {
        return;
      }

      found.matchCount += matches.length;
      if (found.lines.length < lineLimit) {
        found.lines.push({ lineNumber: firstRow + 1, lineText, matches });
      } else {
        found.hasMore = true;
      }

      const scrollbarMark = Math.floor(firstRow / rowsPerScrollbarMark);
      if (scrollbarMark !== lastScrollbarMark) {
        found.scrollbarRows.push(firstRow);
        lastScrollbarMark = scrollbarMark;
      }
    });

    return found;
  }

  /** Highlights the matches around the viewport and marks the others in the scrollbar. */
  private highlight(): void {
    this.matchDecorations.clear();
    const terminal = this.terminal;
    const current = this.current;
    const colors = this.colors;
    if (!terminal || !current || !colors) {
      return;
    }

    const viewportRow = terminal.buffer.active.viewportY;
    const margin = terminal.rows * HIGHLIGHTED_SCREENS;
    const highlightedRows = {
      first: viewportRow - margin,
      last: viewportRow + terminal.rows - 1 + margin,
    };
    current.highlightedRows = highlightedRows;

    const within = {
      first: Math.max(current.rows.first, highlightedRows.first),
      last: Math.min(current.rows.last, highlightedRows.last),
    };
    let lastMarkedRow: number | undefined;
    forEachLineUpwards(
      terminal,
      current.rows,
      (firstRow, lineText) => {
        for (const match of findLineMatches(lineText, current.expression)) {
          for (const cellRange of cellsOfMatch(terminal, firstRow, match)) {
            this.decorate(this.matchDecorations, cellRange, {
              ...colors.match,
              // One mark per row is enough.
              scrollbar: cellRange.row === lastMarkedRow ? undefined : colors.match.scrollbar,
            });
            lastMarkedRow = cellRange.row;
          }
        }
      },
      within,
    );

    for (const row of current.scrollbarRows) {
      if (row < within.first || row > within.last) {
        this.decorate(
          this.matchDecorations,
          { row, column: 0, width: 1 },
          { scrollbar: colors.match.scrollbar },
        );
      }
    }
  }

  private highlightAfterScroll(): void {
    const terminal = this.terminal;
    const highlightedRows = this.current?.highlightedRows;
    // While output runs the search is about to run again, and highlights with it.
    if (!terminal || !highlightedRows || this.refreshTimer !== undefined) {
      return;
    }

    const viewportRow = terminal.buffer.active.viewportY;
    if (
      viewportRow < highlightedRows.first ||
      viewportRow + terminal.rows - 1 > highlightedRows.last
    ) {
      this.highlight();
    }
  }

  private decorate(
    decorations: Decorations,
    cellRange: CellRange,
    look: Partial<Look>,
    onTop = false,
  ): void {
    const terminal = this.terminal;
    if (!terminal) {
      return;
    }

    const buffer = terminal.buffer.active;
    const marker = terminal.registerMarker(cellRange.row - buffer.baseY - buffer.cursorY);
    const decoration = terminal.registerDecoration({
      marker,
      x: cellRange.column,
      width: cellRange.width,
      backgroundColor: look.background,
      layer: onTop ? "top" : undefined,
      overviewRulerOptions: look.scrollbar
        ? { color: look.scrollbar, position: "center" }
        : undefined,
    });
    if (!decoration) {
      marker.dispose();
      return;
    }

    const border = look.border;
    if (border) {
      decoration.onRender((element) => {
        element.style.outline = `1px solid ${border}`;
      });
    }
    decorations.add(decoration, marker);
  }

  private clearDecorations(): void {
    this.matchDecorations.clear();
    this.activeMatchDecorations.clear();
  }

  /** Centers the row when it is not on screen; leaves the viewport alone when it is. */
  private scrollIntoView(terminal: MachineTerminal, row: number): void {
    const viewportRow = terminal.buffer.active.viewportY;
    if (row >= viewportRow && row < viewportRow + terminal.rows) {
      return;
    }
    terminal.scrollLines(row - viewportRow - Math.floor(terminal.rows / 2));
  }

  private scheduleRefresh(): void {
    if (!this.current) {
      return;
    }

    this.cancelRefresh();
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined;
      if (this.current) {
        this.search(this.current.request);
      }
    }, SEARCH_REFRESH_DELAY_MS);
  }

  private cancelRefresh(): void {
    if (this.refreshTimer === undefined) {
      return;
    }
    clearTimeout(this.refreshTimer);
    this.refreshTimer = undefined;
  }
}

type RowRange = {
  /** Buffer rows, counted from 0, both included. */
  first: number;
  last: number;
};

type CellRange = {
  row: number;
  column: number;
  width: number;
};

type CurrentSearch = {
  request: TerminalSearchRequestContract;
  expression: RegExp;
  rows: RowRange;
  /** Rows with a match, thinned out to what a scrollbar can show. */
  scrollbarRows: number[];
  /** The rows the highlights were made for; scrolling out of them makes new ones. */
  highlightedRows?: RowRange;
};

type FoundMatches = {
  lines: TerminalSearchLineResult[];
  matchCount: number;
  hasMore: boolean;
  scrollbarRows: number[];
};

/** How a match is drawn. */
type Look = {
  background?: string;
  border?: string;
  scrollbar: string;
};

type SearchColors = {
  match: Look;
  activeMatch: Look;
};

type ConfiguredColors = { background?: string; border?: string; overview_ruler?: string };

/** The configured colours; none without the two for the scrollbar, then nothing is highlighted. */
function searchColorsOf(
  match: ConfiguredColors | undefined,
  activeMatch: ConfiguredColors | undefined,
): SearchColors | undefined {
  const matchLook = lookOf(match);
  const activeMatchLook = lookOf(activeMatch);
  return matchLook && activeMatchLook
    ? { match: matchLook, activeMatch: activeMatchLook }
    : undefined;
}

function lookOf(colors: ConfiguredColors | undefined): Look | undefined {
  const scrollbar = cssColor(colors?.overview_ruler);
  return scrollbar
    ? { background: cssColor(colors?.background), border: cssColor(colors?.border), scrollbar }
    : undefined;
}

function cssColor(hexColor?: string): string | undefined {
  return hexColor ? `#${hexColor}` : undefined;
}

/**
 * Decorations and the markers they hang on. The decorations go first when they
 * are taken away: xterm finds a decoration by the line of its marker, and one
 * whose marker is gone already stays in xterm's list for good.
 */
class Decorations {
  private readonly decorations: IDisposable[] = [];
  private readonly markers: IDisposable[] = [];

  add(decoration: IDisposable, marker: IDisposable): void {
    this.decorations.push(decoration);
    this.markers.push(marker);
  }

  clear(): void {
    for (const decoration of this.decorations.splice(0)) decoration.dispose();
    for (const marker of this.markers.splice(0)) marker.dispose();
  }
}

function createSearchExpression(
  query: string,
  caseSensitive: boolean,
  regularExpression: boolean,
): RegExp | undefined {
  const pattern = regularExpression ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  try {
    return new RegExp(pattern, caseSensitive ? "g" : "gi");
  } catch {
    return undefined;
  }
}

function findLineMatches(lineText: string, expression: RegExp): TerminalSearchLineMatch[] {
  const matches: TerminalSearchLineMatch[] = [];
  expression.lastIndex = 0;
  let match = expression.exec(lineText);
  while (match) {
    if (match[0].length === 0) {
      // An expression that matches nothing, like `a*`, would stay where it is.
      expression.lastIndex++;
    } else {
      matches.push({ startIndex: match.index, endIndex: match.index + match[0].length });
    }
    match = expression.exec(lineText);
  }
  return matches;
}

/**
 * Calls back for every non-empty line within `bounds`, the lowest one first,
 * or only for those that reach into `within`. A line is what the program wrote
 * as one: rows the terminal wrapped belong together, as far as `bounds` reaches.
 */
function forEachLineUpwards(
  terminal: MachineTerminal,
  bounds: RowRange,
  visit: (firstRow: number, lineText: string) => void,
  within: RowRange = bounds,
): void {
  let lastRow = lastRowOfLine(terminal, within.last, bounds);
  while (lastRow >= within.first) {
    const firstRow = firstRowOfLine(terminal, lastRow, bounds);
    const lineText = lineTextOf(terminal, firstRow, lastRow);
    if (lineText.length > 0) {
      visit(firstRow, lineText);
    }
    lastRow = firstRow - 1;
  }
}

function firstRowOfLine(terminal: MachineTerminal, row: number, bounds: RowRange): number {
  const buffer = terminal.buffer.active;
  let firstRow = row;
  while (firstRow > bounds.first && buffer.getLine(firstRow)?.isWrapped) {
    firstRow--;
  }
  return firstRow;
}

function lastRowOfLine(terminal: MachineTerminal, row: number, bounds: RowRange): number {
  const buffer = terminal.buffer.active;
  let lastRow = row;
  while (lastRow < bounds.last && buffer.getLine(lastRow + 1)?.isWrapped) {
    lastRow++;
  }
  return lastRow;
}

/** The rows of one line as one text; only its end is trimmed. */
function lineTextOf(terminal: MachineTerminal, firstRow: number, lastRow: number): string {
  const buffer = terminal.buffer.active;
  let lineText = "";
  for (let row = firstRow; row <= lastRow; row++) {
    lineText += buffer.getLine(row)?.translateToString(row === lastRow) ?? "";
  }
  return lineText;
}

/** The cells a match covers, one range per row it touches. */
function cellsOfMatch(
  terminal: MachineTerminal,
  firstRow: number,
  match: TerminalSearchLineMatch,
): CellRange[] {
  const buffer = terminal.buffer.active;
  const cellRanges: CellRange[] = [];
  let rowStartIndex = 0;
  for (let row = firstRow; rowStartIndex < match.endIndex; row++) {
    const line = buffer.getLine(row);
    if (!line || (row > firstRow && !line.isWrapped)) {
      break;
    }

    const rowEndIndex = rowStartIndex + line.translateToString(false).length;
    const startIndex = Math.max(match.startIndex, rowStartIndex);
    const endIndex = Math.min(match.endIndex, rowEndIndex);
    if (startIndex < endIndex) {
      const column = columnOf(line, startIndex - rowStartIndex);
      const endColumn = columnOf(line, endIndex - rowStartIndex);
      cellRanges.push({ row, column, width: Math.max(1, endColumn - column) });
    }
    rowStartIndex = rowEndIndex;
  }
  return cellRanges;
}

/**
 * The column of the cell that holds the character at `index` of the row's
 * text. They differ: a wide character is one character in two cells, and a
 * cell can hold several characters.
 */
function columnOf(line: TerminalBufferLine, index: number): number {
  let column = 0;
  let textLength = 0;
  for (; column < line.length; column++) {
    const cell = line.getCell(column);
    if (!cell) {
      break;
    }
    // The second cell of a wide character has no text of its own.
    if (cell.getWidth() === 0) {
      continue;
    }
    if (textLength >= index) {
      break;
    }
    // An empty cell reads as one blank.
    textLength += cell.getChars().length || 1;
  }
  return column;
}
