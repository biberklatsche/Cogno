import type { TerminalSearchResultContract } from "@cogno/shared/domain";
import { describe, expect, it } from "vitest";
import {
  initialTerminalSearchState,
  isAnswerToCurrentSearch,
  matchesOf,
  type TerminalSearchState,
} from "./terminal-search-state";

const state: TerminalSearchState = {
  ...initialTerminalSearchState,
  activeTerminalId: "terminal-1",
  query: " needle ",
  caseSensitive: true,
  beginBufferLine: 10,
  endBufferLine: 20,
};

const answer: TerminalSearchResultContract = {
  terminalId: "terminal-1",
  query: "needle",
  caseSensitive: true,
  regularExpression: false,
  beginBufferLine: 10,
  endBufferLine: 20,
  matchCount: 0,
  hasMore: false,
  lines: [],
};

describe("isAnswerToCurrentSearch", () => {
  it("accepts an answer that echoes the terminal, the trimmed query, the options and the block", () => {
    expect(isAnswerToCurrentSearch(state, answer)).toBe(true);
  });

  it.each<[string, Partial<TerminalSearchResultContract>]>([
    ["terminal", { terminalId: "terminal-2" }],
    ["query", { query: "needl" }],
    ["untrimmed query", { query: " needle " }],
    ["case sensitivity", { caseSensitive: false }],
    ["regular expression mode", { regularExpression: true }],
    ["block start", { beginBufferLine: undefined }],
    ["block end", { endBufferLine: 21 }],
  ])("rejects an answer with another %s", (_name, staleFields) => {
    expect(isAnswerToCurrentSearch(state, { ...answer, ...staleFields })).toBe(false);
  });

  it("rejects every answer while no terminal is being searched", () => {
    expect(isAnswerToCurrentSearch(initialTerminalSearchState, { ...answer, query: "" })).toBe(
      false,
    );
  });
});

describe("matchesOf", () => {
  it("lists the matches from the newest to the oldest, within a line from right to left", () => {
    const matches = matchesOf([
      {
        lineNumber: 42,
        lineText: "a needle, needle",
        matches: [
          { startIndex: 2, endIndex: 8 },
          { startIndex: 10, endIndex: 16 },
        ],
      },
      { lineNumber: 7, lineText: "needle", matches: [{ startIndex: 0, endIndex: 6 }] },
    ]);

    expect(matches).toEqual([
      { id: "10:42:a needle, needle", lineNumber: 42, matchStartIndex: 10 },
      { id: "2:42:a needle, needle", lineNumber: 42, matchStartIndex: 2 },
      { id: "0:7:needle", lineNumber: 7, matchStartIndex: 0 },
    ]);
  });
});
