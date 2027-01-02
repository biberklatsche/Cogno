import type { IPty } from "@cogno/core/terminal/pty";
import {
  HostError,
  type PtyShellProfileContract,
  type TerminalExitContract,
} from "@cogno/platform";
import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import { TauriMockFactory } from "../../../__test__/mocks/tauri-mock.factory";
import { TerminalMockFactory } from "../../../__test__/mocks/terminal-mock.factory";
import type { MachineTerminal } from "../machine-terminal";
import { HIDDEN_UNPARSED_BUDGET_BYTES, PtyHandler } from "./pty.handler";

function chunk(seq: number, payload: string | number): { seq: number; data: Uint8Array } {
  const data =
    typeof payload === "string" ? new TextEncoder().encode(payload) : new Uint8Array(payload);
  return { seq, data };
}

/** Lets the coalesced ack microtask run. */
async function flushMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
}

describe("PtyHandler", () => {
  let handler: PtyHandler;
  let mockTerminal: MachineTerminal;
  let listener: {
    onExited: Mock<(reason: TerminalExitContract) => void>;
    onOutput: Mock<() => void>;
  };
  let mockPty: IPty;
  let windowHidden = false;
  const terminalId = "test-terminal-id";
  const shellConfig: PtyShellProfileContract = {
    path: "bash",
    shell_type: "Bash",
    inject_cogno_cli: false,
    enable_shell_integration: false,
    load_user_rc: true,
  };

  beforeEach(() => {
    listener = {
      onExited: vi.fn<(reason: TerminalExitContract) => void>(),
      onOutput: vi.fn<() => void>(),
    };
    windowHidden = false;
    mockPty = {
      spawn: vi.fn().mockResolvedValue(undefined),
      write: vi.fn(),
      onExit: vi.fn().mockReturnValue({ dispose: vi.fn() }),
      onTakenOver: vi.fn().mockReturnValue({ dispose: vi.fn() }),
      onHandedBack: vi.fn().mockReturnValue({ dispose: vi.fn() }),
      attach: vi.fn().mockResolvedValue(TauriMockFactory.createSessionInfo()),
      resize: vi.fn().mockResolvedValue(undefined),
      ack: vi.fn(),
      isLive: true,
    } as unknown as IPty;

    handler = new PtyHandler(terminalId, mockPty, shellConfig, {
      mode: "spawn",
      listener,
      isWindowHidden: () => windowHidden,
    });
    mockTerminal = TerminalMockFactory.createTerminal({ cols: 80, rows: 24 });
  });

  /** The chunk listener the handler passed to `IPty.spawn`. */
  function ptyDataCallback() {
    return vi.mocked(mockPty.spawn).mock.calls[0][3];
  }

  describe("registration", () => {
    it("should spawn PTY and register data handlers", async () => {
      handler.registerTerminal(mockTerminal);

      // Wait for async spawn
      await vi.waitFor(() => {
        expect(mockPty.spawn).toHaveBeenCalledWith(
          terminalId,
          shellConfig,
          { cols: 80, rows: 24 },
          expect.any(Function),
        );
      });

      expect(mockTerminal.onData).toHaveBeenCalled();
      expect(mockPty.onExit).toHaveBeenCalled();
    });
  });

  describe("data flow", () => {
    it("should write terminal data to PTY", async () => {
      handler.registerTerminal(mockTerminal);
      await vi.waitFor(() => expect(mockTerminal.onData).toHaveBeenCalled());

      const onDataCallback = vi.mocked(mockTerminal.onData).mock.calls[0][0];
      onDataCallback("user input");

      expect(mockPty.write).toHaveBeenCalledWith("user input");
    });

    it("should write PTY data to terminal in order", async () => {
      const writeSpy = vi.spyOn(mockTerminal, "write");

      handler.registerTerminal(mockTerminal);
      await vi.waitFor(() => expect(mockPty.spawn).toHaveBeenCalled());

      const onPtyDataCallback = ptyDataCallback();

      const chunk1 = chunk(0, "pty output 1");
      onPtyDataCallback(chunk1);
      expect(writeSpy).toHaveBeenCalledOnce();
      expect(writeSpy.mock.calls[0][0]).toBe(chunk1.data);

      const chunk2 = chunk(1, "pty output 2");
      onPtyDataCallback(chunk2);
      expect(writeSpy).toHaveBeenCalledTimes(2);
      expect(writeSpy.mock.calls[1][0]).toBe(chunk2.data);
    });
  });

  describe("flow control", () => {
    async function registerAndGetDataCallback() {
      handler.registerTerminal(mockTerminal);
      await vi.waitFor(() => expect(mockPty.spawn).toHaveBeenCalled());
      return ptyDataCallback();
    }

    /** Runs the write callback (xterm "parsed" signal) for the n-th terminal.write call. */
    function completeWrite(index: number) {
      const callback = vi.mocked(mockTerminal.write).mock.calls[index][1] as () => void;
      callback();
    }

    it("should ack the newest parsed sequence number, never unparsed chunks", async () => {
      const onPtyData = await registerAndGetDataCallback();
      onPtyData(chunk(0, 100));
      onPtyData(chunk(1, 100));
      onPtyData(chunk(2, 100));
      await flushMicrotasks();
      expect(mockPty.ack).not.toHaveBeenCalled();

      completeWrite(0);
      await flushMicrotasks();
      expect(vi.mocked(mockPty.ack).mock.calls).toEqual([[0]]);

      completeWrite(1);
      completeWrite(2);
      await flushMicrotasks();
      expect(vi.mocked(mockPty.ack).mock.calls).toEqual([[0], [2]]);
    });

    it("acks the new shell's output after a restart, whatever is parsed of the old one's late", async () => {
      const ofOldShell = await registerAndGetDataCallback();
      ofOldShell(chunk(5000, 100));

      handler.restart("spawn");
      await vi.waitFor(() => expect(mockPty.spawn).toHaveBeenCalledTimes(2));
      const ofNewShell = vi.mocked(mockPty.spawn).mock.calls[1][3];
      // xterm gets to the old shell's backlog only now.
      completeWrite(0);
      ofNewShell(chunk(0, 100));
      completeWrite(1);
      await flushMicrotasks();

      expect(vi.mocked(mockPty.ack).mock.calls).toEqual([[0]]);
    });

    it("should coalesce the acks of chunks parsed in one slice into a single ack", async () => {
      const onPtyData = await registerAndGetDataCallback();
      onPtyData(chunk(0, 10));
      onPtyData(chunk(1, 10));
      onPtyData(chunk(2, 10));
      completeWrite(0);
      completeWrite(1);
      completeWrite(2);
      expect(mockPty.ack).not.toHaveBeenCalled(); // not before the microtask
      await flushMicrotasks();
      expect(vi.mocked(mockPty.ack).mock.calls).toEqual([[2]]);
    });

    it("should not repeat an ack when nothing new was parsed", async () => {
      const onPtyData = await registerAndGetDataCallback();
      onPtyData(chunk(0, 10));
      completeWrite(0);
      await flushMicrotasks();
      completeWrite(0); // duplicate parse signal
      await flushMicrotasks();
      expect(vi.mocked(mockPty.ack).mock.calls).toEqual([[0]]);
    });

    it("should stop acking after dispose", async () => {
      const onPtyData = await registerAndGetDataCallback();
      onPtyData(chunk(0, 10));
      handler.dispose();
      completeWrite(0);
      await flushMicrotasks();
      expect(mockPty.ack).not.toHaveBeenCalled();
    });

    it("should ack on receipt while the window is hidden, within the unparsed budget", async () => {
      const onPtyData = await registerAndGetDataCallback();
      windowHidden = true;

      onPtyData(chunk(0, HIDDEN_UNPARSED_BUDGET_BYTES / 2));
      onPtyData(chunk(1, HIDDEN_UNPARSED_BUDGET_BYTES / 2));
      await flushMicrotasks();
      // Both fit into the budget: acked although xterm parsed nothing yet.
      expect(vi.mocked(mockPty.ack).mock.calls).toEqual([[1]]);

      onPtyData(chunk(2, 1));
      await flushMicrotasks();
      // Budget exhausted: chunk 2 waits for the parse like in the visible case.
      expect(vi.mocked(mockPty.ack).mock.calls).toEqual([[1]]);

      completeWrite(0);
      completeWrite(1);
      completeWrite(2);
      await flushMicrotasks();
      expect(vi.mocked(mockPty.ack).mock.calls).toEqual([[1], [2]]);
    });

    it("should ack only parsed chunks while the window is visible", async () => {
      const onPtyData = await registerAndGetDataCallback();
      onPtyData(chunk(0, 10));
      await flushMicrotasks();
      expect(mockPty.ack).not.toHaveBeenCalled();
    });
  });

  describe("exit handling", () => {
    it("reports the exit when the PTY ends", async () => {
      handler.registerTerminal(mockTerminal);
      await vi.waitFor(() => expect(mockPty.onExit).toHaveBeenCalled());

      const onExitCallback = vi.mocked(mockPty.onExit).mock.calls[0][0];
      onExitCallback({ reason: { kind: "exited", code: 0 } });

      expect(listener.onExited).toHaveBeenCalledWith({ kind: "exited", code: 0 });
    });

    it("reports the exit when PowerShell ends abnormally", async () => {
      const powerPtyShellProfileContract: PtyShellProfileContract = {
        path: "powershell.exe",
        shell_type: "PowerShell",
        inject_cogno_cli: false,
        enable_shell_integration: false,
        load_user_rc: true,
      };
      handler = new PtyHandler(terminalId, mockPty, powerPtyShellProfileContract, {
        mode: "spawn",
        listener,
      });

      handler.registerTerminal(mockTerminal);
      await vi.waitFor(() => expect(mockPty.onExit).toHaveBeenCalled());

      const onExitCallback = vi.mocked(mockPty.onExit).mock.calls[0][0];
      onExitCallback({ reason: { kind: "exited", code: -2146232797 } });

      expect(listener.onExited).toHaveBeenCalled();
      expect(mockPty.spawn).toHaveBeenCalledTimes(1);
    });
  });

  describe("Lifecycle", () => {
    it("should dispose all registered handlers", async () => {
      const terminalDataDispose = vi.fn();
      const ptyExitDispose = vi.fn();

      vi.mocked(mockTerminal.onData).mockReturnValue({ dispose: terminalDataDispose });
      vi.mocked(mockPty.onExit).mockReturnValue({ dispose: ptyExitDispose });

      handler.registerTerminal(mockTerminal);
      await vi.waitFor(() => expect(mockPty.onExit).toHaveBeenCalled());

      handler.dispose();

      expect(terminalDataDispose).toHaveBeenCalled();
      expect(ptyExitDispose).toHaveBeenCalled();
    });
  });

  describe("a shell that already runs", () => {
    let onSpawned: ReturnType<typeof vi.fn<() => void>>;
    let onFailed: ReturnType<typeof vi.fn<(error: unknown) => void>>;

    beforeEach(() => {
      onSpawned = vi.fn<() => void>();
      onFailed = vi.fn<(error: unknown) => void>();
      handler = new PtyHandler(terminalId, mockPty, shellConfig, {
        mode: "attach",
        listener: { ...listener, onSpawned, onFailed },
        isWindowHidden: () => windowHidden,
      });
    });

    it("is attached to instead of started, and its output is written like any other", async () => {
      handler.registerTerminal(mockTerminal);
      await vi.waitFor(() => expect(onSpawned).toHaveBeenCalled());

      expect(mockPty.attach).toHaveBeenCalledWith(terminalId, expect.any(Function));
      expect(mockPty.spawn).not.toHaveBeenCalled();
      const onData = vi.mocked(mockPty.attach).mock.calls[0][1];
      onData({ seq: 0, data: new TextEncoder().encode("kept output") });
      expect(mockTerminal.write).toHaveBeenCalledWith(
        new TextEncoder().encode("kept output"),
        expect.any(Function),
      );
    });

    it("is started after all when it was not there to attach to and the user retries", async () => {
      vi.mocked(mockPty.attach).mockRejectedValueOnce(new HostError("sessionNotFound", "gone"));
      handler.registerTerminal(mockTerminal);
      await vi.waitFor(() => expect(onFailed).toHaveBeenCalled());

      handler.restart("spawn");

      await vi.waitFor(() => expect(mockPty.spawn).toHaveBeenCalled());
      expect(mockPty.attach).toHaveBeenCalledOnce();
    });

    it("is attached to again, not started, when asked so", async () => {
      vi.mocked(mockPty.attach).mockRejectedValueOnce(new HostError("connectionLost", "lost"));
      handler.registerTerminal(mockTerminal);
      await vi.waitFor(() => expect(onFailed).toHaveBeenCalled());

      handler.restart("attach");

      await vi.waitFor(() => expect(mockPty.attach).toHaveBeenCalledTimes(2));
      expect(mockPty.spawn).not.toHaveBeenCalled();
    });

    it("passes on that another Cogno took the shell over", async () => {
      const onTakenOver = vi.fn();
      handler = new PtyHandler(terminalId, mockPty, shellConfig, {
        mode: "attach",
        listener: { ...listener, onTakenOver },
      });
      handler.registerTerminal(mockTerminal);
      await vi.waitFor(() => expect(mockPty.onTakenOver).toHaveBeenCalled());

      (vi.mocked(mockPty.onTakenOver).mock.calls[0][0] as () => void)();

      expect(onTakenOver).toHaveBeenCalledOnce();
    });

    it("does not call a shell running that was taken over while it attached", async () => {
      (mockPty as { isLive: boolean }).isLive = false;
      handler.registerTerminal(mockTerminal);
      await vi.waitFor(() => expect(mockPty.attach).toHaveBeenCalled());
      await flushMicrotasks();

      expect(onSpawned).not.toHaveBeenCalled();
      expect(onFailed).not.toHaveBeenCalled();
    });

    it("counts the output of a new attach from the start again", async () => {
      vi.mocked(mockPty.attach).mockRejectedValueOnce(new HostError("connectionLost", "lost"));
      handler.registerTerminal(mockTerminal);
      await vi.waitFor(() => expect(onFailed).toHaveBeenCalled());
      handler.restart("attach");
      await vi.waitFor(() => expect(onSpawned).toHaveBeenCalled());
      const onData = vi.mocked(mockPty.attach).mock.calls[1][1];

      onData({ seq: 0, data: new TextEncoder().encode("again") });
      const parsed = vi.mocked(mockTerminal.write).mock.calls[0][1] as () => void;
      parsed();
      await flushMicrotasks();

      expect(mockPty.ack).toHaveBeenCalledWith(0);
    });
  });
});
