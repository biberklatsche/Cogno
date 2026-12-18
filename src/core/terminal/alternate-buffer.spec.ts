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

/** A page as `less` paints it: a full screen of lines, then its prompt. */
function page(rows: number): string[] {
  return [...Array.from({ length: rows - 1 }, (_, row) => `line ${row + 1}`), ":"];
}

describe("the alternate buffer, in a real terminal", () => {
  it("shows a full-screen program in place also after the terminal got smaller in between", async () => {
    const terminal = new Terminal({ cols: 20, rows: ROWS, allowProposedApi: true });
    fitAlternateBuffer(terminal);

    // The terminal has two rows more while a program runs: its header is hidden.
    await write(terminal, "\x1b[?1049h");
    terminal.resize(20, ROWS + 2);
    await write(terminal, `\x1b[H${page(ROWS + 2).join("\r\n")}`);
    expect(screenOf(terminal)).toEqual(page(ROWS + 2));
    await write(terminal, "\x1b[?1049l");
    terminal.resize(20, ROWS);

    // The second one paints before the terminal has grown again.
    await write(terminal, `\x1b[?1049h\x1b[H${page(ROWS + 2).join("\r\n")}`);

    expect(terminal.buffer.active.baseY).toBe(0);
    expect(screenOf(terminal)).toEqual(page(ROWS + 2).slice(2));
    terminal.dispose();
  });
});
