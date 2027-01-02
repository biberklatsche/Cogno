import type { ConfigService } from "@cogno/core/infrastructure/config/config.service";
import type { MachineTerminal } from "@cogno/core/terminal/machine-terminal";
import { Renderer } from "@cogno/core/terminal/renderer";
import type { TerminalSearchResultContract } from "@cogno/shared/domain";
import { of } from "rxjs";
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { TerminalCommandHistoryStore } from "../model/command-history.store";
import { SessionModel } from "../model/session-model";
import type { CommandRecorder } from "../recorder/command-recorder";
import { SEARCH_REFRESH_DELAY_MS, TerminalSearchHandler } from "./terminal-search.handler";

const COLS = 20;
const ROWS = 5;
const MATCH = "#112233";
const ACTIVE_MATCH = "#445566";

/** The search against a real terminal: what it finds, where it draws, when it scrolls. */
describe("TerminalSearchHandler", () => {
  let handler: TerminalSearchHandler;
  let renderer: Renderer;
  let terminal: MachineTerminal;
  let results: TerminalSearchResultContract[];
  let registerDecoration: MockInstance<MachineTerminal["registerDecoration"]>;
  let scrollLines: MockInstance<MachineTerminal["scrollLines"]>;

  const write = async (data: string) => {
    const written = new Promise<void>((resolve) => terminal.write(data, resolve));
    // The terminal parses on a timer; let it run when the clock is held.
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(0);
    await written;
  };
  const writeLines = (lines: string[]) => write(lines.map((line) => `${line}\r\n`).join(""));
  const search = (query: string, options: Partial<Parameters<typeof handler.search>[0]> = {}) => {
    handler.search({
      terminalId: "terminal-1",
      query,
      caseSensitive: false,
      regularExpression: false,
      ...options,
    });
    return results.at(-1) as TerminalSearchResultContract;
  };
  const reveal = (lineNumber: number, matchStartIndex: number, scroll = true) =>
    handler.reveal({ terminalId: "terminal-1", lineNumber, matchStartIndex, scroll });

  /** What is drawn right now, as `row:column+width` with its colour. */
  const drawn = (background: string) =>
    registerDecoration.mock.calls
      .map(([options], index) => ({ options, decoration: registerDecoration.mock.results[index] }))
      .filter(
        ({ options, decoration }) =>
          options.backgroundColor === background && !decoration.value?.isDisposed,
      )
      .map(({ options }) => `${options.marker.line}:${options.x}+${options.width}`)
      .sort();
  const scrollbarMarks = () =>
    registerDecoration.mock.calls.filter(
      ([options], index) =>
        options.overviewRulerOptions && !registerDecoration.mock.results[index].value?.isDisposed,
    ).length;

  beforeEach(() => {
    const recorder = {
      initialize: vi.fn(),
      onCwdChanged: vi.fn(),
      onCommandExecuted: vi.fn(),
    } as unknown as CommandRecorder;
    const model = new SessionModel("linux", new TerminalCommandHistoryStore(), recorder);
    model.initialize("terminal-1", "Bash", undefined, "linux");
    results = [];
    model.facts$.subscribe((fact) => {
      if (fact.type === "searchResult") results.push(fact.result);
    });

    handler = new TerminalSearchHandler(model, {
      config$: of({
        terminal: {
          decoration: {
            color: { background: "112233", border: "223344", overview_ruler: "334455" },
            active_color: { background: "445566", border: "556677", overview_ruler: "667788" },
          },
        },
      }),
    } as ConfigService);
    renderer = new Renderer({}, "linux");
    terminal = renderer.terminal;
    terminal.resize(COLS, ROWS);
    renderer.register(handler);
    registerDecoration = vi.spyOn(terminal, "registerDecoration");
    scrollLines = vi.spyOn(terminal, "scrollLines");
  });

  afterEach(() => {
    handler.dispose();
    renderer.dispose();
    vi.useRealTimers();
  });

  describe("what it finds", () => {
    it("lists the matching lines from the newest to the oldest and counts every match", async () => {
      await writeLines(["needle one", "plain", "a needle, needle", "NEEDLE"]);

      const result = search(" needle ");

      expect(result).toEqual({
        terminalId: "terminal-1",
        query: "needle",
        caseSensitive: false,
        regularExpression: false,
        beginBufferLine: undefined,
        endBufferLine: undefined,
        matchCount: 4,
        hasMore: false,
        lines: [
          { lineNumber: 4, lineText: "NEEDLE", matches: [{ startIndex: 0, endIndex: 6 }] },
          {
            lineNumber: 3,
            lineText: "a needle, needle",
            matches: [
              { startIndex: 2, endIndex: 8 },
              { startIndex: 10, endIndex: 16 },
            ],
          },
          { lineNumber: 1, lineText: "needle one", matches: [{ startIndex: 0, endIndex: 6 }] },
        ],
      });
    });

    it("lists only as many lines as asked for and still counts all matches", async () => {
      await writeLines(["needle 1", "needle 2", "needle 3"]);

      const result = search("needle", { resultLineLimit: 2 });

      expect(result.lines.map((line) => line.lineNumber)).toEqual([3, 2]);
      expect(result.matchCount).toBe(3);
      expect(result.hasMore).toBe(true);
    });

    it("respects case and regular expressions", async () => {
      await writeLines(["Needle", "needle", "n..dle"]);

      expect(search("needle", { caseSensitive: true }).matchCount).toBe(1);
      expect(search("n..dle").matchCount).toBe(1);
      expect(search("n..dle", { regularExpression: true }).matchCount).toBe(3);
    });

    it("finds nothing for a broken expression or one that matches nothing", async () => {
      await writeLines(["needle"]);

      expect(search("(", { regularExpression: true }).matchCount).toBe(0);
      expect(search("x*", { regularExpression: true }).matchCount).toBe(0);
    });

    it("searches only the block it is given", async () => {
      await writeLines(["needle 1", "needle 2", "needle 3", "needle 4"]);

      const result = search("needle", { beginBufferLine: 2, endBufferLine: 3 });

      expect(result.lines.map((line) => line.lineNumber)).toEqual([3, 2]);
      expect(result.beginBufferLine).toBe(2);
      expect(result.endBufferLine).toBe(3);
    });

    it("finds a match across a wrap, as one line", async () => {
      await writeLines([`${"x".repeat(COLS - 3)}needle tail`]);

      const result = search("needle");

      expect(result.lines).toEqual([
        {
          lineNumber: 1,
          lineText: `${"x".repeat(COLS - 3)}needle tail`,
          matches: [{ startIndex: COLS - 3, endIndex: COLS + 3 }],
        },
      ]);
    });

    it("answers an empty query with nothing, and a request for all terminals not at all", async () => {
      await writeLines(["needle"]);
      search("needle");

      expect(search("  ")).toEqual(
        expect.objectContaining({ query: "", matchCount: 0, lines: [] }),
      );
      expect(drawn(MATCH)).toEqual([]);

      results.length = 0;
      handler.search({ query: "", caseSensitive: false, regularExpression: false });
      expect(results).toEqual([]);
    });
  });

  describe("what it draws", () => {
    it("highlights every match on the cells it covers", async () => {
      await writeLines(["a needle, needle", "世界 needle"]);

      search("needle");

      // A wide character is one character in two cells.
      expect(drawn(MATCH)).toEqual(["0:10+6", "0:2+6", "1:5+6"]);
    });

    it("highlights a match across a wrap on both rows", async () => {
      await writeLines([`${"x".repeat(COLS - 3)}needle tail`]);

      search("needle");

      expect(drawn(MATCH)).toEqual([`0:${COLS - 3}+3`, "1:0+3"]);
    });

    it("highlights around the viewport only and marks the rest in the scrollbar", async () => {
      await writeLines(Array.from({ length: 100 }, (_, index) => `needle ${index}`));

      const result = search("needle");

      expect(result.matchCount).toBe(100);
      // Two screens above the visible one; below it there is nothing.
      const firstVisibleRow = terminal.buffer.active.viewportY;
      const highlightedRows = drawn(MATCH).map((cells) => Number(cells.split(":")[0]));
      expect(Math.min(...highlightedRows)).toBe(firstVisibleRow - 2 * ROWS);
      expect(highlightedRows).toHaveLength(2 * ROWS + ROWS - 1);
      expect(scrollbarMarks()).toBe(100);
    });

    it("follows the viewport when it is scrolled out of the highlighted part", async () => {
      await writeLines(Array.from({ length: 100 }, (_, index) => `needle ${index}`));
      search("needle");

      terminal.scrollLines(-50);

      const firstVisibleRow = terminal.buffer.active.viewportY;
      const highlightedRows = drawn(MATCH).map((cells) => Number(cells.split(":")[0]));
      expect(Math.min(...highlightedRows)).toBe(firstVisibleRow - 2 * ROWS);
      expect(Math.max(...highlightedRows)).toBe(firstVisibleRow + ROWS - 1 + 2 * ROWS);
    });

    it("thins the scrollbar marks out in a long scrollback", async () => {
      await writeLines(Array.from({ length: 900 }, (_, index) => `needle ${index}`));

      search("needle");

      expect(scrollbarMarks()).toBeLessThanOrEqual(300 + 3 * ROWS);
    });
  });

  describe("the active match", () => {
    it("draws it in its own colour, on top, without scrolling when it is on screen", async () => {
      await writeLines(["a needle, needle"]);
      search("needle");

      reveal(1, 10);

      expect(drawn(ACTIVE_MATCH)).toEqual(["0:10+6"]);
      expect(registerDecoration).toHaveBeenLastCalledWith(
        expect.objectContaining({ layer: "top" }),
      );
      expect(scrollLines).not.toHaveBeenCalled();
    });

    it("has only one active match at a time", async () => {
      await writeLines(["a needle, needle"]);
      search("needle");

      reveal(1, 10);
      reveal(1, 2);

      expect(drawn(ACTIVE_MATCH)).toEqual(["0:2+6"]);
    });

    it("scrolls a match that is not on screen to the middle", async () => {
      await writeLines(["needle", ...Array.from({ length: 50 }, (_, index) => `line ${index}`)]);
      search("needle");
      const firstVisibleRow = terminal.buffer.active.viewportY;

      reveal(1, 0);

      expect(scrollLines).toHaveBeenCalledTimes(1);
      expect(scrollLines).toHaveBeenCalledWith(0 - firstVisibleRow - Math.floor(ROWS / 2));
      expect(drawn(ACTIVE_MATCH)).toEqual(["0:0+6"]);
    });

    it("marks a match that is not on screen without scrolling when not asked to", async () => {
      await writeLines(["needle", ...Array.from({ length: 50 }, (_, index) => `line ${index}`)]);
      search("needle");

      reveal(1, 0, false);

      expect(scrollLines).not.toHaveBeenCalled();
      expect(drawn(ACTIVE_MATCH)).toEqual(["0:0+6"]);
    });

    it("ignores a match that is not there any more", async () => {
      await writeLines(["needle"]);
      search("needle");

      reveal(1, 3);
      reveal(40, 0);

      expect(drawn(ACTIVE_MATCH)).toEqual([]);
      expect(scrollLines).not.toHaveBeenCalled();
    });
  });

  describe("new output", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    it("searches again once the output pauses", async () => {
      await writeLines(["needle 1"]);
      search("needle");
      results.length = 0;

      await writeLines(["needle 2"]);
      vi.advanceTimersByTime(SEARCH_REFRESH_DELAY_MS - 1);
      expect(results).toEqual([]);

      await writeLines(["needle 3"]);
      vi.advanceTimersByTime(SEARCH_REFRESH_DELAY_MS - 1);
      expect(results).toEqual([]);

      vi.advanceTimersByTime(1);
      expect(results).toHaveLength(1);
      expect(results[0].lines.map((line) => line.lineNumber)).toEqual([3, 2, 1]);
      expect(drawn(MATCH)).toEqual(["0:0+6", "1:0+6", "2:0+6"]);
    });

    it("does not search again without a search, or after it was cleared", async () => {
      await writeLines(["needle 1"]);
      vi.advanceTimersByTime(SEARCH_REFRESH_DELAY_MS);
      search("needle");
      search("");
      results.length = 0;

      await writeLines(["needle 2"]);
      vi.advanceTimersByTime(SEARCH_REFRESH_DELAY_MS);

      expect(results).toEqual([]);
    });
  });

  it("takes the decorations away before their markers", async () => {
    // xterm finds a decoration by its marker's line; with the marker gone first it keeps it.
    await writeLines(["a needle, needle", "needle"]);
    const registerMarker = vi.spyOn(terminal, "registerMarker");
    search("needle");
    const disposed: string[] = [];
    for (const { value } of registerMarker.mock.results) {
      value.onDispose(() => disposed.push("marker"));
    }
    for (const { value } of registerDecoration.mock.results) {
      value?.onDispose(() => disposed.push("decoration"));
    }

    search("");

    expect(disposed).toEqual([...Array(3).fill("decoration"), ...Array(3).fill("marker")]);
  });

  it("takes its highlights away when it is disposed", async () => {
    await writeLines(["needle"]);
    search("needle");
    reveal(1, 0);

    handler.dispose();

    expect(drawn(MATCH)).toEqual([]);
    expect(drawn(ACTIVE_MATCH)).toEqual([]);
  });
});
