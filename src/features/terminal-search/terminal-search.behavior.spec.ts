import type { TerminalSearchApi } from "@cogno/core/api/terminal-search-api";
import type {
  TerminalSearchColorConfigContract,
  TerminalSearchLineResultContract,
  TerminalSearchPanelRequestContract,
  TerminalSearchResultContract,
} from "@cogno/shared/domain";
import { Subject } from "rxjs";
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import { getDestroyRef } from "../../__test__/destroy-ref";
import { TerminalSearchService } from "./terminal-search.service";
import { TerminalSearchSideMenuLifecycle } from "./terminal-search-side-menu.lifecycle";

const lineOne = line(3, "needle one");
const lineTwo = line(8, "needle two");
const lineThree = line(12, "needle three");
const lineFour = line(20, "needle four");

/**
 * Pins what the search panel does as the panel and its side-menu lifecycle use
 * it: keys go in through the registered key listener, terminal answers through
 * the API's result stream.
 */
describe("terminal search behaviour", () => {
  let service: TerminalSearchService;
  let terminalSearchResultSubject: Subject<TerminalSearchResultContract>;
  let terminalSearchColorConfigSubject: Subject<TerminalSearchColorConfigContract>;
  let terminalSearchPanelRequestSubject: Subject<TerminalSearchPanelRequestContract>;
  let getFocusedTerminalIdMock: Mock<() => string | undefined>;
  let requestSearchMock: Mock<TerminalSearchApi["requestSearch"]>;
  let requestRevealMock: Mock<TerminalSearchApi["requestReveal"]>;
  let requestSearchDecorationClearMock: Mock<() => void>;
  let dismissMock: Mock<() => void>;
  let press: (key: string) => void;

  /** Types a query, lets the debounce pass and answers like the terminal would. */
  const search = (query: string, lines: TerminalSearchLineResultContract[]) => {
    service.submitSearchQuery(query);
    vi.runAllTimers();
    answer({ lines });
  };

  /** An answer for the search the panel is currently showing, unless overridden. */
  const answer = (overrides: Partial<TerminalSearchResultContract>) => {
    terminalSearchResultSubject.next({
      terminalId: "terminal-1",
      query: service.state().query.trim(),
      caseSensitive: service.state().caseSensitive,
      regularExpression: service.state().regularExpression,
      beginBufferLine: service.state().beginBufferLine,
      endBufferLine: service.state().endBufferLine,
      hasMore: false,
      lines: [],
      matchCount: (overrides.lines ?? []).reduce((count, l) => count + l.matches.length, 0),
      ...overrides,
    });
  };

  beforeEach(() => {
    vi.useFakeTimers();
    terminalSearchResultSubject = new Subject();
    terminalSearchColorConfigSubject = new Subject();
    terminalSearchPanelRequestSubject = new Subject();
    getFocusedTerminalIdMock = vi.fn().mockReturnValue("terminal-1");
    requestSearchMock = vi.fn();
    requestRevealMock = vi.fn();
    requestSearchDecorationClearMock = vi.fn();

    const terminalSearchApi = {
      terminalSearchResult$: terminalSearchResultSubject.asObservable(),
      terminalSearchColorConfig$: terminalSearchColorConfigSubject.asObservable(),
      terminalSearchPanelRequest$: terminalSearchPanelRequestSubject.asObservable(),
      getFocusedTerminalId: getFocusedTerminalIdMock,
      requestSearch: requestSearchMock,
      requestSearchDecorationClear: requestSearchDecorationClearMock,
      requestReveal: requestRevealMock,
    } as unknown as TerminalSearchApi;
    service = new TerminalSearchService(terminalSearchApi, getDestroyRef());

    const lifecycle = new TerminalSearchSideMenuLifecycle(service, terminalSearchApi);
    const registerKeybindListenerMock = vi.fn();
    // Closing the side menu runs the lifecycle's onClose, like the app does.
    dismissMock = vi.fn(() => sideMenuLifecycle.onClose?.());
    const sideMenuLifecycle = lifecycle.create({
      open: vi.fn(),
      dismiss: dismissMock,
      showBeside: vi.fn(),
      registerKeybindListener: registerKeybindListenerMock,
      updateBadgeColor: vi.fn(),
    });
    sideMenuLifecycle.onOpen?.();
    sideMenuLifecycle.onFocus?.();
    press = (key) => registerKeybindListenerMock.mock.calls[0][1]({ key } as KeyboardEvent);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("requests", () => {
    it("searches the focused terminal once typing pauses", () => {
      service.submitSearchQuery("n");
      service.submitSearchQuery("needle");

      expect(service.state().query).toBe("needle");
      expect(requestSearchMock).not.toHaveBeenCalled();

      vi.advanceTimersByTime(119);
      expect(requestSearchMock).not.toHaveBeenCalled();

      vi.advanceTimersByTime(1);
      expect(requestSearchMock).toHaveBeenCalledTimes(1);
      expect(requestSearchMock).toHaveBeenCalledWith({
        terminalId: "terminal-1",
        query: "needle",
        caseSensitive: false,
        regularExpression: false,
        beginBufferLine: undefined,
        endBufferLine: undefined,
        resultLineLimit: 200,
      });
    });

    it("sends the query untrimmed", () => {
      service.submitSearchQuery(" needle ");
      vi.runAllTimers();

      expect(requestSearchMock).toHaveBeenCalledWith(
        expect.objectContaining({ query: " needle " }),
      );
    });

    it("keeps searching the terminal it started with until the panel closes", () => {
      search("needle", [lineOne]);
      getFocusedTerminalIdMock.mockReturnValue("terminal-2");

      service.submitSearchQuery("needles");
      vi.runAllTimers();
      expect(requestSearchMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ terminalId: "terminal-1", query: "needles" }),
      );

      service.handleSideMenuClose();
      service.submitSearchQuery("needle");
      vi.runAllTimers();
      expect(requestSearchMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ terminalId: "terminal-2", query: "needle" }),
      );
    });

    it("requests nothing and shows no results when there is no terminal", () => {
      getFocusedTerminalIdMock.mockReturnValue(undefined);

      service.submitSearchQuery("needle");
      vi.runAllTimers();

      expect(requestSearchMock).not.toHaveBeenCalled();
      expect(service.state().results).toEqual([]);
      expect(service.selectedMatch()?.id).toBeUndefined();
    });

    it("toggles case sensitivity and searches again right away", () => {
      search("needle", [lineOne]);
      requestSearchMock.mockClear();

      service.toggleCaseSensitive();

      expect(service.state().caseSensitive).toBe(true);
      expect(requestSearchMock).toHaveBeenCalledTimes(1);
      expect(requestSearchMock).toHaveBeenCalledWith(
        expect.objectContaining({ caseSensitive: true, regularExpression: false }),
      );

      service.toggleCaseSensitive();
      expect(service.state().caseSensitive).toBe(false);
    });

    it("toggles regular expressions and searches again right away", () => {
      search("needle", [lineOne]);
      requestSearchMock.mockClear();

      service.toggleRegularExpression();

      expect(service.state().regularExpression).toBe(true);
      expect(requestSearchMock).toHaveBeenCalledTimes(1);
      expect(requestSearchMock).toHaveBeenCalledWith(
        expect.objectContaining({ caseSensitive: false, regularExpression: true }),
      );
    });

    it("drops a pending debounced search when a toggle searches right away", () => {
      service.submitSearchQuery("needle");

      service.toggleCaseSensitive();
      vi.runAllTimers();

      expect(requestSearchMock).toHaveBeenCalledTimes(1);
    });

    it("searches right away on open when there is a query, and not without one", () => {
      service.handleSideMenuOpen();
      expect(requestSearchMock).not.toHaveBeenCalled();

      service.submitSearchQuery("needle");
      service.handleSideMenuOpen();

      expect(requestSearchMock).toHaveBeenCalledTimes(1);
      expect(requestSearchMock).toHaveBeenCalledWith(expect.objectContaining({ query: "needle" }));
    });
  });

  describe("results", () => {
    it("shows the answer and replaces it with the next one", () => {
      search("needle", [lineOne, lineTwo]);
      expect(service.state().results).toEqual([lineOne, lineTwo]);

      answer({ lines: [lineThree], hasMore: true });

      expect(service.state().results).toEqual([lineThree]);
      expect(service.state().hasMoreResults).toBe(true);
    });

    it("accepts an answer for the trimmed query", () => {
      service.submitSearchQuery(" needle ");
      vi.runAllTimers();

      answer({ query: "needle", lines: [lineOne] });

      expect(service.state().results).toEqual([lineOne]);
    });

    it("ignores every answer before the first search was requested", () => {
      service.submitSearchQuery("needle");

      answer({ lines: [lineOne] });

      expect(service.state().results).toEqual([]);
    });

    it.each<[string, Partial<TerminalSearchResultContract>]>([
      ["another terminal", { terminalId: "terminal-2" }],
      ["an older query", { query: "needl" }],
      ["the untrimmed query", { query: "needle " }],
      ["another case sensitivity", { caseSensitive: true }],
      ["another regular expression mode", { regularExpression: true }],
      ["another block start", { beginBufferLine: 1 }],
      ["another block end", { endBufferLine: 99 }],
    ])("ignores an answer for %s", (_name, staleFields) => {
      service.submitSearchQuery("needle ");
      vi.runAllTimers();
      answer({ lines: [lineOne], hasMore: true });

      answer({ lines: [lineTwo, lineThree], hasMore: false, ...staleFields });

      expect(service.state().results).toEqual([lineOne]);
      expect(service.state().hasMoreResults).toBe(true);
      expect(service.selectedMatch()?.id).toBe(idOf(lineOne));
    });

    it("ignores the answer to the previous query while the next one is still debounced", () => {
      search("needle", [lineOne]);

      service.submitSearchQuery("needles");
      answer({ query: "needle", lines: [lineOne, lineTwo] });

      // The old list stays until the new query is answered.
      expect(service.state().results).toEqual([lineOne]);

      vi.runAllTimers();
      answer({ lines: [] });

      expect(service.state().results).toEqual([]);
    });

    it("ignores an answer with the old flags after a toggle", () => {
      search("needle", [lineOne]);

      service.toggleCaseSensitive();
      answer({ caseSensitive: false, lines: [lineOne, lineTwo] });

      expect(service.state().results).toEqual([lineOne]);
    });
  });

  describe("load more", () => {
    it("asks for a longer list and shows it", () => {
      search("needle", []);
      answer({ lines: [lineFour, lineThree], hasMore: true });
      requestSearchMock.mockClear();

      service.loadMoreSearchResults();

      expect(requestSearchMock).toHaveBeenCalledTimes(1);
      expect(requestSearchMock).toHaveBeenCalledWith(
        expect.objectContaining({ query: "needle", resultLineLimit: 400 }),
      );

      answer({ lines: [lineFour, lineThree, lineTwo], hasMore: false });

      expect(service.state().results).toEqual([lineFour, lineThree, lineTwo]);
      expect(service.state().hasMoreResults).toBe(false);

      // Without more there is nothing to ask for.
      requestSearchMock.mockClear();
      service.loadMoreSearchResults();
      expect(requestSearchMock).not.toHaveBeenCalled();
    });

    it("keeps the selection and leaves the terminal where it is", () => {
      search("needle", []);
      answer({ lines: [lineFour, lineThree], hasMore: true });
      press("ArrowDown");
      requestRevealMock.mockClear();

      service.loadMoreSearchResults();
      answer({ lines: [lineFour, lineThree, lineTwo] });

      expect(service.selectedMatch()?.id).toBe(idOf(lineThree));
      expect(requestRevealMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ lineNumber: 12, scroll: false }),
      );
    });

    it("starts a new query with the short list again", () => {
      search("needle", []);
      answer({ lines: [lineFour], hasMore: true });
      service.loadMoreSearchResults();

      service.submitSearchQuery("needles");
      vi.runAllTimers();

      expect(requestSearchMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ query: "needles", resultLineLimit: 200 }),
      );
    });
  });

  describe("selection", () => {
    it("selects the newest match, which the panel shows on top", () => {
      search("needle", [lineThree, lineTwo, lineOne]);

      expect(service.selectedMatch()?.id).toBe(idOf(lineThree));
    });

    it("goes to older matches with ArrowDown and back with ArrowUp", () => {
      search("needle", [lineThree, lineTwo, lineOne]);

      press("ArrowDown");
      expect(service.selectedMatch()?.id).toBe(idOf(lineTwo));

      press("ArrowDown");
      expect(service.selectedMatch()?.id).toBe(idOf(lineOne));

      press("ArrowUp");
      expect(service.selectedMatch()?.id).toBe(idOf(lineTwo));
    });

    it("scrolls the terminal to the selected match with Enter and keeps the selection", () => {
      search("needle", [lineThree, lineTwo, lineOne]);
      press("ArrowDown");
      requestRevealMock.mockClear();

      press("Enter");

      expect(service.selectedMatch()?.id).toBe(idOf(lineTwo));
      expect(requestRevealMock).toHaveBeenCalledWith(
        expect.objectContaining({ lineNumber: lineTwo.lineNumber, scroll: true }),
      );
      expect(requestSearchMock).toHaveBeenCalledTimes(1);
    });

    it("steps through the matches of one line from right to left", () => {
      const twoMatches = {
        lineNumber: 12,
        lineText: "a needle, needle",
        matches: [match(2, 8), match(10, 16)],
      };
      search("needle", [twoMatches, lineTwo]);
      expect(service.selectedMatch()?.id).toBe(idOf(twoMatches, 10));

      press("ArrowDown");
      expect(service.selectedMatch()?.id).toBe(idOf(twoMatches, 2));

      press("ArrowDown");
      expect(service.selectedMatch()?.id).toBe(idOf(lineTwo));
    });

    it("wraps around at both ends", () => {
      search("needle", [lineThree, lineTwo, lineOne]);

      press("ArrowUp");
      expect(service.selectedMatch()?.id).toBe(idOf(lineOne));

      press("ArrowDown");
      expect(service.selectedMatch()?.id).toBe(idOf(lineThree));
    });

    it("loads older matches instead of wrapping around while there are more", () => {
      search("needle", []);
      answer({ lines: [lineThree, lineTwo], hasMore: true });
      requestSearchMock.mockClear();

      press("ArrowUp");
      expect(service.selectedMatch()?.id).toBe(idOf(lineThree));
      expect(requestSearchMock).not.toHaveBeenCalled();

      press("ArrowDown");
      press("ArrowDown");
      expect(service.selectedMatch()?.id).toBe(idOf(lineTwo));
      expect(requestSearchMock).toHaveBeenCalledWith(
        expect.objectContaining({ resultLineLimit: 400 }),
      );

      answer({ lines: [lineThree, lineTwo, lineOne] });
      press("ArrowDown");
      expect(service.selectedMatch()?.id).toBe(idOf(lineOne));
    });

    it("stays on a single match and ignores the keys without matches", () => {
      search("needle", []);
      press("ArrowDown");
      expect(service.selectedMatch()?.id).toBeUndefined();

      answer({ lines: [lineOne] });
      press("ArrowDown");
      press("ArrowUp");
      expect(service.selectedMatch()?.id).toBe(idOf(lineOne));
    });

    it("keeps the selected match when the list is refreshed and still has it", () => {
      search("needle", [lineThree, lineTwo, lineOne]);
      press("ArrowDown");

      answer({ lines: [lineFour, lineThree, lineTwo] });

      expect(service.selectedMatch()?.id).toBe(idOf(lineTwo));
    });

    it("falls back to the newest match when the selected one is gone", () => {
      search("needle", [lineThree, lineTwo, lineOne]);
      press("ArrowDown");
      press("ArrowDown");
      expect(service.selectedMatch()?.id).toBe(idOf(lineOne));

      answer({ lines: [lineThree, lineTwo] });

      expect(service.selectedMatch()?.id).toBe(idOf(lineThree));
    });

    it("does not return to a match that was gone in between", () => {
      search("needle", [lineThree, lineTwo, lineOne]);
      press("ArrowDown");
      press("ArrowDown");

      answer({ lines: [lineThree, lineTwo] });
      answer({ lines: [lineFour, lineThree, lineTwo, lineOne] });

      expect(service.selectedMatch()?.id).toBe(idOf(lineThree));
    });

    it("has no selection without matches and starts over at the newest one", () => {
      search("needle", [lineThree, lineTwo, lineOne]);
      press("ArrowDown");

      answer({ lines: [] });
      expect(service.selectedMatch()?.id).toBeUndefined();

      answer({ lines: [lineThree, lineTwo, lineOne] });
      expect(service.selectedMatch()?.id).toBe(idOf(lineThree));
    });
  });

  describe("the counter", () => {
    it("counts the selected match from the oldest", () => {
      search("needle", [lineThree, lineTwo, lineOne]);
      expect(service.selectedMatchNumber()).toBe(3);

      press("ArrowDown");
      expect(service.selectedMatchNumber()).toBe(2);
    });

    it("counts the matches that are not listed as well", () => {
      search("needle", []);
      answer({ lines: [lineThree, lineTwo], matchCount: 17, hasMore: true });

      expect(service.state().matchCount).toBe(17);
      expect(service.selectedMatchNumber()).toBe(17);

      press("ArrowDown");
      expect(service.selectedMatchNumber()).toBe(16);
    });

    it("has no number without matches", () => {
      search("needle", []);

      expect(service.selectedMatchNumber()).toBeUndefined();
    });
  });

  describe("the terminal follows", () => {
    it("shows the newest match when a search is answered, and scrolls to it", () => {
      search("needle", [lineThree, lineTwo]);

      expect(requestRevealMock).toHaveBeenCalledTimes(1);
      expect(requestRevealMock).toHaveBeenCalledWith({
        terminalId: "terminal-1",
        lineNumber: 12,
        matchStartIndex: 0,
        scroll: true,
      });
    });

    it("marks the selected match again without scrolling when the terminal answers on its own", () => {
      search("needle", [lineThree, lineTwo]);
      requestRevealMock.mockClear();

      // New output: the terminal searched again.
      answer({ lines: [lineFour, lineThree, lineTwo] });

      expect(requestRevealMock).toHaveBeenCalledTimes(1);
      expect(requestRevealMock).toHaveBeenCalledWith(
        expect.objectContaining({ lineNumber: 12, scroll: false }),
      );
    });

    it("shows every match the keys go to", () => {
      search("needle", [lineThree, lineTwo]);
      requestRevealMock.mockClear();

      press("ArrowDown");

      expect(requestRevealMock).toHaveBeenCalledTimes(1);
      expect(requestRevealMock).toHaveBeenCalledWith(
        expect.objectContaining({ lineNumber: 8, scroll: true }),
      );
      expect(dismissMock).not.toHaveBeenCalled();
    });

    it("selects and shows the first match of a clicked line", () => {
      const twoMatches = {
        lineNumber: 3,
        lineText: "a needle, needle",
        matches: [match(2, 8), match(10, 16)],
      };
      search("needle", [lineThree, lineTwo, twoMatches]);

      service.selectMatch(twoMatches);

      expect(service.selectedMatch()?.id).toBe(idOf(twoMatches, 2));
      expect(requestRevealMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ lineNumber: 3, matchStartIndex: 2, scroll: true }),
      );
    });

    it("selects and shows a clicked match", () => {
      const twoMatches = {
        lineNumber: 3,
        lineText: "a needle, needle",
        matches: [match(2, 8), match(10, 16)],
      };
      search("needle", [lineThree, twoMatches]);

      service.selectMatch(twoMatches, twoMatches.matches[1]);

      expect(service.selectedMatch()?.id).toBe(idOf(twoMatches, 10));
      expect(requestRevealMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ lineNumber: 3, matchStartIndex: 10 }),
      );
    });

    it("repeats the search on Enter when there are no matches", () => {
      search("needle", []);
      service.submitSearchQuery("needles");
      requestSearchMock.mockClear();

      press("Enter");

      expect(requestSearchMock).toHaveBeenCalledTimes(1);
      expect(requestSearchMock).toHaveBeenCalledWith(expect.objectContaining({ query: "needles" }));
      expect(requestRevealMock).not.toHaveBeenCalled();
    });
  });

  describe("block search", () => {
    it("takes terminal and block from a panel request and empties the list", () => {
      search("needle", []);
      answer({ lines: [lineOne, lineTwo], hasMore: true });
      requestSearchMock.mockClear();

      terminalSearchPanelRequestSubject.next({
        terminalId: "terminal-7",
        beginBufferLine: 10,
        endBufferLine: 20,
      });

      expect(service.isBlockSearchActive()).toBe(true);
      expect(service.state().beginBufferLine).toBe(10);
      expect(service.state().endBufferLine).toBe(20);
      expect(service.state().query).toBe("needle");
      expect(service.state().results).toEqual([]);
      expect(service.state().hasMoreResults).toBe(false);
      expect(service.selectedMatch()?.id).toBeUndefined();
      // The request itself does not search; opening the panel does.
      expect(requestSearchMock).not.toHaveBeenCalled();

      service.loadMoreSearchResults();
      expect(requestSearchMock).not.toHaveBeenCalled();

      service.handleSideMenuOpen();
      expect(requestSearchMock).toHaveBeenCalledWith(
        expect.objectContaining({
          terminalId: "terminal-7",
          query: "needle",
          beginBufferLine: 10,
          endBufferLine: 20,
        }),
      );
    });

    it("is active with only one bound", () => {
      terminalSearchPanelRequestSubject.next({ terminalId: "terminal-7", endBufferLine: 20 });

      expect(service.isBlockSearchActive()).toBe(true);
    });

    it("falls back to the focused terminal when a panel request names none", () => {
      search("needle", [lineOne]);
      getFocusedTerminalIdMock.mockReturnValue("terminal-2");

      terminalSearchPanelRequestSubject.next({});
      service.handleSideMenuOpen();

      expect(service.isBlockSearchActive()).toBe(false);
      expect(requestSearchMock).toHaveBeenLastCalledWith(
        expect.objectContaining({ terminalId: "terminal-2" }),
      );
    });

    it("clears the block, keeps the terminal and the shown results, and searches again", () => {
      terminalSearchPanelRequestSubject.next({
        terminalId: "terminal-7",
        beginBufferLine: 10,
        endBufferLine: 20,
      });
      service.submitSearchQuery("needle");
      vi.runAllTimers();
      answer({ terminalId: "terminal-7", lines: [lineThree] });
      requestSearchMock.mockClear();

      service.clearBlockSearch();

      expect(service.isBlockSearchActive()).toBe(false);
      expect(service.state().results).toEqual([lineThree]);
      expect(requestSearchMock).toHaveBeenCalledTimes(1);
      expect(requestSearchMock).toHaveBeenCalledWith(
        expect.objectContaining({
          terminalId: "terminal-7",
          beginBufferLine: undefined,
          endBufferLine: undefined,
        }),
      );
    });

    it("does nothing when there is no block to clear", () => {
      search("needle", [lineOne]);
      requestSearchMock.mockClear();

      service.clearBlockSearch();

      expect(requestSearchMock).not.toHaveBeenCalled();
    });
  });

  describe("close", () => {
    it("drops the pending search, the decorations and the whole search state", () => {
      terminalSearchPanelRequestSubject.next({
        terminalId: "terminal-1",
        beginBufferLine: 10,
        endBufferLine: 20,
      });
      service.submitSearchQuery("needle");
      vi.runAllTimers();
      service.toggleCaseSensitive();
      service.toggleRegularExpression();
      answer({ lines: [lineOne, lineTwo], hasMore: true });
      press("ArrowDown");
      service.submitSearchQuery("needles");
      requestSearchMock.mockClear();

      service.handleSideMenuClose();
      vi.runAllTimers();

      expect(requestSearchMock).not.toHaveBeenCalled();
      expect(requestSearchDecorationClearMock).toHaveBeenCalledTimes(1);
      expect(service.state().query).toBe("");
      expect(service.state().results).toEqual([]);
      expect(service.selectedMatch()?.id).toBeUndefined();
      expect(service.state().caseSensitive).toBe(false);
      expect(service.state().regularExpression).toBe(false);
      expect(service.isBlockSearchActive()).toBe(false);
      expect(service.state().hasMoreResults).toBe(false);

      service.loadMoreSearchResults();
      expect(requestSearchMock).not.toHaveBeenCalled();
    });

    it("ignores a late answer after closing", () => {
      search("needle", [lineOne]);

      service.handleSideMenuClose();
      answer({ query: "needle", lines: [lineOne, lineTwo] });

      expect(service.state().results).toEqual([]);
    });
  });

  describe("match colours", () => {
    it("uses the configured colours as CSS hex and falls back to the theme", () => {
      const defaultColors = service.colors();
      expect(defaultColors.match.border).toBe("var(--highlight-color)");

      terminalSearchColorConfigSubject.next({
        match: { background: "ff0000", border: "00ff00" },
        activeMatch: { background: "0000ff", border: "ffff00" },
      });
      expect(service.colors()).toEqual({
        match: { background: "#ff0000", border: "#00ff00" },
        activeMatch: { background: "#0000ff", border: "#ffff00" },
      });

      terminalSearchColorConfigSubject.next({ match: { background: " ", border: "" } });
      expect(service.colors()).toEqual(defaultColors);
    });
  });
});

function match(startIndex: number, endIndex: number) {
  return { startIndex, endIndex };
}

function line(lineNumber: number, lineText: string): TerminalSearchLineResultContract {
  return { lineNumber, lineText, matches: [match(0, 6)] };
}

/** The id the panel selects a match by; the line's first match unless told otherwise. */
function idOf(searchLine: TerminalSearchLineResultContract, startIndex = 0): string {
  return `${startIndex}:${searchLine.lineNumber}:${searchLine.lineText}`;
}
