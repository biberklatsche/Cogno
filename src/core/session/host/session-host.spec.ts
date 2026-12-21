import type { ConfigService } from "@cogno/core/infrastructure/config/config.service";
import type { ShellProfile } from "@cogno/core/infrastructure/config/models/shell-config";
import { ErrorReporter } from "@cogno/core/infrastructure/error/error-reporter";
import { Renderer } from "@cogno/core/terminal/renderer";
import { HostError, type OtherCognoContract } from "@cogno/platform";
import { ClipboardAccess } from "@cogno/platform/clipboard";
import { OsPlatform } from "@cogno/platform/os";
import { BehaviorSubject, Subject } from "rxjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TerminalMockFactory } from "../../../__test__/mocks/terminal-mock.factory";
import { TerminalCommandHistoryStore } from "../model/command-history.store";
import { CommandRecorder } from "../recorder/command-recorder";
import type { SessionFact } from "../session-facts";
import { SessionHost } from "./session-host";

vi.mock("@cogno/core/terminal/renderer", () => {
  class RendererMock {
    open = vi.fn();
    // Handlers really register, so the pty handler spawns and the lifecycle runs.
    register = vi.fn((handler: { registerTerminal?: (terminal: unknown) => unknown }) => {
      return handler.registerTerminal?.(this.terminal) ?? { dispose: vi.fn() };
    });
    dispose = vi.fn();
    setVisible = vi.fn();
    setOptions = vi.fn();
    restoreCursorColor = vi.fn();
    terminal = TerminalMockFactory.createTerminal();
    isWebglContextLost$ = new BehaviorSubject(false);
    webglGivenUp$ = new Subject();
  }
  return { Renderer: vi.fn(RendererMock) };
});

vi.mock("@cogno/core/terminal/pty", () => {
  class PtyMock {
    dispose = vi.fn();
    write = vi.fn();
    spawn = vi.fn().mockResolvedValue(undefined);
    onExit = vi.fn().mockReturnValue({ dispose: vi.fn() });
    onTakenOver = vi.fn().mockReturnValue({ dispose: vi.fn() });
    onHandedBack = vi.fn().mockReturnValue({ dispose: vi.fn() });
    attach = vi.fn().mockResolvedValue(undefined);
    readAlong = vi.fn().mockResolvedValue(undefined);
    ackReadAlong = vi.fn();
    onReadAlongEnded = vi.fn().mockReturnValue({ dispose: vi.fn() });
    onReadAlongStopped = vi.fn().mockReturnValue({ dispose: vi.fn() });
    stopReadingAlong = vi.fn();
    watchShownElsewhere = vi.fn().mockResolvedValue(undefined);
    replayed = vi.fn();
    isLive = true;
    faults$ = new Subject();
  }
  return { Pty: vi.fn(PtyMock) };
});

const osStub = { platform: () => "linux" } as unknown as OsPlatform;
const clipboardStub = { writeText: vi.fn(async () => undefined) } as unknown as ClipboardAccess;

function configStub(config: Record<string, unknown>): ConfigService {
  return {
    config,
    config$: new BehaviorSubject(config),
    getPromptSegments: () => [],
    getPromptSeparator: () => undefined,
  } as unknown as ConfigService;
}

function createRecorder() {
  return {
    initialize: vi.fn(),
    onCwdChanged: vi.fn(),
    onCommandExecuted: vi.fn(),
  } as unknown as CommandRecorder;
}

function createHost(
  config: Record<string, unknown> = { font: { enable_ligatures: false } },
  recorder: CommandRecorder = createRecorder(),
) {
  return new SessionHost(
    osStub,
    clipboardStub,
    configStub(config),
    {} as never,
    { openAtElement: vi.fn() },
    {} as never,
    new TerminalCommandHistoryStore(),
    recorder,
    { os: "linux" },
  );
}

function lastRenderer() {
  const results = vi.mocked(Renderer).mock.results;
  return results[results.length - 1].value;
}

const bashProfile: ShellProfile = {
  shell_type: "Bash",
  path: "/bin/bash",
  inject_cogno_cli: false,
  enable_shell_integration: false,
  load_user_rc: false,
};

const laptop: OtherCognoContract = { name: "laptop", machine: "a" };

describe("SessionHost", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("gives the machine values from the config, not the config", () => {
    createHost({ terminal: { webgl: true }, font: { family: "Fira Code" } });

    expect(Renderer).toHaveBeenCalledWith(
      expect.objectContaining({ webgl: true, fontFamily: "Fira Code" }),
      "linux",
    );
  });

  it("opens the terminal and registers every handler", () => {
    const host = createHost();
    const element = document.createElement("div");
    host.initialize("terminal-1", bashProfile);
    host.start();
    host.attach(element);

    // The machine opens into the host's own element, which sits in the parent.
    expect(lastRenderer().open).toHaveBeenCalledWith(expect.any(HTMLDivElement), false);
    expect(element.querySelector(".session-host")).not.toBeNull();
    expect(lastRenderer().register).toHaveBeenCalledTimes(16);
  });

  it("adds the observer and the editor when the shell integration is on", () => {
    const host = createHost();
    host.initialize("terminal-1", { ...bashProfile, enable_shell_integration: true });
    host.start();
    host.attach(document.createElement("div"));

    expect(lastRenderer().register).toHaveBeenCalledTimes(18);
  });

  it("says so when the shell integration never handshakes", async () => {
    vi.useFakeTimers();
    try {
      const host = createHost();
      const facts: SessionFact[] = [];
      host.facts$.subscribe((fact) => facts.push(fact));
      host.initialize("terminal-1", { ...bashProfile, enable_shell_integration: true });
      host.start();
      host.attach(document.createElement("div"));
      await vi.advanceTimersByTimeAsync(9_000);
      expect(facts.some((fact) => fact.type === "integrationMissing")).toBe(false);

      await vi.advanceTimersByTimeAsync(1_000);

      expect(facts).toContainEqual({ type: "integrationMissing", shellType: "Bash" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("stays quiet about the handshake once it arrived, and without the integration", async () => {
    vi.useFakeTimers();
    try {
      const handshaken = createHost();
      const facts: SessionFact[] = [];
      handshaken.facts$.subscribe((fact) => facts.push(fact));
      handshaken.initialize("terminal-1", { ...bashProfile, enable_shell_integration: true });
      handshaken.start();
      handshaken.attach(document.createElement("div"));
      await vi.advanceTimersByTimeAsync(0);
      handshaken.model.applyHandshake({} as never, { shell: "Bash", os: "linux" });

      const plain = createHost();
      plain.facts$.subscribe((fact) => facts.push(fact));
      plain.initialize("terminal-2", bashProfile);
      plain.start();
      plain.attach(document.createElement("div"));

      await vi.advanceTimersByTimeAsync(20_000);

      expect(facts.some((fact) => fact.type === "integrationMissing")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("states lost output and failed acknowledgements as facts", () => {
    const host = createHost();
    const facts: SessionFact[] = [];
    host.facts$.subscribe((fact) => facts.push(fact));
    host.initialize("terminal-1", bashProfile);
    const pty = (host as unknown as { pty: { faults$: Subject<unknown> } }).pty;

    pty.faults$.next({ operation: "onData", error: new Error("chunks 3..5 lost"), context: {} });
    pty.faults$.next({ operation: "ack", error: new Error("no backend"), context: {} });
    pty.faults$.next({ operation: "resize", error: new Error("ignored"), context: {} });

    expect(facts).toEqual([
      { type: "outputDegraded", reason: "chunksLost", detail: "chunks 3..5 lost" },
      { type: "outputDegraded", reason: "ackFailed", detail: "no backend" },
    ]);
  });

  it("logs a warning when the renderer gave WebGL up", () => {
    const warned = vi.spyOn(ErrorReporter, "reportWarning").mockImplementation(() => undefined);
    const host = createHost();
    host.initialize("terminal-1", bashProfile);

    lastRenderer().webglGivenUp$.next({ reason: "unavailable", error: new Error("no WebGL2") });

    expect(warned).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "Renderer",
        context: expect.objectContaining({ reason: "unavailable", terminalId: "terminal-1" }),
      }),
    );
  });

  it("refuses a profile without a shell type", () => {
    const host = createHost();
    expect(() =>
      host.initialize("terminal-1", { ...bashProfile, shell_type: undefined } as never),
    ).toThrow();
  });

  it("types dropped paths rendered for the shell", () => {
    const host = createHost();
    host.initialize("terminal-1", bashProfile);
    host.start();
    host.attach(document.createElement("div"));
    const pty = vi.mocked(host as unknown as { pty: { write: ReturnType<typeof vi.fn> } }).pty;

    host.insertPaths(["C:\\temp\\plain.txt", "C:\\temp\\with space.txt"]);

    expect(pty.write).toHaveBeenCalledWith("/c/temp/plain.txt '/c/temp/with space.txt'");
  });

  it("states focus changes and clears the badge when the terminal takes the keyboard", () => {
    const host = createHost();
    host.initialize("terminal-1", bashProfile);
    host.start();
    host.attach(document.createElement("div"));
    const facts: SessionFact[] = [];
    host.facts$.subscribe((fact) => facts.push(fact));
    host.model.markUnreadNotification();

    host.focus();

    expect(host.isFocused).toBe(true);
    expect(host.model.hasUnreadNotification).toBe(false);
    expect(facts).toContainEqual({ type: "focusChanged", focused: true });
  });

  it("keeps a focus asked for off screen and hands over the keyboard on attach", () => {
    const host = createHost();
    host.initialize("terminal-1", bashProfile);
    host.start();

    host.focus();
    expect(host.isFocused).toBe(false);

    host.attach(document.createElement("div"));

    expect(host.isFocused).toBe(true);
  });

  it("forgets a focus asked for off screen once the keyboard goes elsewhere", () => {
    const host = createHost();
    host.initialize("terminal-1", bashProfile);
    host.start();

    host.focus();
    host.blur();
    host.attach(document.createElement("div"));

    expect(host.isFocused).toBe(false);
  });

  it("reads both halves as one state", () => {
    const host = createHost();
    host.initialize("terminal-1", bashProfile);
    host.machine.setHasSelection(true);
    host.model.markUnreadNotification();

    expect(host.state.hasSelection).toBe(true);
    expect(host.state.hasUnreadNotification).toBe(true);
    expect(host.state.terminalId).toBe("terminal-1");
  });

  it("closes exactly once", () => {
    const host = createHost();
    host.initialize("terminal-1", bashProfile);
    host.start();

    host.close(true);
    host.close(true);

    expect(lastRenderer().dispose).toHaveBeenCalledTimes(1);
    expect(host.runtime.status).toBe("closed");
  });
});

describe("SessionHost restore boundary", () => {
  it("leaves hiding the divider to xterm once its line scrolls out of view", () => {
    const host = createHost();
    let render: (element: HTMLElement) => void = () => undefined;
    const terminal = {
      cols: 80,
      registerMarker: () => ({}),
      registerDecoration: () => ({
        onRender: (listener: (element: HTMLElement) => void) => {
          render = listener;
        },
      }),
    };
    (
      host as unknown as { renderRestoreBoundary: (terminal: unknown) => void }
    ).renderRestoreBoundary(terminal);
    const element = document.createElement("div");

    // In view: xterm shows the element, then fires the render callback.
    element.style.display = "block";
    render(element);
    expect(element.children).toHaveLength(1);

    // Out of view: xterm hides it and fires the same callback again.
    element.style.display = "none";
    render(element);
    expect(element.style.display).toBe("none");
    expect(element.children).toHaveLength(1);
  });
});

/** Lets the mocked spawn promise settle. */
async function settle(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

function ptyOf(host: SessionHost) {
  return (
    host as unknown as {
      pty: {
        spawn: ReturnType<typeof vi.fn>;
        attach: ReturnType<typeof vi.fn>;
        onExit: ReturnType<typeof vi.fn>;
        onTakenOver: ReturnType<typeof vi.fn>;
        onHandedBack: ReturnType<typeof vi.fn>;
        onReadAlongStopped: ReturnType<typeof vi.fn>;
        watchShownElsewhere: ReturnType<typeof vi.fn>;
      };
    }
  ).pty;
}

describe("SessionHost lifecycle (ARCHITECTURE.md 2.3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("runs allocated -> starting -> running when the shell spawns", async () => {
    const host = createHost();
    host.initialize("terminal-1", bashProfile);
    const seen: string[] = [];
    host.runtime$.subscribe((runtime) => seen.push(runtime.status));

    host.start();
    await settle();

    expect(seen).toEqual(["allocated", "starting", "running"]);
    expect(host.display).toBe("detached");
  });

  it("is failed with the reason when the spawn fails, and running after a retry", async () => {
    const host = createHost();
    host.initialize("terminal-1", bashProfile);
    ptyOf(host).spawn.mockRejectedValueOnce(new Error("no such shell"));

    host.start();
    await settle();

    expect(host.runtime).toEqual({ status: "failed", reason: "no such shell" });

    host.retry();
    await settle();

    expect(host.runtime.status).toBe("running");
  });

  it("shows a shell that already runs instead of starting one, with the secret it was started with", async () => {
    const host = createHost();
    host.initialize("terminal-1", bashProfile);
    host.showRunning("the-running-shells-token");

    host.start();
    await settle();

    expect(ptyOf(host).attach).toHaveBeenCalledWith("terminal-1", expect.any(Function));
    expect(ptyOf(host).spawn).not.toHaveBeenCalled();
    expect(host.model.sessionToken).toBe("the-running-shells-token");
    expect(host.runtime.status).toBe("running");
  });

  it("says so when its shell could not start because one already runs under its id", async () => {
    const host = createHost();
    host.initialize("terminal-1", bashProfile);
    const facts: string[] = [];
    host.facts$.subscribe((fact) => facts.push(fact.type));
    vi.mocked(ptyOf(host).spawn).mockRejectedValueOnce(
      new HostError("shellAlreadyRuns", "A shell already runs under terminal-1"),
    );
    const reported = vi.spyOn(ErrorReporter, "reportException").mockImplementation(() => undefined);

    host.start();
    await settle();

    // Nothing went wrong: the shell is there, and only has to be shown.
    expect(host.runtime.status).toBe("starting");
    expect(facts).toContain("shellAlreadyRuns");
    expect(reported).not.toHaveBeenCalled();
  });

  it("fails its start when the shell it found running cannot be shown after all", async () => {
    const host = createHost();
    host.initialize("terminal-1", bashProfile);
    vi.mocked(ptyOf(host).spawn).mockRejectedValueOnce(
      new HostError("shellAlreadyRuns", "A shell already runs under terminal-1"),
    );
    vi.spyOn(ErrorReporter, "reportException").mockImplementation(() => undefined);
    host.start();
    await settle();

    host.failStart(new HostError("connectionLost", "The connection is gone"));

    expect(host.runtime).toEqual({
      status: "failed",
      reason: "The connection is gone",
    });
  });

  it("says so when the running shell it was to show had ended by then", async () => {
    const host = createHost();
    host.initialize("terminal-1", bashProfile);
    host.showRunning("the-running-shells-token");
    const facts: string[] = [];
    host.facts$.subscribe((fact) => facts.push(fact.type));
    vi.mocked(ptyOf(host).attach).mockRejectedValueOnce(new HostError("sessionNotFound", "gone"));

    host.start();
    await settle();

    expect(host.runtime.status).toBe("starting");
    expect(facts).toContain("shellGone");
  });

  it.each([
    "notConnected",
    "connectionLost",
  ] as const)("says the connection is lost when the shell it was to show cannot be reached (%s)", async (code) => {
    const host = createHost();
    host.initialize("terminal-1", bashProfile);
    host.showRunning("the-running-shells-token");
    const exits: unknown[] = [];
    host.facts$.subscribe((fact) => fact.type === "exited" && exits.push(fact.exit));
    vi.mocked(ptyOf(host).attach).mockRejectedValueOnce(new HostError(code, "no connection"));
    const reported = vi.spyOn(ErrorReporter, "reportException").mockImplementation(() => undefined);

    host.start();
    await settle();

    // Not a failed start: trying again here could not connect the machine.
    expect(host.runtime).toEqual({ status: "exited", exit: { kind: "connectionLost" } });
    expect(exits).toEqual([{ kind: "connectionLost" }]);
    expect(reported).not.toHaveBeenCalled();
  });

  it("makes up a secret nothing can echo back for a running shell whose host kept none", async () => {
    const host = createHost();
    host.initialize("terminal-1", bashProfile);
    host.showRunning(undefined);

    host.start();
    await settle();

    expect(ptyOf(host).attach).toHaveBeenCalled();
    expect(host.model.sessionToken).toMatch(/^[0-9a-f]{32}$/);
  });

  it("is taken over when another Cogno attaches to its shell", async () => {
    const host = createHost();
    host.initialize("terminal-1", bashProfile);
    host.start();
    await settle();

    (ptyOf(host).onTakenOver.mock.calls[0][0] as () => void)();

    expect(host.runtime.status).toBe("takenOver");
  });

  it("says when the Cogno that took its shell let it go, while it still waits for it", async () => {
    const host = createHost();
    host.initialize("terminal-1", bashProfile);
    host.start();
    await settle();
    const facts: string[] = [];
    host.facts$.subscribe((fact) => facts.push(fact.type));
    const handedBack = ptyOf(host).onHandedBack.mock.calls[0][0] as () => void;

    // It shows its shell: there is nothing to come back.
    handedBack();
    expect(facts).not.toContain("handedBack");

    (ptyOf(host).onTakenOver.mock.calls[0][0] as () => void)();
    handedBack();
    expect(facts.filter((type) => type === "handedBack")).toHaveLength(1);
  });

  it("keeps running while detached and only moves the element on a second attach", async () => {
    const host = createHost();
    host.initialize("terminal-1", bashProfile);
    host.start();
    await settle();
    const first = document.createElement("div");
    const second = document.createElement("div");

    host.attach(first);
    expect(host.display).toBe("attached");
    expect(first.querySelector(".session-host")).not.toBeNull();

    host.detach();
    expect(host.display).toBe("detached");
    expect(host.runtime.status).toBe("running");
    expect(first.querySelector(".session-host")).toBeNull();
    expect(lastRenderer().setVisible).toHaveBeenLastCalledWith(false);

    host.attach(second);
    expect(second.querySelector(".session-host")).not.toBeNull();
    expect(lastRenderer().open).toHaveBeenCalledTimes(1);
    expect(lastRenderer().setVisible).toHaveBeenLastCalledWith(true);
  });

  it("states exited as a fact and decides nothing itself", async () => {
    const host = createHost();
    host.initialize("terminal-1", bashProfile);
    host.start();
    await settle();
    host.attach(document.createElement("div"));
    const facts: SessionFact[] = [];
    host.facts$.subscribe((fact) => facts.push(fact));

    const onExit = ptyOf(host).onExit.mock.calls[0][0] as (event: {
      reason: { kind: "exited"; code: number };
    }) => void;
    onExit({ reason: { kind: "exited", code: 3 } });

    expect(host.runtime).toEqual({ status: "exited", exit: { kind: "exited", code: 3 } });
    expect(facts).toContainEqual({ type: "exited", exit: { kind: "exited", code: 3 } });
    expect(host.display).toBe("attached");
    expect(lastRenderer().dispose).not.toHaveBeenCalled();
  });

  it("starts a new shell when retried after an end the user did not cause, and not after exit", async () => {
    const host = createHost();
    host.initialize("terminal-1", bashProfile);
    host.start();
    await settle();
    host.attach(document.createElement("div"));
    const onExit = ptyOf(host).onExit.mock.calls[0][0] as (event: {
      reason: { kind: string; code?: number };
    }) => void;

    onExit({ reason: { kind: "killedByAnotherClient" } });
    host.retry();
    await settle();
    expect(ptyOf(host).spawn).toHaveBeenCalledTimes(2);
    expect(host.runtime.status).toBe("running");

    onExit({ reason: { kind: "exited", code: 0 } });
    host.retry();
    await settle();
    // `exit` was the user's: the pane goes, nothing starts again.
    expect(ptyOf(host).spawn).toHaveBeenCalledTimes(2);
  });

  it("says another Cogno shows its shell, and starts nothing", async () => {
    const host = createHost();
    host.initialize("terminal-1", bashProfile);
    host.showRunning("token");

    host.startShownElsewhere(laptop);
    await settle();

    expect(host.runtime).toEqual({ status: "takenOver", takenBy: laptop });
    expect(ptyOf(host).spawn).not.toHaveBeenCalled();
    expect(ptyOf(host).attach).not.toHaveBeenCalled();
    expect(ptyOf(host).watchShownElsewhere).toHaveBeenCalledWith("terminal-1", laptop);
  });

  it("hears that a shell shown elsewhere from its start was let go, or ended", async () => {
    const host = createHost();
    host.initialize("terminal-1", bashProfile);
    host.showRunning("token");
    host.startShownElsewhere(laptop);
    const facts: string[] = [];
    host.facts$.subscribe((fact) => facts.push(fact.type));

    (ptyOf(host).onHandedBack.mock.calls[0][0] as () => void)();
    expect(facts).toEqual(["handedBack"]);

    const exit = { kind: "exited", code: 0 };
    (ptyOf(host).onExit.mock.calls[0][0] as (event: unknown) => void)({ reason: exit });
    expect(host.runtime).toEqual({ status: "exited", exit });
    expect(facts).toContain("exited");
  });

  it("close detaches, ends the machine and is final", async () => {
    const host = createHost();
    host.initialize("terminal-1", bashProfile);
    host.start();
    await settle();
    const parent = document.createElement("div");
    host.attach(parent);
    const seen: string[] = [];
    host.runtime$.subscribe((runtime) => seen.push(runtime.status));

    host.close(true);
    host.close(true);

    expect(seen).toEqual(["running", "closing", "closed"]);
    expect(host.display).toBe("detached");
    expect(parent.querySelector(".session-host")).toBeNull();
    expect(lastRenderer().dispose).toHaveBeenCalledTimes(1);
  });
});

describe("SessionHost read along", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  async function readingAlong(enableShellIntegration: boolean) {
    const recorder = createRecorder();
    const host = createHost(undefined, recorder);
    host.initialize("terminal-1", {
      ...bashProfile,
      enable_shell_integration: enableShellIntegration,
    });
    host.showRunning("token");
    host.startShownElsewhere(laptop);
    await settle();
    const facts: string[] = [];
    host.facts$.subscribe((fact) => facts.push(fact.type));
    const readAlong = host.readAlong(document.createElement("div"));
    return { host, recorder, facts, readAlong, renderer: lastRenderer() };
  }

  it("reads along until it is stopped, and again once the shell is taken over anew", async () => {
    const host = createHost();
    host.initialize("terminal-1", bashProfile);
    host.start();
    await settle();
    const takenOver = ptyOf(host).onTakenOver.mock.calls[0][0] as (by?: OtherCognoContract) => void;
    takenOver(laptop);
    host.readAlong(document.createElement("div"));
    const states: boolean[] = [];
    host.readsAlong$.subscribe((reads) => states.push(reads));
    const stop = ptyOf(host).onReadAlongStopped.mock.calls.at(-1)?.[0] as () => void;

    stop();
    takenOver(laptop);
    expect(states).toEqual([true, false]);

    takenOver({ name: "laptop", machine: "b" });
    expect(states).toEqual([true, false, true]);
  });

  it("draws the prompts it reads along, as this Cogno draws its own", async () => {
    const { renderer } = await readingAlong(true);

    expect(renderer.terminal.parser.registerOscHandler).toHaveBeenCalledWith(
      733,
      expect.any(Function),
    );
  });

  it("draws no prompts for a shell without the integration", async () => {
    const { renderer } = await readingAlong(false);

    expect(renderer.terminal.parser.registerOscHandler).not.toHaveBeenCalled();
  });

  it("records nothing of what it reads along, and tells the session nothing", async () => {
    const { recorder, facts, renderer } = await readingAlong(true);
    const osc = vi.mocked(renderer.terminal.parser.registerOscHandler).mock.calls[0][1] as (
      data: string,
    ) => boolean;

    osc(
      "COGNO:PROMPT;token=token;returnCode=0;user=dev;machine=box;directory=/home/dev;id=1;command=;",
    );
    osc(
      "COGNO:PROMPT;token=token;returnCode=0;user=dev;machine=box;directory=/tmp;id=2;command=ls;",
    );

    expect(recorder.onCommandExecuted).not.toHaveBeenCalled();
    expect(recorder.onCwdChanged).not.toHaveBeenCalled();
    expect(facts).toEqual([]);
  });

  it("lets the prompts go with the read-along", async () => {
    const { readAlong, renderer } = await readingAlong(true);
    const handler = vi.mocked(renderer.terminal.parser.registerOscHandler).mock.results[0].value;

    readAlong.dispose();

    expect(handler.dispose).toHaveBeenCalled();
    expect(renderer.dispose).toHaveBeenCalled();
  });
});
