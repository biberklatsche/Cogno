import {
  HostError,
  OtherCognoContract,
  type PtyOutputListenerContract,
  type PtyShellProfileContract,
  type PtyTransport,
  type SessionStateContract,
} from "@cogno/platform";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TauriMockFactory } from "../../__test__/mocks/tauri-mock.factory";
import { Pty, PtyOptions } from "./pty";
import type { TerminalMachineFault } from "./terminal-machine.events";

vi.mock("@cogno/platform/logger", () => ({
  Logger: {
    error: vi.fn(),
  },
}));

const cogno = (name?: string): OtherCognoContract => ({ name: name ?? null, machine: null });

describe("Pty", () => {
  let transport: ReturnType<typeof TauriMockFactory.createPtyTransport>;
  let pty: Pty;
  const terminalId = "test-terminal";
  const shellConfig: PtyShellProfileContract = {
    shell_type: "Bash",
    inject_cogno_cli: false,
    enable_shell_integration: false,
    load_user_rc: false,
  };
  const dimensions = { cols: 80, rows: 24 };
  const noopListener = () => {};

  const options: PtyOptions = { integrationVersion: "1.3.0" };

  function ptyWith(more: Partial<PtyOptions>): Pty {
    return new Pty(transport as unknown as PtyTransport, { ...options, ...more });
  }

  beforeEach(() => {
    transport = TauriMockFactory.createPtyTransport();
    pty = ptyWith({});
  });

  /** The n-th spawn handle the transport handed out. */
  function spawnHandle(index = 0) {
    return vi.mocked(transport.spawn).mock.results[index].value;
  }

  /** The output listener `Pty` passed to the n-th `transport.spawn`. */
  function outputListener(index = 0): PtyOutputListenerContract {
    const calls = vi.mocked(transport.spawn).mock.calls as unknown as Parameters<
      PtyTransport["spawn"]
    >[];
    return calls[index][1];
  }

  /** Makes the next `transport.spawn` stay pending until the returned resolver is called. */
  function holdNextSpawn(): () => void {
    let resolveSpawn!: () => void;
    vi.mocked(transport.spawn).mockImplementationOnce(() => ({
      ready: new Promise<{ shellProcessId: number | null }>((resolve) => {
        resolveSpawn = () => resolve({ shellProcessId: 1234 });
      }),
      channel: 1,
      closeOutput: vi.fn(),
    }));
    return () => resolveSpawn();
  }

  /** Starts a spawn and resolves once the transport has been asked for the shell. */
  async function spawnInFlight(onData = noopListener): Promise<{ settled: Promise<void> }> {
    const settled = pty.spawn(terminalId, shellConfig, dimensions, onData);
    await vi.waitFor(() => expect(transport.spawn).toHaveBeenCalled());
    return { settled };
  }

  function chunk(seq: number, text: string) {
    return { seq, data: new TextEncoder().encode(text) };
  }

  it("should spawn through the transport with profile, size and integration", async () => {
    await pty.spawn(terminalId, shellConfig, dimensions, noopListener);
    expect(transport.spawn).toHaveBeenCalledWith(
      {
        terminalId,
        size: { cols: 80, rows: 24 },
        profile: shellConfig,
        integrationVersion: "1.3.0",
      },
      expect.objectContaining({
        onChunk: expect.any(Function),
        onChunksLost: expect.any(Function),
      }),
    );
  });

  it("sends no resize before it opened", () => {
    pty.resize(dimensions);
    expect(transport.resize).not.toHaveBeenCalled();
  });

  it("should resize pty if spawned", async () => {
    await pty.spawn(terminalId, shellConfig, dimensions, noopListener);
    pty.resize({ cols: 100, rows: 30 });
    expect(transport.resize).toHaveBeenCalledWith(terminalId, { cols: 100, rows: 30 });
  });

  it("should ignore invalid resize dimensions", async () => {
    await pty.spawn(terminalId, shellConfig, dimensions, noopListener);
    pty.resize({ cols: null, rows: null } as any);
    expect(transport.resize).not.toHaveBeenCalled();
  });

  it("should buffer resize until spawn is finished", async () => {
    const resolveSpawn = holdNextSpawn();

    const { settled: spawnPromise } = await spawnInFlight();
    pty.resize({ cols: 120, rows: 40 });
    expect(transport.resize).not.toHaveBeenCalled();

    resolveSpawn();
    await spawnPromise;

    expect(transport.resize).toHaveBeenCalledWith(terminalId, { cols: 120, rows: 40 });
  });

  it("should discard invalid buffered resize dimensions", async () => {
    const resolveSpawn = holdNextSpawn();

    const { settled: spawnPromise } = await spawnInFlight();
    pty.resize({ cols: null, rows: null } as any);

    resolveSpawn();
    await spawnPromise;

    expect(transport.resize).not.toHaveBeenCalled();
  });

  it("should write to pty if spawned", async () => {
    await pty.spawn(terminalId, shellConfig, dimensions, noopListener);
    pty.write("ls\n");
    expect(transport.write).toHaveBeenCalledWith(terminalId, "ls\n");
  });

  it("should execute shell action if spawned", async () => {
    await pty.spawn(terminalId, shellConfig, dimensions, noopListener);
    pty.executeLineEditorAction("clearLine", { start: 0 });
    expect(transport.executeLineEditorAction).toHaveBeenCalledWith(terminalId, "clearLine", {
      start: 0,
    });
  });

  it("should close the output if the spawn rejects, instead of leaking the channel registration", async () => {
    const closeOutput = vi.fn();
    const error = new Error("spawn failed");
    vi.mocked(transport.spawn).mockReturnValueOnce({
      ready: Promise.reject(error),
      channel: 1,
      closeOutput,
    });

    await expect(pty.spawn(terminalId, shellConfig, dimensions, noopListener)).rejects.toThrow(
      "spawn failed",
    );
    expect(closeOutput).toHaveBeenCalled();
  });

  it("should hand output to the data listener from before the spawn settles", async () => {
    const listener = vi.fn();
    const resolveSpawn = holdNextSpawn();

    const { settled: spawnPromise } = await spawnInFlight(listener);
    // Output arriving while the spawn is still pending reaches the listener.
    outputListener().onChunk(chunk(0, "hello"));
    expect(listener).toHaveBeenCalledWith(chunk(0, "hello"));

    resolveSpawn();
    await spawnPromise;
    outputListener().onChunk(chunk(1, "world"));
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("reports chunks the transport gave up as a fault rather than handling it", async () => {
    const faults: TerminalMachineFault[] = [];
    pty.faults$.subscribe((fault) => faults.push(fault));
    await pty.spawn(terminalId, shellConfig, dimensions, noopListener);

    outputListener().onChunksLost(3, 5);

    expect(faults).toHaveLength(1);
    expect(faults[0].operation).toBe("onData");
    expect(faults[0].context).toMatchObject({ fromSeq: 3, toSeq: 5, terminalId });
  });

  it("should forward acks by sequence number to the backend", async () => {
    await pty.spawn(terminalId, shellConfig, dimensions, noopListener);
    pty.ack(42);
    expect(transport.ack).toHaveBeenCalledWith(terminalId, 1, 42);
  });

  it("reports a failure that only raced the end of its session as nothing", async () => {
    const faults: TerminalMachineFault[] = [];
    pty.faults$.subscribe((fault) => faults.push(fault));
    await pty.spawn(terminalId, shellConfig, dimensions, noopListener);
    vi.mocked(transport.ack).mockRejectedValueOnce(new HostError("sessionNotFound", "gone"));
    vi.mocked(transport.write).mockRejectedValueOnce(new HostError("attachedElsewhere", "taken"));
    vi.mocked(transport.resize).mockRejectedValueOnce(new HostError("io", "broken"));

    pty.ack(1);
    pty.write("x");
    pty.resize({ cols: 90, rows: 30 });
    await vi.waitFor(() => expect(faults).toHaveLength(1));

    expect(faults[0].operation).toBe("resize");
  });

  it("acks output that arrives before the host answered, so its reader is not held back", async () => {
    const resolveSpawn = holdNextSpawn();
    await spawnInFlight();

    pty.ack(7);

    expect(transport.ack).toHaveBeenCalledWith(terminalId, 1, 7);
    resolveSpawn();
  });

  it("should not ack after dispose", async () => {
    await pty.spawn(terminalId, shellConfig, dimensions, noopListener);
    pty.dispose();
    pty.ack(1);
    expect(transport.ack).not.toHaveBeenCalled();
  });

  it("should end the session that a spawn in flight produces after dispose", async () => {
    const resolveSpawn = holdNextSpawn();

    const { settled: spawnPromise } = await spawnInFlight();
    pty.dispose();
    // No session exists yet, so nothing to end at this point.
    expect(transport.paneClosed).not.toHaveBeenCalled();

    resolveSpawn();
    await spawnPromise;

    expect(transport.paneClosed).toHaveBeenCalledWith(terminalId, undefined);
    expect(spawnHandle().closeOutput).toHaveBeenCalled();
    expect(transport.resize).not.toHaveBeenCalled();
  });

  it("should close the output on dispose", async () => {
    await pty.spawn(terminalId, shellConfig, dimensions, noopListener);
    pty.dispose();
    expect(spawnHandle().closeOutput).toHaveBeenCalled();
  });

  /** The exit listener `Pty` passed to the n-th `transport.onExit`. */
  function backendExit(index = 0): (exit: { reason: { kind: "exited"; code: number } }) => void {
    return vi.mocked(transport.onExit).mock.calls[index][1];
  }

  it("listens for the exit before the shell is spawned", async () => {
    await pty.spawn(terminalId, shellConfig, dimensions, noopListener);

    expect(transport.onExit).toHaveBeenCalledWith(terminalId, expect.any(Function));
    expect(vi.mocked(transport.onExit).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(transport.spawn).mock.invocationCallOrder[0],
    );
  });

  it("tells a listener about an exit that happened before it subscribed", async () => {
    const resolveSpawn = holdNextSpawn();
    const { settled: spawnPromise } = await spawnInFlight();

    backendExit()({ reason: { kind: "exited", code: 3 } });
    resolveSpawn();
    await spawnPromise;
    const listener = vi.fn();
    pty.onExit(listener);

    expect(listener).toHaveBeenCalledWith({ reason: { kind: "exited", code: 3 } });
  });

  it("is not live when its shell ended before the host answered", async () => {
    const resolveSpawn = holdNextSpawn();
    const { settled: spawnPromise } = await spawnInFlight();

    backendExit()({ reason: { kind: "exited", code: 1 } });
    resolveSpawn();
    await spawnPromise;

    expect(pty.isLive).toBe(false);
  });

  it("stops telling a listener once it is disposed", async () => {
    await pty.spawn(terminalId, shellConfig, dimensions, noopListener);
    const listener = vi.fn();
    pty.onExit(listener).dispose();

    backendExit()({ reason: { kind: "exited", code: 0 } });

    expect(listener).not.toHaveBeenCalled();
  });

  it("drops the exit listener and spawns nothing when disposed while it registers", async () => {
    const unlisten = vi.fn();
    let registerListener!: () => void;
    vi.mocked(transport.onExit).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          registerListener = () => resolve(unlisten);
        }),
    );
    const spawnPromise = pty.spawn(terminalId, shellConfig, dimensions, noopListener);

    pty.dispose();
    registerListener();
    await expect(spawnPromise).rejects.toThrow("closed while it opened");

    expect(unlisten).toHaveBeenCalled();
    expect(transport.spawn).not.toHaveBeenCalled();
  });

  it("releases the exit listener on dispose", async () => {
    const unlisten = vi.fn();
    vi.mocked(transport.onExit).mockResolvedValueOnce(unlisten);
    await pty.spawn(terminalId, shellConfig, dimensions, noopListener);

    pty.dispose();

    expect(unlisten).toHaveBeenCalled();
  });

  it("should end the shell on dispose", async () => {
    await pty.spawn(terminalId, shellConfig, dimensions, noopListener);
    pty.dispose();
    expect(transport.paneClosed).toHaveBeenCalledWith(terminalId, undefined);
  });

  describe("a shell that already runs", () => {
    let version = 10;

    /**
     * The host says how the shell stands, later than all it said before, to
     * the PTY that listened `index`-th; with `at`, at that version.
     */
    function say(state: Partial<SessionStateContract>, index = 0, at?: number): void {
      if (at === undefined) version += 1;
      const listener = vi.mocked(transport.onSessionState).mock.calls[index][1] as (
        state: SessionStateContract,
      ) => void;
      listener({
        version: at ?? version,
        shown: { kind: "you" },
        readers: [],
        stopped: false,
        ended: null,
        ...state,
      });
    }

    function sayTakenOver(by?: string, index = 0): void {
      say({ shown: { kind: "other", by: cogno(by), owner: false } }, index);
    }

    function sayHandedBack(index = 0): void {
      say({ shown: { kind: "nobody", yours: true } }, index);
    }

    it("is attached to through the transport instead of started", async () => {
      await pty.attach(terminalId, noopListener);

      expect(transport.attach).toHaveBeenCalledWith(
        { terminalId, host: undefined },
        expect.objectContaining({ onChunk: expect.any(Function) }),
      );
      expect(transport.spawn).not.toHaveBeenCalled();
      // From here it is a shell like any other.
      pty.resize({ cols: 100, rows: 30 });
      expect(transport.resize).toHaveBeenCalledWith(terminalId, { cols: 100, rows: 30 });
    });

    it("names the host it runs on when it attaches, and never starts a shell there", async () => {
      const remote = ptyWith({ host: "office" });

      await remote.attach(terminalId, noopListener);
      expect(transport.attach).toHaveBeenCalledWith(
        { terminalId, host: "office" },
        expect.anything(),
      );

      await expect(remote.spawn(terminalId, shellConfig, dimensions, noopListener)).rejects.toThrow(
        "never started",
      );
      expect(transport.spawn).not.toHaveBeenCalled();
    });

    it("sends nothing to a shell another Cogno took over", async () => {
      await pty.attach(terminalId, noopListener);
      sayTakenOver();

      pty.write("ls\r");
      pty.executeLineEditorAction("clearLine");

      expect(transport.write).not.toHaveBeenCalled();
      expect(transport.executeLineEditorAction).not.toHaveBeenCalled();
    });

    it("tells its listeners when another Cogno takes it over", async () => {
      const takenOver = vi.fn();
      pty.onTakenOver(takenOver);
      await pty.attach(terminalId, noopListener);

      sayTakenOver("laptop");

      expect(takenOver).toHaveBeenCalledExactlyOnceWith(cogno("laptop"));
      expect(pty.isLive).toBe(false);
    });

    it("says the replay taken in with its size, before the host has answered, and drops an older size", async () => {
      vi.mocked(transport.attach).mockImplementationOnce(() => ({
        ready: new Promise(() => undefined),
        channel: 1,
        closeOutput: vi.fn(),
      }));
      void pty.attach(terminalId, noopListener);
      await vi.waitFor(() => expect(transport.attach).toHaveBeenCalled());
      pty.resize({ cols: 70, rows: 20 });

      pty.replayed({ cols: 60, rows: 20 });

      expect(transport.replayed).toHaveBeenCalledWith(terminalId, { cols: 60, rows: 20 });
      expect(transport.resize).not.toHaveBeenCalled();
    });

    it("tells a listener that subscribes later that it was taken over meanwhile", async () => {
      let attached!: () => void;
      vi.mocked(transport.attach).mockImplementationOnce(() => ({
        ready: new Promise(
          (resolve) => (attached = () => resolve(TauriMockFactory.createSessionInfo())),
        ),
        channel: 1,
        closeOutput: vi.fn(),
      }));
      const attaching = pty.attach(terminalId, noopListener);
      await vi.waitFor(() => expect(transport.attach).toHaveBeenCalled());

      // The takeover crosses the attach.
      sayTakenOver("laptop");
      attached();
      await attaching;
      const takenOver = vi.fn();
      pty.onTakenOver(takenOver);

      expect(pty.isLive).toBe(false);
      expect(takenOver).toHaveBeenCalledExactlyOnceWith(cogno("laptop"));
    });

    it("tells its listeners when the Cogno that took it over let it go", async () => {
      const handedBack = vi.fn();
      pty.onHandedBack(handedBack);
      await pty.attach(terminalId, noopListener);
      sayTakenOver();

      sayHandedBack();

      expect(handedBack).toHaveBeenCalledOnce();
      // So is one that comes later.
      const later = vi.fn();
      pty.onHandedBack(later);
      expect(later).toHaveBeenCalledOnce();
    });

    it("says so to the machine it runs on when its pane is gone", async () => {
      const remote = ptyWith({ host: "office" });
      await remote.attach(terminalId, noopListener);

      remote.dispose();

      // Whether it ends or was only borrowed is that machine's to say.
      expect(transport.paneClosed).toHaveBeenCalledWith(terminalId, "office");
    });

    it("says so as well when its terminal closed while it was still attaching", async () => {
      let attached!: () => void;
      vi.mocked(transport.attach).mockImplementationOnce(() => ({
        ready: new Promise(
          (resolve) => (attached = () => resolve(TauriMockFactory.createSessionInfo())),
        ),
        channel: 1,
        closeOutput: vi.fn(),
      }));
      const remote = ptyWith({ host: "office" });
      const attaching = remote.attach(terminalId, noopListener);
      await vi.waitFor(() => expect(transport.attach).toHaveBeenCalled());

      remote.dispose();
      attached();
      await attaching;

      expect(transport.paneClosed).toHaveBeenCalledWith(terminalId, "office");
    });

    it("ends with its terminal also once another Cogno has taken it over", async () => {
      await pty.spawn(terminalId, shellConfig, dimensions, noopListener);
      const handle = vi.mocked(transport.spawn).mock.results[0].value;

      sayTakenOver();
      pty.dispose();

      // It still belongs to this window: the host ends it there too.
      expect(transport.paneClosed).toHaveBeenCalledWith(terminalId, undefined);
      expect(handle.closeOutput).toHaveBeenCalled();
    });

    it("is left alone on another machine once another Cogno took it from here", async () => {
      const remote = ptyWith({ host: "office" });
      await remote.attach(terminalId, noopListener);

      sayTakenOver();
      remote.dispose();
      expect(transport.paneClosed).not.toHaveBeenCalled();
    });

    it("ends a shell of this machine that was handed back when its terminal goes for good", async () => {
      await pty.spawn(terminalId, shellConfig, dimensions, noopListener);
      sayTakenOver();
      sayHandedBack();

      pty.dispose();

      // Nobody shows it any more, and its terminal is gone: it must not run on unseen.
      expect(transport.paneClosed).toHaveBeenCalledWith(terminalId, undefined);
    });

    it("hears that a shell shown elsewhere from the start was handed back or ended", async () => {
      const handedBack = vi.fn();
      const ended = vi.fn();
      pty.onHandedBack(handedBack);
      pty.onExit(ended);

      await pty.watchShownElsewhere(terminalId, cogno("laptop"));
      sayHandedBack();
      const exit = { terminalId, reason: { kind: "exited", code: 0 } };
      (vi.mocked(transport.onExit).mock.calls[0][1] as (exit: unknown) => void)(exit);

      expect(handedBack).toHaveBeenCalledOnce();
      expect(ended).toHaveBeenCalledExactlyOnceWith(exit);
      expect(transport.attach).not.toHaveBeenCalled();
    });

    it("ends a shell of this machine that is shown elsewhere when its terminal goes for good", async () => {
      await pty.watchShownElsewhere(terminalId, cogno("laptop"));

      pty.dispose();

      expect(transport.paneClosed).toHaveBeenCalledWith(terminalId, undefined);
    });

    it("leaves a shell of another machine that is shown elsewhere alone", async () => {
      const remote = ptyWith({ host: "office" });
      await remote.watchShownElsewhere(terminalId, cogno("laptop"));

      remote.dispose();
      expect(transport.paneClosed).not.toHaveBeenCalled();
    });

    it("stops listening for a shell shown elsewhere that was disposed while it began to", async () => {
      const stop = vi.fn();
      vi.mocked(transport.onSessionState).mockResolvedValueOnce(stop);

      const watching = pty.watchShownElsewhere(terminalId);
      pty.release();
      await watching;

      expect(stop).toHaveBeenCalled();
    });

    it("drops what the host said before it took the attach", async () => {
      let attached!: () => void;
      vi.mocked(transport.attach).mockImplementationOnce(() => ({
        ready: new Promise(
          (resolve) =>
            (attached = () => resolve({ ...TauriMockFactory.createSessionInfo(), version: 100 })),
        ),
        channel: 1,
        closeOutput: vi.fn(),
      }));
      const takenOver = vi.fn();
      pty.onTakenOver(takenOver);
      const attaching = pty.attach(terminalId, noopListener);
      await vi.waitFor(() => expect(transport.attach).toHaveBeenCalled());

      // Taken from this window before, said on its way while it attaches again.
      say({ shown: { kind: "other", by: cogno("laptop"), owner: false } }, 0, 99);
      attached();
      await attaching;

      expect(pty.isLive).toBe(true);
      expect(takenOver).not.toHaveBeenCalled();
    });

    it("takes in a state only when it is later than all it took in", async () => {
      const handedBack = vi.fn();
      const takenOver = vi.fn();
      pty.onHandedBack(handedBack);
      pty.onTakenOver(takenOver);
      await pty.attach(terminalId, noopListener);

      say({ shown: { kind: "other", by: cogno("laptop"), owner: false } }, 0, 30);
      // Older, and the same again: old news.
      say({ shown: { kind: "nobody", yours: true } }, 0, 20);
      say({ shown: { kind: "other", by: cogno("laptop"), owner: false } }, 0, 30);

      expect(takenOver).toHaveBeenCalledExactlyOnceWith(cogno("laptop"));
      expect(handedBack).not.toHaveBeenCalled();
      // One that got lost on the way changes nothing: the next is whole.
      say({ shown: { kind: "nobody", yours: true } }, 0, 40);
      expect(handedBack).toHaveBeenCalledOnce();
    });

    it("hears who shows it now from a state, also when another Cogno followed another", async () => {
      const takenOver = vi.fn();
      await pty.attach(terminalId, noopListener);
      sayTakenOver("laptop");
      pty.onTakenOver(takenOver);

      sayTakenOver("laptop");
      sayTakenOver("tablet");

      expect(takenOver.mock.calls).toEqual([[cogno("laptop")], [cogno("tablet")]]);
    });

    it("follows a shell shown elsewhere, and hears that it came free before it listened", async () => {
      const handedBack = vi.fn();
      pty.onHandedBack(handedBack);
      vi.mocked(transport.follow).mockResolvedValueOnce({
        version: 5,
        shown: { kind: "nobody", yours: true },
        readers: [],
        stopped: false,
        ended: null,
      });

      await pty.watchShownElsewhere(terminalId, cogno("laptop"));

      expect(transport.follow).toHaveBeenCalledWith({ terminalId, host: undefined });
      // It listened before it asked: nothing said in between is lost.
      expect(vi.mocked(transport.onSessionState).mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(transport.follow).mock.invocationCallOrder[0],
      );
      expect(handedBack).toHaveBeenCalledOnce();
    });

    it("has ended when a shell shown elsewhere ended before it was followed", async () => {
      const ended = vi.fn();
      pty.onExit(ended);
      vi.mocked(transport.follow).mockRejectedValueOnce(
        new HostError("sessionNotFound", "No session t1"),
      );

      await pty.watchShownElsewhere(terminalId, cogno("laptop"));

      expect(ended).toHaveBeenCalledExactlyOnceWith({ reason: { kind: "killedByAnotherClient" } });
    });

    it("hears that a shell ended at once, also while it attaches, and only once", async () => {
      vi.mocked(transport.attach).mockImplementationOnce(() => ({
        ready: new Promise(() => undefined),
        channel: 1,
        closeOutput: vi.fn(),
      }));
      const ended = vi.fn();
      pty.onExit(ended);
      void pty.attach(terminalId, noopListener);
      await vi.waitFor(() => expect(transport.attach).toHaveBeenCalled());

      say({ ended: { kind: "exited", code: 2 } });
      say({ ended: { kind: "exited", code: 2 } });

      expect(ended).toHaveBeenCalledExactlyOnceWith({ reason: { kind: "exited", code: 2 } });
    });

    describe("who reads along", () => {
      function sayReadBy(readers: readonly (string | undefined)[]): void {
        say({ readers: readers.map(cogno) });
      }

      it("hears who reads along the shell it shows, also afterwards", async () => {
        await pty.attach(terminalId, noopListener);

        sayReadBy(["laptop", undefined]);
        const heard = vi.fn();
        pty.onReaders(heard);

        expect(heard).toHaveBeenCalledWith([cogno("laptop"), cogno()]);
      });

      it("forgets who read along once another Cogno shows the shell", async () => {
        await pty.attach(terminalId, noopListener);
        sayReadBy(["laptop"]);
        const heard = vi.fn();
        pty.onReaders(heard);

        sayTakenOver("laptop");

        expect(heard).toHaveBeenLastCalledWith([]);
        // While it shows nothing, it hears nobody.
        sayReadBy(["tablet"]);
        expect(heard).toHaveBeenLastCalledWith([]);
      });

      it("forgets who read along once the shell ended", async () => {
        await pty.attach(terminalId, noopListener);
        sayReadBy(["laptop"]);
        const heard = vi.fn();
        pty.onReaders(heard);

        backendExit()({ reason: { kind: "exited", code: 0 } });

        expect(heard).toHaveBeenLastCalledWith([]);
      });

      it("ends reading along only for a shell it shows", async () => {
        await pty.watchShownElsewhere(terminalId, cogno("laptop"));
        pty.stopReadAlong();
        expect(transport.stopReadAlong).not.toHaveBeenCalled();

        const shown = ptyWith({});
        await shown.attach(terminalId, noopListener);
        shown.stopReadAlong();
        expect(transport.stopReadAlong).toHaveBeenCalledWith(terminalId);
      });
    });

    describe("reading along", () => {
      function watchEndedListener(): () => void {
        return vi.mocked(transport.onWatchEnded).mock.calls[0][1] as () => void;
      }

      function watchHandle(index = 0) {
        return vi.mocked(transport.watch).mock.results[index].value;
      }

      it("reads along a shell shown elsewhere and acknowledges under its own channel", async () => {
        await pty.watchShownElsewhere(terminalId, cogno("laptop"));
        const onData = vi.fn();

        await pty.readAlong(onData);
        pty.ackReadAlong(3);

        expect(transport.watch).toHaveBeenCalledWith(
          { terminalId, host: undefined },
          expect.anything(),
        );
        expect(transport.ack).toHaveBeenCalledWith(terminalId, 2, 3);
      });

      it("types and sizes nothing while it reads along", async () => {
        await pty.watchShownElsewhere(terminalId, cogno("laptop"));
        await pty.readAlong(noopListener);

        pty.write("ls\r");
        pty.resize({ cols: 20, rows: 5 });
        pty.replayed({ cols: 20, rows: 5 });

        expect(transport.write).not.toHaveBeenCalled();
        expect(transport.resize).not.toHaveBeenCalled();
        expect(transport.replayed).not.toHaveBeenCalled();
      });

      it("reads along only a shell shown elsewhere", async () => {
        await pty.spawn(terminalId, shellConfig, dimensions, noopListener);

        await expect(pty.readAlong(noopListener)).rejects.toThrow();
        expect(transport.watch).not.toHaveBeenCalled();
      });

      it("says when reading along ended without being asked, and closes it", async () => {
        await pty.watchShownElsewhere(terminalId, cogno("laptop"));
        await pty.readAlong(noopListener);
        const ended = vi.fn();
        pty.onReadAlongEnded(ended);

        watchEndedListener()();

        expect(ended).toHaveBeenCalledOnce();
        expect(watchHandle().closeOutput).toHaveBeenCalled();
        pty.ackReadAlong(1);
        expect(transport.ack).not.toHaveBeenCalled();
      });

      it("stops reading along when the shell comes back or the terminal goes", async () => {
        await pty.watchShownElsewhere(terminalId, cogno("laptop"));
        await pty.readAlong(noopListener);

        sayHandedBack();
        expect(watchHandle().closeOutput).toHaveBeenCalled();

        const other = ptyWith({ host: "office" });
        await other.watchShownElsewhere(terminalId, cogno("laptop"));
        await other.readAlong(noopListener);
        other.dispose();
        expect(watchHandle(1).closeOutput).toHaveBeenCalled();
      });

      it("tells the host when it stops reading along, not when it fell behind", async () => {
        await pty.watchShownElsewhere(terminalId, cogno("laptop"));
        await pty.readAlong(noopListener);

        // Behind, it reads along again at once: the host still counts it.
        watchEndedListener()();
        expect(transport.unwatch).not.toHaveBeenCalled();

        await pty.readAlong(noopListener);
        pty.stopReadingAlong();
        await vi.waitFor(() =>
          expect(transport.unwatch).toHaveBeenCalledWith({ terminalId, host: undefined }),
        );
      });

      it("tells the host it stops reading along also while it is behind", async () => {
        const remote = ptyWith({ host: "office" });
        await remote.watchShownElsewhere(terminalId, cogno("laptop"));
        await remote.readAlong(noopListener);
        watchEndedListener()();

        remote.stopReadingAlong();

        await vi.waitFor(() =>
          expect(transport.unwatch).toHaveBeenCalledWith({ terminalId, host: "office" }),
        );
      });

      it("asks to unwatch only once the watch before was answered, and the next watch after", async () => {
        await pty.watchShownElsewhere(terminalId, cogno("laptop"));
        let answer: () => void = () => undefined;
        vi.mocked(transport.watch).mockReturnValueOnce({
          ready: new Promise<void>((resolve) => (answer = resolve)),
          channel: 2,
          closeOutput: vi.fn(),
        } as never);
        let unwatched: () => void = () => undefined;
        vi.mocked(transport.unwatch).mockReturnValueOnce(
          new Promise<void>((resolve) => (unwatched = resolve)),
        );

        const reading = pty.readAlong(noopListener);
        await vi.waitFor(() => expect(transport.watch).toHaveBeenCalledOnce());
        pty.stopReadingAlong();
        const again = pty.readAlong(noopListener);
        await Promise.resolve();
        expect(transport.unwatch).not.toHaveBeenCalled();

        answer();
        await reading;
        await vi.waitFor(() => expect(transport.unwatch).toHaveBeenCalledOnce());
        expect(transport.watch).toHaveBeenCalledOnce();

        unwatched();
        await again;
        expect(transport.watch).toHaveBeenCalledTimes(2);
      });

      it("asks for no watch once it was stopped before its turn came", async () => {
        await pty.watchShownElsewhere(terminalId, cogno("laptop"));
        const first = pty.readAlong(noopListener);
        const second = pty.readAlong(noopListener);
        pty.stopReadingAlong();

        await Promise.all([first, second]);
        await vi.waitFor(() => expect(transport.unwatch).toHaveBeenCalledOnce());
        expect(transport.watch).not.toHaveBeenCalled();
      });

      it("tells the host when the shell comes back or the terminal goes while it reads along", async () => {
        await pty.watchShownElsewhere(terminalId, cogno("laptop"));
        await pty.readAlong(noopListener);
        sayHandedBack();
        await vi.waitFor(() => expect(transport.unwatch).toHaveBeenCalledOnce());

        const other = ptyWith({ host: "office" });
        await other.watchShownElsewhere(terminalId, cogno("laptop"));
        await other.readAlong(noopListener);
        other.dispose();
        await vi.waitFor(() =>
          expect(transport.unwatch).toHaveBeenCalledWith({ terminalId, host: "office" }),
        );
      });

      it("tells the host nothing when the host ended reading along itself", async () => {
        await pty.watchShownElsewhere(terminalId, cogno("laptop"));
        await pty.readAlong(noopListener);
        say({ shown: { kind: "other", by: cogno("laptop"), owner: false }, stopped: true });
        pty.stopReadingAlong();

        const other = ptyWith({ host: "office" });
        await other.watchShownElsewhere(terminalId, cogno("laptop"));
        await other.readAlong(noopListener);
        (vi.mocked(transport.onExit).mock.calls[1][1] as (exit: unknown) => void)({
          reason: { kind: "connectionLost" },
        });
        other.dispose();

        await Promise.resolve();
        expect(transport.unwatch).not.toHaveBeenCalled();
      });

      it("says when whoever shows the shell stopped it reading along, and closes it", async () => {
        await pty.watchShownElsewhere(terminalId, cogno("laptop"));
        await pty.readAlong(noopListener);
        const stopped = vi.fn();
        const ended = vi.fn();
        pty.onReadAlongStopped(stopped);
        pty.onReadAlongEnded(ended);

        say({ shown: { kind: "other", by: cogno("laptop"), owner: false }, stopped: true });

        expect(stopped).toHaveBeenCalledOnce();
        expect(ended).not.toHaveBeenCalled();
        expect(watchHandle().closeOutput).toHaveBeenCalled();
      });

      it("gives up what it read along when the watch fails", async () => {
        await pty.watchShownElsewhere(terminalId, cogno("laptop"));
        vi.mocked(transport.watch).mockReturnValueOnce({
          ready: Promise.reject(new HostError("io", "broken pipe")),
          channel: 2,
          closeOutput: vi.fn(),
        });

        await expect(pty.readAlong(noopListener)).rejects.toThrow();

        expect(watchHandle().closeOutput).toHaveBeenCalled();
        pty.ackReadAlong(1);
        expect(transport.ack).not.toHaveBeenCalled();
      });
    });

    it("leaves the shell running when released to another session of its terminal", async () => {
      await pty.spawn(terminalId, shellConfig, dimensions, noopListener);
      const handle = vi.mocked(transport.spawn).mock.results[0].value;

      pty.release();

      expect(transport.paneClosed).not.toHaveBeenCalled();
      expect(handle.closeOutput).toHaveBeenCalled();
    });
  });
});
