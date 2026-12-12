import { HostError, type PtyChunkContract } from "@cogno/platform";
import { Terminal } from "@xterm/xterm";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { IPty } from "./pty";
import { ReadAlong, type ReadAlongListener } from "./read-along";
import type { IRenderer } from "./renderer";

const bytes = (text: string) => new TextEncoder().encode(text);

/** Lets xterm parse what was written. */
const parsed = (terminal: Terminal) => new Promise<void>((resolve) => terminal.write("", resolve));

function firstLine(terminal: Terminal): string {
  return terminal.buffer.active.getLine(0)?.translateToString(true) ?? "";
}

describe("ReadAlong", () => {
  let terminal: Terminal;
  let pty: IPty;
  let receive: (chunk: PtyChunkContract) => void;
  let readAlongEnded: () => void;
  let readAlongStopped: () => void;
  let listener: ReadAlongListener;
  let renderer: IRenderer;
  let readAlong: ReadAlong;

  beforeEach(() => {
    terminal = new Terminal({ cols: 80, rows: 24, allowProposedApi: true });
    pty = {
      readAlong: vi.fn(async (onData: typeof receive) => {
        receive = onData;
      }),
      ackReadAlong: vi.fn(),
      stopReadingAlong: vi.fn(),
      onReadAlongEnded: vi.fn((ended: () => void) => {
        readAlongEnded = ended;
        return { dispose: vi.fn() };
      }),
      onReadAlongStopped: vi.fn((stopped: () => void) => {
        readAlongStopped = stopped;
        return { dispose: vi.fn() };
      }),
      write: vi.fn(),
      resize: vi.fn(),
    } as unknown as IPty;
    renderer = {
      terminal,
      open: vi.fn(),
      setVisible: vi.fn(),
      setOptions: vi.fn(),
      dispose: vi.fn(),
    } as unknown as IRenderer;
    listener = { onFailed: vi.fn(), onStopped: vi.fn() };
    readAlong = new ReadAlong(pty, renderer, listener, () => false);
    readAlong.open(document.createElement("div"), false);
  });

  it("shows what was kept and what comes, and acknowledges it", async () => {
    receive({
      seq: 0,
      data: bytes("kept"),
      replayed: { size: { cols: 80, rows: 24 }, last: true },
    });
    receive({ seq: 1, data: bytes(" and new") });
    await parsed(terminal);
    await Promise.resolve();

    expect(firstLine(terminal)).toBe("kept and new");
    expect(pty.ackReadAlong).toHaveBeenLastCalledWith(1);
  });

  it("takes the other Cogno's size, larger or smaller than its pane, and sizes nothing", async () => {
    receive({ seq: 0, data: bytes(""), replayed: { size: { cols: 140, rows: 40 }, last: true } });
    await parsed(terminal);
    expect([terminal.cols, terminal.rows]).toEqual([140, 40]);

    receive({ seq: 1, data: new Uint8Array(), resized: { cols: 60, rows: 12 } });
    await parsed(terminal);

    expect([terminal.cols, terminal.rows]).toEqual([60, 12]);
    expect(pty.resize).not.toHaveBeenCalled();
  });

  it("types nothing", async () => {
    terminal.input("ls\r");

    expect(pty.write).not.toHaveBeenCalled();
  });

  it("reads along again from what was kept when it fell behind", async () => {
    receive({ seq: 0, data: bytes("old") });
    await parsed(terminal);

    readAlongEnded();
    await vi.waitFor(() => expect(pty.readAlong).toHaveBeenCalledTimes(2));
    receive({
      seq: 0,
      data: bytes("kept"),
      replayed: { size: { cols: 80, rows: 24 }, last: true },
    });
    await parsed(terminal);

    expect(firstLine(terminal)).toBe("kept");
  });

  it("shows nothing of what it fell behind on once it reads along again", async () => {
    receive({ seq: 0, data: bytes("old") });

    readAlongEnded();
    await vi.waitFor(() => expect(pty.readAlong).toHaveBeenCalledTimes(2));
    receive({
      seq: 0,
      data: bytes("kept"),
      replayed: { size: { cols: 80, rows: 24 }, last: true },
    });
    await parsed(terminal);

    expect(firstLine(terminal)).toBe("kept");
  });

  it("stays reading along when the connection ended, and reports nothing", async () => {
    vi.mocked(pty.readAlong).mockRejectedValueOnce(new HostError("notConnected", "gone"));

    readAlongEnded();
    await vi.waitFor(() => expect(pty.readAlong).toHaveBeenCalledTimes(2));
    await Promise.resolve();

    expect(listener.onFailed).not.toHaveBeenCalled();
  });

  it("keeps what it showed when reading along again fails, instead of an empty screen", async () => {
    receive({ seq: 0, data: bytes("old") });
    await parsed(terminal);
    vi.mocked(pty.readAlong).mockRejectedValueOnce(new HostError("sessionNotFound", "ended"));

    readAlongEnded();
    await vi.waitFor(() => expect(pty.readAlong).toHaveBeenCalledTimes(2));
    await parsed(terminal);

    expect(firstLine(terminal)).toBe("old");
  });

  it("starts not again when it was stopped while it fell behind, and says so", async () => {
    vi.mocked(pty.readAlong).mockRejectedValueOnce(new HostError("readAlongStopped", "stopped"));

    readAlongEnded();
    await vi.waitFor(() => expect(listener.onStopped).toHaveBeenCalledOnce());

    expect(listener.onFailed).not.toHaveBeenCalled();
  });

  it("stops reading along and lets its terminal go when it is closed", () => {
    readAlong.dispose();
    readAlongEnded();

    expect(pty.stopReadingAlong).toHaveBeenCalled();
    expect(renderer.dispose).toHaveBeenCalled();
    expect(pty.readAlong).toHaveBeenCalledOnce();
  });

  it("starts not again when whoever shows the shell stopped it, and says so", () => {
    vi.mocked(pty.readAlong).mockClear();

    readAlongStopped();

    expect(listener.onStopped).toHaveBeenCalledTimes(1);
    expect(pty.readAlong).not.toHaveBeenCalled();
  });
});
