import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HostError } from "./host-error";
import {
  PTY_CHUNK_GAP_TIMEOUT_MS,
  type PtyChunkContract,
  PtyDataChannel,
  type PtyOutputListenerContract,
  PtyTransport,
} from "./pty";

type RawMessage = { message: ArrayBuffer; index: number } | { end: true; index: number };

const registry = vi.hoisted(() => ({
  callbacks: new Map<number, (message: unknown) => void>(),
  nextId: 1,
}));

vi.mock("@tauri-apps/api/core", () => ({
  SERIALIZE_TO_IPC_FN: "__TAURI_TO_IPC_KEY__",
  invoke: vi.fn(),
  transformCallback: (callback: (message: unknown) => void) => {
    const id = registry.nextId++;
    registry.callbacks.set(id, callback);
    return id;
  },
}));

const thisWindow = vi.hoisted(() => ({ listen: vi.fn() }));

vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => thisWindow,
}));

/** Frames a chunk the way the app does: u32 LE seq, its kind (live) and the payload. */
function frame(seq: number, text: string): ArrayBuffer {
  const payload = new TextEncoder().encode(text);
  const buffer = new ArrayBuffer(5 + payload.byteLength);
  new DataView(buffer).setUint32(0, seq, true);
  new Uint8Array(buffer, 5).set(payload);
  return buffer;
}

describe("PtyDataChannel", () => {
  const unregisterCallback = vi.fn();
  let channel: PtyDataChannel;
  let received: PtyChunkContract[];
  let gaps: [number, number][];

  function deliver(message: RawMessage) {
    registry.callbacks.get(channel.id)!(message);
  }

  function texts(): string[] {
    return received.map((chunk) => new TextDecoder().decode(chunk.data));
  }

  beforeEach(() => {
    vi.useFakeTimers();
    (window as any).__TAURI_INTERNALS__ = { unregisterCallback };
    unregisterCallback.mockClear();
    received = [];
    gaps = [];
    channel = new PtyDataChannel();
    channel.onmessage = (chunk) => received.push(chunk);
    channel.onGap = (from, to) => gaps.push([from, to]);
  });

  afterEach(() => {
    vi.useRealTimers();
    delete (window as any).__TAURI_INTERNALS__;
  });

  it("should serialize as a tauri channel reference", () => {
    expect(JSON.stringify({ onData: channel })).toBe(`{"onData":"__CHANNEL__:${channel.id}"}`);
  });

  it("should deliver chunks in sequence order with the header stripped", () => {
    deliver({ message: frame(0, "a"), index: 0 });
    deliver({ message: frame(1, "b"), index: 1 });
    expect(texts()).toEqual(["a", "b"]);
    expect(received.map((chunk) => chunk.seq)).toEqual([0, 1]);
  });

  it("reads the size of a chunk that is played back, and whether it is the last", () => {
    // As `hosts/webview.rs` frames it: 300 columns, 24 rows.
    const chunk = (seq: number, kind: number) =>
      new Uint8Array([seq, 0, 0, 0, kind, 44, 1, 24, 0, 104, 105]).buffer;
    deliver({ message: chunk(0, 1), index: 0 });
    deliver({ message: chunk(1, 2), index: 1 });
    // Cut short inside what it says of itself.
    deliver({ message: new Uint8Array([2, 0, 0, 0, 1, 44]).buffer, index: 2 });

    const size = { cols: 300, rows: 24 };
    expect(received.map((chunk) => chunk.replayed)).toEqual([
      { size, last: false },
      { size, last: true },
    ]);
    expect(new TextDecoder().decode(received[0].data)).toBe("hi");
  });

  it("should hold back chunks that arrive ahead of a missing one", () => {
    deliver({ message: frame(1, "b"), index: 1 });
    deliver({ message: frame(2, "c"), index: 2 });
    expect(texts()).toEqual([]);

    deliver({ message: frame(0, "a"), index: 0 });
    expect(texts()).toEqual(["a", "b", "c"]);
    expect(gaps).toEqual([]);
  });

  it("should give up a chunk that stays missing and continue after the gap", () => {
    deliver({ message: frame(0, "a"), index: 0 });
    deliver({ message: frame(2, "c"), index: 2 });
    deliver({ message: frame(3, "d"), index: 3 });
    vi.advanceTimersByTime(PTY_CHUNK_GAP_TIMEOUT_MS - 1);
    expect(texts()).toEqual(["a"]);

    vi.advanceTimersByTime(1);
    expect(texts()).toEqual(["a", "c", "d"]);
    expect(gaps).toEqual([[1, 2]]);

    // The lost chunk turning up late is ignored; the stream goes on.
    deliver({ message: frame(1, "b"), index: 1 });
    deliver({ message: frame(4, "e"), index: 4 });
    expect(texts()).toEqual(["a", "c", "d", "e"]);
  });

  it("should carry the sequence counter through a u32 wraparound without dropping chunks", () => {
    // Fast-forward to just before the wraparound point instead of actually
    // delivering 4 billion chunks.
    (channel as any)._nextSeq = 0xfffffffe;

    deliver({ message: frame(0xfffffffe, "a"), index: 0 });
    deliver({ message: frame(0xffffffff, "b"), index: 1 });
    deliver({ message: frame(0, "c"), index: 2 }); // wrapped back to 0
    deliver({ message: frame(1, "d"), index: 3 });

    // With plain numeric comparison, seq 0 looks "before" _nextSeq (which
    // was near 0xffffffff) and gets silently dropped as a late arrival,
    // freezing the stream forever from this point on.
    expect(texts()).toEqual(["a", "b", "c", "d"]);
    expect(received.map((chunk) => chunk.seq)).toEqual([0xfffffffe, 0xffffffff, 0, 1]);
  });

  it("should pick the wraparound-correct oldest pending chunk on a gap, not just the numerically smallest", () => {
    (channel as any)._nextSeq = 0xfffffffe;
    deliver({ message: frame(0xffffffff, "b"), index: 0 }); // 1 step away
    deliver({ message: frame(5, "z"), index: 1 }); // wrapped, much further away
    // seq 0xfffffffe itself never arrives: Math.min would wrongly pick the
    // numerically smaller 5 (circular distance 7) over the actually nearest
    // pending chunk, 0xffffffff (circular distance 1).
    vi.advanceTimersByTime(PTY_CHUNK_GAP_TIMEOUT_MS);

    expect(gaps).toEqual([[0xfffffffe, 0xffffffff]]);
    expect(texts()).toEqual(["b"]);
  });

  it("should not start the gap timer while nothing is pending", () => {
    deliver({ message: frame(0, "a"), index: 0 });
    vi.advanceTimersByTime(PTY_CHUNK_GAP_TIMEOUT_MS * 2);
    expect(gaps).toEqual([]);
  });

  it("should stop delivering and unregister the callback on close", () => {
    channel.close();
    expect(unregisterCallback).toHaveBeenCalledWith(channel.id);

    deliver({ message: frame(0, "a"), index: 0 });
    expect(texts()).toEqual([]);

    channel.close(); // idempotent
    expect(unregisterCallback).toHaveBeenCalledOnce();
  });

  it("should close itself when the backend ends the channel", () => {
    deliver({ end: true, index: 0 });
    expect(unregisterCallback).toHaveBeenCalledWith(channel.id);
  });

  it("should drop pending chunks and the gap timer on close", () => {
    deliver({ message: frame(1, "b"), index: 1 });
    channel.close();
    vi.advanceTimersByTime(PTY_CHUNK_GAP_TIMEOUT_MS * 2);
    expect(gaps).toEqual([]);
    expect(texts()).toEqual([]);
  });
});

describe("PtyTransport", () => {
  const unregisterCallback = vi.fn();
  let transport: PtyTransport;
  let output: PtyOutputListenerContract;

  beforeEach(() => {
    (window as any).__TAURI_INTERNALS__ = { unregisterCallback };
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockResolvedValue({ shellProcessId: 4711 });
    transport = new PtyTransport();
    output = { onChunk: vi.fn(), onChunksLost: vi.fn() };
  });

  afterEach(() => {
    delete (window as any).__TAURI_INTERNALS__;
  });

  function spawn() {
    return transport.spawn(
      {
        terminalId: "t1",
        size: { cols: 80, rows: 24 },
        profile: {
          shell_type: "Bash",
          inject_cogno_cli: true,
          enable_shell_integration: true,
          load_user_rc: true,
        },
        integrationVersion: "1.3.0",
      },
      output,
    );
  }

  it("should invoke pty_spawn with the backend option names and a channel wired to the listener", async () => {
    const handle = spawn();
    const [command, args] = vi.mocked(invoke).mock.calls[0] as [string, any];
    expect(command).toBe("pty_spawn");
    expect(args.options).toEqual({
      terminal_id: "t1",
      size: { cols: 80, rows: 24 },
      profile: expect.objectContaining({ shell_type: "Bash" }),
      integration_version: "1.3.0",
    });
    const channel: PtyDataChannel = args.onData;
    registry.callbacks.get(channel.id)!({ message: frame(0, "hi"), index: 0 });
    expect(output.onChunk).toHaveBeenCalledWith(expect.objectContaining({ seq: 0 }));

    await expect(handle.ready).resolves.toEqual({ shellProcessId: 4711 });
  });

  it("tells failures apart by their code, never by their text", async () => {
    vi.mocked(invoke).mockRejectedValueOnce({ code: "shellAlreadyRuns", message: "runs" });
    const refused = spawn().ready;
    await expect(refused).rejects.toBeInstanceOf(HostError);
    await expect(refused).rejects.toMatchObject({ code: "shellAlreadyRuns" });

    vi.mocked(invoke).mockRejectedValueOnce({ code: "spawnFailed", message: "No such shell" });
    const failed = spawn().ready;
    await expect(failed).rejects.toMatchObject({ code: "spawnFailed", message: "No such shell" });
  });

  it("should close the channel through the spawn handle", () => {
    const handle = spawn();
    const channel: PtyDataChannel = (vi.mocked(invoke).mock.calls[0] as any)[1].onData;
    // Acks name the channel the output came through.
    expect(handle.channel).toBe(channel.id);
    handle.closeOutput();
    expect(unregisterCallback).toHaveBeenCalledWith(channel.id);
  });

  it("should map the remaining commands one to one", async () => {
    await transport.ack("t1", 3, 7);
    await transport.write("t1", "ls");
    await transport.resize("t1", { cols: 100, rows: 30 });
    await transport.paneClosed("t1");
    await transport.executeLineEditorAction("t1", "clearLine", { start: 0 });
    expect(vi.mocked(invoke).mock.calls).toEqual([
      ["pty_ack", { terminalId: "t1", channel: 3, seq: 7 }],
      ["pty_write", { terminalId: "t1", data: "ls" }],
      ["pty_resize", { terminalId: "t1", size: { cols: 100, rows: 30 } }],
      ["pty_pane_closed", { host: null, terminalId: "t1" }],
      [
        "pty_execute_line_editor_action",
        { terminalId: "t1", action: "clearLine", payloadJson: JSON.stringify({ start: 0 }) },
      ],
    ]);
  });

  describe("what the backend says about a terminal", () => {
    type Handler = (event: { payload: unknown }) => void;

    beforeEach(() => {
      thisWindow.listen.mockReset().mockResolvedValue(() => undefined);
    });

    // Another window of this app can show the same terminal, having taken
    // it over: each hears only what is said to itself.
    it("hears only this window's end of a shell", async () => {
      const ended = vi.fn();

      await transport.onExit("t1", ended);

      const [event, handler] = thisWindow.listen.mock.calls[0] as [string, Handler];
      expect(event).toBe("pty-exit:t1");
      handler({ payload: { reason: { kind: "exited", code: 3 } } });
      expect(ended).toHaveBeenCalledWith({ reason: { kind: "exited", code: 3 } });
    });

    it("hears only this window's shell coming free again", async () => {
      const handedBack = vi.fn();

      await transport.onHandedBack("t1", handedBack);

      const [event, handler] = thisWindow.listen.mock.calls[0] as [string, Handler];
      expect(event).toBe("pty-handed-back:t1");
      handler({ payload: null });
      expect(handedBack).toHaveBeenCalledOnce();
    });

    it("hears only this window's loss of a shell, and who shows it now", async () => {
      const takenOver = vi.fn();

      await transport.onTakenOver("t1", takenOver);

      const [event, handler] = thisWindow.listen.mock.calls[0] as [string, Handler];
      expect(event).toBe("pty-taken-over:t1");
      handler({ payload: { by: "lars-laptop" } });
      handler({ payload: { by: null } });
      expect(takenOver.mock.calls).toEqual([["lars-laptop"], [undefined]]);
    });
  });
});
