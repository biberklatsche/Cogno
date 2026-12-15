import { CommandRunner } from "@cogno/core/api/command-runner-port";
import type { BoundSession, SessionHandle } from "@cogno/core/api/session-api";
import { Filesystem } from "@cogno/core/session/exec/filesystem";
import type { SessionHost } from "@cogno/core/session/host/session-host";
import { TerminalGatewayService } from "@cogno/core/workbench/api-adapters/terminal-gateway.service";
import { AppBus } from "@cogno/core/workbench/bus/app-bus";
import { ProcessPromptService } from "@cogno/core/workbench/external/process-prompt.service";
import {
  type IdentifiedSessionFact,
  TerminalSessionRegistry,
} from "@cogno/core/workbench/terminal/+state/terminal-session.registry";
import { HostError } from "@cogno/platform/host-error";
import { BehaviorSubject, firstValueFrom, Subject } from "rxjs";
import { beforeEach, describe, expect, it, vi } from "vitest";

describe("TerminalGatewayService", () => {
  let appBus: AppBus;
  let terminalSessionRegistry: Pick<
    TerminalSessionRegistry,
    "get" | "has" | "facts$" | "changes$"
  > & {
    entries: TerminalSessionRegistry["entries"];
  };
  let commandRunner: Pick<CommandRunner, "run">;
  let filesystem: Pick<Filesystem, "readTextFile" | "normalizePath">;
  let processPrompts: Pick<ProcessPromptService, "ask">;
  let sessionFacts: Subject<IdentifiedSessionFact>;
  let registryChanges: Subject<void>;
  let service: TerminalGatewayService;

  beforeEach(() => {
    appBus = new AppBus();
    sessionFacts = new Subject<IdentifiedSessionFact>();
    registryChanges = new Subject<void>();
    commandRunner = {
      run: vi.fn().mockResolvedValue({ stdout: "ok", stderr: "", exitCode: 0 }),
    };
    terminalSessionRegistry = {
      facts$: sessionFacts,
      changes$: registryChanges,
      entries: [],
      has: vi.fn().mockReturnValue(true),
      get: vi.fn().mockReturnValue({
        host: {
          runtime$: new BehaviorSubject({ status: "running" }),
          getProcessTree: vi.fn().mockResolvedValue({
            rootProcess: {
              processId: 42,
              name: "bash",
              currentWorkingDirectory: "/workspace",
            },
          } as never),
          state: {
            shellContext: { shellType: "Bash", backendOs: "linux" },
            cwd: "/workspace",
            input: { text: "pwd" },
            isCommandRunning: true,
            contextRevision: 3,
            isContextKnown: true,
          },
          model: {
            sessionToken: "token-1",
            commands: [
              {
                id: "command-1",
                command: "pwd",
                directory: "/workspace",
                duration: 10,
                returnCode: 0,
              },
            ],
          },
        },
      }),
    };
    filesystem = {
      readTextFile: vi.fn().mockResolvedValue({ content: "file contents", truncated: false }),
      normalizePath: vi.fn((path: string) => path),
    };
    processPrompts = { ask: vi.fn().mockResolvedValue(null) };
    service = new TerminalGatewayService(
      appBus,
      terminalSessionRegistry as TerminalSessionRegistry,
      commandRunner as CommandRunner,
      filesystem as Filesystem,
      processPrompts as ProcessPromptService,
    );
  });

  it("binds to a session focused by a click (fact), not just FocusTerminal", async () => {
    sessionFacts.next({ terminalId: "t1", fact: { type: "focusChanged", focused: true } });

    const boundSession = await firstValueFrom(service.boundSession$);
    expect(boundSession.status).toBe("active");
    if (boundSession.status === "active") {
      expect(boundSession.session.identity.terminalId).toBe("t1");
    }
  });

  it("binds to the session a focused terminal gets when its machine is back", () => {
    const sessionWith = (sessionToken: string) => ({
      runtime$: new BehaviorSubject({ status: "running" }),
      model: { sessionToken },
      state: { contextRevision: 0 },
    });
    const lost = sessionWith("token-lost");
    vi.mocked(terminalSessionRegistry.get).mockReturnValue({ host: lost } as never);
    const seen: BoundSession[] = [];
    const subscription = service.boundSession$.subscribe((bound) => seen.push(bound));
    sessionFacts.next({ terminalId: "t1", fact: { type: "focusChanged", focused: true } });

    lost.runtime$.next({ status: "exited" });
    vi.mocked(terminalSessionRegistry.get).mockReturnValue(undefined);
    registryChanges.next();
    expect(seen.at(-1)?.status).toBe("closed");

    vi.mocked(terminalSessionRegistry.get).mockReturnValue({
      host: sessionWith("token-back"),
    } as never);
    registryChanges.next();
    subscription.unsubscribe();

    expect(seen.at(-1)).toMatchObject({
      status: "active",
      session: { identity: { terminalId: "t1", sessionToken: "token-back" } },
    });
  });

  describe("context-bound run", () => {
    const identity = { terminalId: "t1", sessionToken: "token-1" };

    function bindWith(stateOverrides: Record<string, unknown>): void {
      vi.mocked(terminalSessionRegistry.get).mockReturnValue({
        host: {
          runtime$: new BehaviorSubject({ status: "running" }),
          model: { sessionToken: "token-1" },
          state: {
            shellContext: { shellType: "Bash", backendOs: "linux" },
            cwd: "/workspace",
            input: { text: "" },
            isCommandRunning: false,
            contextRevision: 3,
            isContextKnown: true,
            ...stateOverrides,
          },
        },
      } as unknown as ReturnType<TerminalSessionRegistry["get"]>);
      appBus.publish({ type: "FocusTerminal", payload: "t1" });
    }

    it("runs a local command in the session cwd", async () => {
      bindWith({});

      const runResult = await service.run(
        { executable: "git", args: ["status"], contextRevision: 3 },
        identity,
      );

      expect(runResult).toEqual({
        status: "ran",
        result: { stdout: "ok", stderr: "", exitCode: 0 },
      });
      expect(commandRunner.run).toHaveBeenCalledWith(
        expect.objectContaining({
          cwd: "/workspace",
          program: "git",
          args: ["status"],
          shellContext: { shellType: "Bash", backendOs: "linux" },
        }),
      );
    });

    it("runs a WSL command through wsl.exe -d <distro>", async () => {
      bindWith({
        shellContext: { shellType: "Bash", backendOs: "windows", wslDistroName: "Ubuntu" },
      });

      await service.run({ executable: "git", args: ["status"], contextRevision: 3 }, identity);

      expect(commandRunner.run).toHaveBeenCalledWith(
        expect.objectContaining({
          program: "wsl.exe",
          args: ["-d", "Ubuntu", "git", "status"],
        }),
      );
    });

    it("rejects a stale context revision without running anything", async () => {
      bindWith({});

      const runResult = await service.run(
        { executable: "git", args: ["status"], contextRevision: 2 },
        identity,
      );

      expect(runResult).toEqual({ status: "rejected", reason: "stale-context" });
      expect(commandRunner.run).not.toHaveBeenCalled();
    });

    it("rejects an unknown (foreign) context with a reason", async () => {
      bindWith({ isContextKnown: false });

      const runResult = await service.run(
        { executable: "git", args: ["status"], contextRevision: 3 },
        identity,
      );

      expect(runResult).toEqual({ status: "rejected", reason: "unknown-context" });
      expect(commandRunner.run).not.toHaveBeenCalled();
    });

    it("runs for a shell on another machine like for one here, naming its session", async () => {
      const shellContext = { shellType: "ZSH", backendOs: "macos", host: "mac" } as const;
      bindWith({ shellContext });

      const runResult = await service.run(
        { executable: "git", args: ["status"], contextRevision: 3, maxOutputBytes: 100 },
        identity,
      );

      expect(runResult.status).toBe("ran");
      expect(commandRunner.run).toHaveBeenCalledWith(
        expect.objectContaining({
          terminalId: "t1",
          cwd: "/workspace",
          shellContext,
          program: "git",
          args: ["status"],
          maxOutputBytes: 100,
        }),
      );
    });

    it("rejects a run while the shell has not reported its cwd yet", async () => {
      bindWith({ cwd: "" });

      const runResult = await service.run(
        { executable: "git", args: ["status"], contextRevision: 3 },
        identity,
      );

      expect(runResult).toEqual({ status: "rejected", reason: "starting" });
      expect(commandRunner.run).not.toHaveBeenCalled();
    });

    it("hands prompts of a run that answers none to the workbench dialog", async () => {
      bindWith({});

      await service.run({ executable: "git", args: ["push"], contextRevision: 3 }, identity);

      const request = vi.mocked(commandRunner.run).mock.calls[0]?.[0];
      const prompt = { text: "Password: ", closed: new AbortController().signal };
      await request?.answers?.prompt?.(prompt);
      expect(processPrompts.ask).toHaveBeenCalledWith(prompt);
      expect(request?.answers?.credential).toBeUndefined();
    });

    it("hands the run's questions to whoever the run names for them", async () => {
      bindWith({});
      const answers = { prompt: vi.fn(), credential: vi.fn() };

      await service.run(
        { executable: "git", args: ["push"], contextRevision: 3, answers },
        identity,
      );

      expect(vi.mocked(commandRunner.run).mock.calls[0]?.[0].answers).toEqual(answers);
    });

    it("keeps the workbench dialog for prompts of a run that answers only credentials", async () => {
      bindWith({});
      const credential = vi.fn();

      await service.run(
        { executable: "git", args: ["push"], contextRevision: 3, answers: { credential } },
        identity,
      );

      const answers = vi.mocked(commandRunner.run).mock.calls[0]?.[0].answers;
      const prompt = { text: "Passphrase: ", closed: new AbortController().signal };
      await answers?.prompt?.(prompt);
      expect(processPrompts.ask).toHaveBeenCalledWith(prompt);
      expect(answers?.credential).toBe(credential);
    });

    it("rejects when the identity is no longer the bound session", async () => {
      bindWith({});
      appBus.publish({ type: "FocusTerminal", payload: "t2" });

      const runResult = await service.run(
        { executable: "git", args: ["status"], contextRevision: 3 },
        identity,
      );

      expect(runResult).toEqual({ status: "rejected", reason: "unbound" });
      expect(commandRunner.run).not.toHaveBeenCalled();
    });
  });

  describe("bound session handle", () => {
    function currentBoundSession(): BoundSession {
      let latest: BoundSession = { status: "unbound" };
      const subscription = service.boundSession$.subscribe((boundSession) => {
        latest = boundSession;
      });
      subscription.unsubscribe();
      return latest;
    }

    beforeEach(() => {
      vi.mocked(terminalSessionRegistry.get).mockReturnValue({
        host: {
          runtime$: new BehaviorSubject({ status: "running" }),
          model: { sessionToken: "token-1" },
          getProcessTree: vi.fn().mockResolvedValue({
            rootProcessId: 100,
            rootProcess: { processId: 100, name: "bash" },
            descendants: [],
          }),
          terminateProcess: vi.fn().mockResolvedValue(undefined),
          writeRaw: vi.fn(),
          state: {
            shellContext: { shellType: "Bash", backendOs: "linux" },
            cwd: "/workspace",
            input: { text: "" },
            isCommandRunning: false,
            contextRevision: 7,
            isContextKnown: true,
          },
        },
      } as unknown as ReturnType<TerminalSessionRegistry["get"]>);
      appBus.publish({ type: "FocusTerminal", payload: "t1" });
    });

    it("exposes a live handle on the active binding", () => {
      const boundSession = currentBoundSession();
      expect(boundSession.status).toBe("active");
      if (boundSession.status !== "active") return;
      expect(boundSession.session.identity).toEqual({ terminalId: "t1", sessionToken: "token-1" });
      expect(boundSession.session.contextRevision).toBe(7);
      expect(boundSession.session.cwd).toBe("/workspace");
    });

    it("runs through the guarded run and reads files in the session context", async () => {
      const boundSession = currentBoundSession();
      if (boundSession.status !== "active") throw new Error("expected active");

      const runResult = await boundSession.session.run({
        executable: "git",
        args: ["status"],
        contextRevision: 7,
      });
      expect(runResult).toEqual({
        status: "ran",
        result: { stdout: "ok", stderr: "", exitCode: 0 },
      });

      const file = await boundSession.session.fs.readTextFile("/workspace/a.txt", 100);
      expect(file).toEqual({ content: "file contents", truncated: false });
      expect(filesystem.readTextFile).toHaveBeenCalledWith(
        "/workspace/a.txt",
        "t1",
        { shellType: "Bash", backendOs: "linux" },
        100,
      );
    });

    it("puts text on the input line without running it", async () => {
      const boundSession = currentBoundSession();
      if (boundSession.status !== "active") throw new Error("expected active");

      const result = await boundSession.session.insertInput("gh auth login", 7);

      expect(result).toEqual({ status: "inserted" });
      const host = vi.mocked(terminalSessionRegistry.get).mock.results[0]?.value?.host;
      expect(host.writeRaw).toHaveBeenCalledWith("gh auth login");
    });

    it("refuses to insert while a command runs", async () => {
      const host = vi.mocked(terminalSessionRegistry.get).mock.results[0]?.value?.host;
      host.state.isCommandRunning = true;
      const boundSession = currentBoundSession();
      if (boundSession.status !== "active") throw new Error("expected active");

      const result = await boundSession.session.insertInput("gh auth login", 7);

      expect(result).toEqual({ status: "rejected", reason: "busy" });
      expect(host.writeRaw).not.toHaveBeenCalled();
    });

    it("refuses to insert into a stale context", async () => {
      const boundSession = currentBoundSession();
      if (boundSession.status !== "active") throw new Error("expected active");

      const result = await boundSession.session.insertInput("gh auth login", 6);

      expect(result).toEqual({ status: "rejected", reason: "stale-context" });
      const host = vi.mocked(terminalSessionRegistry.get).mock.results[0]?.value?.host;
      expect(host.writeRaw).not.toHaveBeenCalled();
    });

    it("returns the bound session's live process tree", async () => {
      const boundSession = currentBoundSession();
      if (boundSession.status !== "active") throw new Error("expected active");

      const snapshot = await boundSession.session.processTree();
      expect(snapshot.rootProcess.name).toBe("bash");
    });

    it("rejects processTree once the identity is no longer the bound session", async () => {
      const boundSession = currentBoundSession();
      if (boundSession.status !== "active") throw new Error("expected active");

      // The session was replaced under the same terminal (new token).
      vi.mocked(terminalSessionRegistry.get).mockReturnValue({
        host: { model: { sessionToken: "token-2" } },
      } as unknown as ReturnType<TerminalSessionRegistry["get"]>);

      await expect(boundSession.session.processTree()).rejects.toThrow(
        "The bound session is no longer active.",
      );
    });

    it("ends a process of the bound session", async () => {
      const boundSession = currentBoundSession();
      if (boundSession.status !== "active") throw new Error("expected active");

      await boundSession.session.terminateProcess(4711);

      const host = vi.mocked(terminalSessionRegistry.get).mock.results[0]?.value?.host;
      expect(host.terminateProcess).toHaveBeenCalledWith(4711);
    });

    it("rejects terminateProcess once the identity is no longer the bound session", async () => {
      const boundSession = currentBoundSession();
      if (boundSession.status !== "active") throw new Error("expected active");

      const terminateProcess = vi.fn();
      vi.mocked(terminalSessionRegistry.get).mockReturnValue({
        host: { model: { sessionToken: "token-2" }, terminateProcess },
      } as unknown as ReturnType<TerminalSessionRegistry["get"]>);

      await expect(boundSession.session.terminateProcess(4711)).rejects.toThrow(
        "The bound session is no longer active.",
      );
      expect(terminateProcess).not.toHaveBeenCalled();
    });
  });

  describe("session directory", () => {
    function host(contextRevision: number, isContextKnown = true): SessionHost {
      return {
        state: {
          shellContext: { shellType: "Bash", backendOs: "linux" },
          cwd: "/workspace",
          contextRevision,
          isContextKnown,
        },
      } as unknown as SessionHost;
    }

    function currentSessions(): ReadonlyArray<SessionHandle> {
      let latest: ReadonlyArray<SessionHandle> = [];
      const subscription = service.sessions$.subscribe((sessions) => {
        latest = sessions;
      });
      subscription.unsubscribe();
      return latest;
    }

    it("lists every registered session and follows registrations", () => {
      const first = host(1);
      terminalSessionRegistry.entries = [{ terminalId: "t1", host: first } as never];
      const seen: ReadonlyArray<SessionHandle>[] = [];
      const subscription = service.sessions$.subscribe((sessions) => seen.push(sessions));

      terminalSessionRegistry.entries = [
        { terminalId: "t1", host: first } as never,
        { terminalId: "t2", host: host(1) } as never,
      ];
      registryChanges.next();
      subscription.unsubscribe();

      expect(seen.map((sessions) => sessions.map((session) => session.terminalId))).toEqual([
        ["t1"],
        ["t1", "t2"],
      ]);
      expect(seen[1]?.[0]?.contextRevision).toBe(1);
    });

    it("runs in the session's own context, regardless of focus", async () => {
      const theHost = host(4);
      terminalSessionRegistry.entries = [{ terminalId: "t2", host: theHost } as never];
      vi.mocked(terminalSessionRegistry.get).mockReturnValue({ host: theHost } as never);

      const [session] = currentSessions();
      const runResult = await session!.run({
        executable: "git",
        args: ["status"],
        contextRevision: 4,
      });

      expect(runResult.status).toBe("ran");
      expect(commandRunner.run).toHaveBeenCalledWith(
        expect.objectContaining({ cwd: "/workspace", program: "git", args: ["status"] }),
      );
    });

    it("rejects when no host serves the session any more", async () => {
      const theHost = host(4);
      terminalSessionRegistry.entries = [{ terminalId: "t2", host: theHost } as never];
      vi.mocked(terminalSessionRegistry.get).mockReturnValue({ host: theHost } as never);
      vi.mocked(commandRunner.run).mockRejectedValue(new HostError("connectionLost", "lost"));
      const [session] = currentSessions();

      const result = await session!.run({ executable: "git", contextRevision: 4 });

      expect(result).toEqual({ status: "rejected", reason: "unreachable" });
    });

    it("rejects once the terminal runs another session, or none", async () => {
      const theHost = host(4);
      terminalSessionRegistry.entries = [{ terminalId: "t2", host: theHost } as never];
      const [session] = currentSessions();

      vi.mocked(terminalSessionRegistry.get).mockReturnValue({ host: host(4) } as never);
      const replaced = await session!.run({ executable: "git", contextRevision: 4 });
      vi.mocked(terminalSessionRegistry.get).mockReturnValue(undefined);
      const gone = await session!.run({ executable: "git", contextRevision: 4 });

      expect(replaced).toEqual({ status: "rejected", reason: "unbound" });
      expect(gone).toEqual({ status: "rejected", reason: "unbound" });
      expect(commandRunner.run).not.toHaveBeenCalled();
    });

    it("guards the context like the bound handle", async () => {
      const theHost = host(4, false);
      terminalSessionRegistry.entries = [{ terminalId: "t2", host: theHost } as never];
      vi.mocked(terminalSessionRegistry.get).mockReturnValue({ host: theHost } as never);
      const [session] = currentSessions();

      const stale = await session!.run({ executable: "git", contextRevision: 3 });
      const foreign = await session!.run({ executable: "git", contextRevision: 4 });

      expect(stale).toEqual({ status: "rejected", reason: "stale-context" });
      expect(foreign).toEqual({ status: "rejected", reason: "unknown-context" });
    });
  });
});
