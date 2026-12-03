import type { PtyChunkContract, PtyShellProfileContract } from "@cogno/platform";
import { Terminal } from "@xterm/xterm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IPty } from "../pty";
import { PtyHandler } from "./pty.handler";

const WIDE = 100;
const NARROW = 60;
const ROWS = 24;

/** A program that draws its box in place, over and over, in `WIDE` columns. */
function inPlace(steps: number): string {
  const box = (step: number) =>
    ["-".repeat(WIDE - 1), `step ${step} ${"x".repeat(WIDE - 12)}`, "-".repeat(WIDE - 1)].join(
      "\r\n",
    );
  let output = box(1);
  for (let step = 2; step <= steps; step++) {
    output += `\x1b[2K\x1b[1A\x1b[2K\x1b[1A\x1b[2K\r${box(step)}`;
  }
  return output;
}

function textOf(terminal: Terminal): string {
  const buffer = terminal.buffer.active;
  let text = "";
  for (let row = 0; row < buffer.length; row++) {
    text += `${buffer.getLine(row)?.translateToString(true)}\n`;
  }
  return text;
}

describe("a shell shown anew, in a real terminal", () => {
  let terminal: Terminal;
  let write: ReturnType<typeof vi.fn>;
  let ack: ReturnType<typeof vi.fn>;
  let onReplayed: ReturnType<typeof vi.fn<() => void>>;
  let hidden: boolean;
  let handler: PtyHandler;
  let receive: (chunk: PtyChunkContract) => void;

  beforeEach(async () => {
    terminal = new Terminal({ cols: NARROW, rows: ROWS, allowProposedApi: true });
    hidden = false;
    write = vi.fn();
    ack = vi.fn();
    onReplayed = vi.fn<() => void>(() => terminal.resize(NARROW, ROWS));
    const listens = () => ({ dispose: () => undefined });
    const pty = {
      attach: vi.fn(async (_id: string, onData: typeof receive) => {
        receive = onData;
      }),
      write,
      ack,
      onExit: listens,
      onTakenOver: listens,
      onHandedBack: listens,
      isLive: true,
    } as unknown as IPty;
    handler = new PtyHandler("t1", pty, {} as PtyShellProfileContract, {
      mode: "attach",
      listener: { onReplayed },
      isWindowHidden: () => hidden,
    });
    handler.registerTerminal(terminal);
    await Promise.resolve();
  });

  const bytes = (text: string) => new TextEncoder().encode(text);
  const replayed = (seq: number, text: string, cols: number, last: boolean) =>
    receive({ seq, data: bytes(text), replayed: { size: { cols, rows: ROWS }, last } });
  const parsed = () => new Promise<void>((resolve) => terminal.write("", resolve));

  it("shows what a program drew in place once, though the pane is narrower", async () => {
    replayed(0, inPlace(4), WIDE, true);
    await parsed();

    expect(terminal.cols).toBe(NARROW);
    expect(textOf(terminal).match(/step/g)).toHaveLength(1);
    expect(textOf(terminal)).toContain("step 4");
  });

  it("takes each piece in the size it was written for", async () => {
    replayed(0, inPlace(2), WIDE, false);
    replayed(1, "\r\nnarrow now", NARROW, false);
    replayed(2, "", WIDE, true);
    await parsed();

    expect(textOf(terminal).match(/step/g)).toHaveLength(1);
    expect(textOf(terminal)).toContain("narrow now");
  });

  it("answers nothing that was asked back then, and everything asked now", async () => {
    replayed(0, "\x1b[c\x1b[6n", WIDE, true);
    await parsed();
    expect(write).not.toHaveBeenCalled();

    receive({ seq: 1, data: bytes("\x1b[6n") });
    await parsed();
    expect(write).toHaveBeenCalledOnce();
  });

  it("has its own size before the host hears that the replay was taken in", async () => {
    replayed(0, "before", WIDE, true);
    expect(handler.isReplaying).toBe(true);
    await parsed();
    await Promise.resolve();

    expect(handler.isReplaying).toBe(false);
    expect(onReplayed.mock.invocationCallOrder[0]).toBeLessThan(ack.mock.invocationCallOrder[0]);
  });

  it("is not taken in before it is parsed, also in a hidden window", async () => {
    hidden = true;
    replayed(0, "before", WIDE, true);
    await Promise.resolve();
    expect(ack).not.toHaveBeenCalled();

    await parsed();
    await Promise.resolve();
    expect(ack).toHaveBeenCalledOnce();
  });

  it("is over with the first output of now, should the last piece be lost", async () => {
    replayed(0, "before", WIDE, false);
    receive({ seq: 2, data: bytes("now") });
    await parsed();

    expect(handler.isReplaying).toBe(false);
    expect(onReplayed).toHaveBeenCalledOnce();
  });
});
