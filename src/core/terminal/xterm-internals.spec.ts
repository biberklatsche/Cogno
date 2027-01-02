import { SearchAddon } from "@xterm/addon-search";
import { Terminal } from "@xterm/xterm";
import { describe, expect, it, vi } from "vitest";
import { cellSizeOf, fitAlternateBuffer, searchOf } from "./xterm-internals";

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

describe("the cell size, in a real terminal", () => {
  it("is not there before the terminal was opened", () => {
    const terminal = new Terminal({ cols: 20, rows: ROWS, allowProposedApi: true });

    expect(cellSizeOf(terminal)).toBeUndefined();
    terminal.dispose();
  });

  it("is read from the opened terminal", () => {
    const terminal = new Terminal({ cols: 20, rows: ROWS, allowProposedApi: true });
    const host = document.createElement("div");
    document.body.appendChild(host);
    terminal.open(host);

    // Fails when xterm moves the field: the size would be 0 from then on.
    expect(cellSizeOf(terminal)).toEqual(
      expect.objectContaining({ width: expect.any(Number), height: expect.any(Number) }),
    );
    terminal.dispose();
    host.remove();
  });
});

describe("the search, in a real terminal", () => {
  async function searchable() {
    const terminal = new Terminal({ cols: 20, rows: ROWS, allowProposedApi: true });
    const addon = new SearchAddon();
    terminal.loadAddon(addon);
    // The addon selects its match, and a terminal has a selection only once opened.
    const host = document.createElement("div");
    document.body.appendChild(host);
    terminal.open(host);
    const lines = Array.from({ length: ROWS * 3 }, (_, row) => `line ${row + 1}`);
    await write(terminal, `needle\r\n${lines.join("\r\n")}`);
    return { terminal, search: searchOf(addon), scrollLines: vi.spyOn(terminal, "scrollLines") };
  }

  it("selects a match above the viewport and stays where it is", async () => {
    const { terminal, search, scrollLines } = await searchable();
    expect(terminal.buffer.active.viewportY).toBeGreaterThan(0);

    expect(search.findNextInPlace("needle")).toBe(true);

    expect(terminal.getSelection()).toBe("needle");
    // Fails when the addon drops `noScroll`: revealing a match would scroll once per match.
    expect(scrollLines).not.toHaveBeenCalled();
    terminal.dispose();
  });

  it("scrolls to the match otherwise", async () => {
    const { terminal, search, scrollLines } = await searchable();

    expect(search.findNext("needle")).toBe(true);

    expect(scrollLines).toHaveBeenCalledTimes(1);
    terminal.dispose();
  });
});
