import type { Terminal } from "@xterm/xterm";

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
