import type { SearchAddon } from "@xterm/addon-search";
import type { Terminal } from "@xterm/xterm";
import type { MachineTerminal, TerminalSearch } from "./machine-terminal";

/**
 * Everything Cogno takes from xterm that is not in its public API. Another
 * version of xterm, or another implementation of its API, has to be checked
 * against this file and nothing else; `xterm-internals.spec.ts` fails when one
 * of these is gone.
 */

type TerminalCoreWithBuffers = {
  _core?: {
    buffers?: {
      alt?: { lines: { readonly length: number; maxLength: number } };
    };
  };
};

/**
 * Keeps the empty alternate buffer at the terminal's height. xterm 6.0.0 only
 * grows it while it is empty, and Cogno's terminals get smaller just then: the
 * header comes back once a full-screen program ended. In a buffer higher than
 * the terminal the next program's first page scrolls instead of replacing
 * lines, and shows rotated.
 */
export function fitAlternateBuffer(terminal: Terminal): void {
  terminal.onResize(({ rows }) => {
    const lines = (terminal as Terminal & TerminalCoreWithBuffers)._core?.buffers?.alt?.lines;
    if (lines?.length === 0) lines.maxLength = rows;
  });
}

type TerminalCoreWithCharSize = {
  _core?: {
    _renderService?: {
      _charSizeService?: CellSize;
    };
  };
};

interface CellSize {
  readonly width?: number;
  readonly height?: number;
}

/** The size of one cell in CSS pixels; nothing before the terminal was opened. */
export function cellSizeOf(terminal: MachineTerminal): CellSize | undefined {
  return (terminal as MachineTerminal & TerminalCoreWithCharSize)._core?._renderService
    ?._charSizeService;
}

type SearchAddonWithInternalOptions = SearchAddon & {
  findNext(
    term: string,
    searchOptions?: Parameters<SearchAddon["findNext"]>[1],
    internalSearchOptions?: { noScroll?: boolean },
  ): boolean;
};

/**
 * The search as the machine hands it out. `findNextInPlace` is the addon's
 * `findNext` with its undocumented `noScroll`: the match is selected, the
 * viewport stays where it is.
 */
export function searchOf(addon: SearchAddon): TerminalSearch {
  return {
    findNext: (term, options) => addon.findNext(term, options),
    findNextInPlace: (term, options) =>
      (addon as SearchAddonWithInternalOptions).findNext(term, options, { noScroll: true }),
    clearDecorations: () => addon.clearDecorations(),
  };
}
