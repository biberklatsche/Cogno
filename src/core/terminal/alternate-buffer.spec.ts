import { Terminal } from "@xterm/xterm";
import { describe, expect, it } from "vitest";
import { fitAlternateBuffer } from "./alternate-buffer";

const ROWS = 10;

function write(terminal: Terminal, data: string): Promise<void> {
  return new Promise((resolve) => terminal.write(data, resolve));
}

function screenOf(terminal: Terminal): string[] {
  const { active } = terminal.buffer;
  return Array.from(
    { length: terminal.rows },
    (_, row) => active.getLine(active.viewportY + row)?.translateToString(true) ?? "",
  );
}

/** The terminal has two rows more while a program runs: its header is hidden. */
const FULL_SCREEN_ROWS = ROWS + 2;
/** A page as `less` paints it: a full screen of lines, then its prompt. */
const PAGE = [...Array.from({ length: FULL_SCREEN_ROWS - 1 }, (_, row) => `line ${row + 1}`), ":"];
const PAINT_PAGE = `\x1b[H${PAGE.join("\r\n")}`;

describe("the alternate buffer, in a real terminal", () => {
  it("shows a full-screen program in place also after the terminal got smaller in between", async () => {
    const terminal = new Terminal({ cols: 20, rows: ROWS, allowProposedApi: true });
    fitAlternateBuffer(terminal);

    await write(terminal, "\x1b[?1049h");
    terminal.resize(20, FULL_SCREEN_ROWS);
    await write(terminal, PAINT_PAGE);
    expect(screenOf(terminal)).toEqual(PAGE);
    await write(terminal, "\x1b[?1049l");
    terminal.resize(20, ROWS);

    // The second one paints before the terminal has grown again.
    await write(terminal, `\x1b[?1049h${PAINT_PAGE}`);

    expect(terminal.buffer.active.baseY).toBe(0);
    expect(screenOf(terminal)).toEqual(PAGE.slice(2));
    terminal.dispose();
  });
});
