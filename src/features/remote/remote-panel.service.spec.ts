import type { DestroyRef } from "@angular/core";
import type {
  HostShells,
  RemoteHost,
  RemoteShell,
  RemoteShellsPort,
} from "@cogno/core/api/remote-shells-port";
import { BehaviorSubject, Observable } from "rxjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RemotePanelService } from "./remote-panel.service";

function host(name: string, connection: RemoteHost["connection"]): RemoteHost {
  return { id: name, name, connection };
}

function shell(terminalId: string, overrides: Partial<RemoteShell> = {}): RemoteShell {
  return { terminalId, shown: "otherCogno", ...overrides };
}

/** Lets what was answered arrive. */
async function settled(): Promise<void> {
  for (let turn = 0; turn < 5; turn++) await Promise.resolve();
}

describe("RemotePanelService", () => {
  let hosts$: BehaviorSubject<readonly RemoteHost[]>;
  let shells$: BehaviorSubject<ReadonlyMap<string, HostShells>>;
  let port: {
    [K in
      | "show"
      | "end"
      | "open"
      | "profiles"
      | "showOpenedHere"
      | "endOpenedHere"
      | "connect"
      | "disconnect"
      | "renameHost"
      | "removeHost"]: ReturnType<typeof vi.fn>;
  };
  let lookers: number;
  let service: RemotePanelService;
  let dispatch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    hosts$ = new BehaviorSubject<readonly RemoteHost[]>([host("office", "disconnected")]);
    shells$ = new BehaviorSubject<ReadonlyMap<string, HostShells>>(new Map());
    port = {
      show: vi.fn().mockResolvedValue(undefined),
      end: vi.fn().mockResolvedValue(undefined),
      open: vi.fn().mockResolvedValue(undefined),
      profiles: vi.fn().mockResolvedValue(["zsh"]),
      showOpenedHere: vi.fn().mockResolvedValue(undefined),
      endOpenedHere: vi.fn().mockResolvedValue(undefined),
      connect: vi.fn().mockResolvedValue(undefined),
      disconnect: vi.fn().mockResolvedValue(undefined),
      renameHost: vi.fn().mockResolvedValue(undefined),
      removeHost: vi.fn().mockResolvedValue(true),
    };
    dispatch = vi.fn();
    lookers = 0;
    const openedHere$ = new Observable<{ machine: string; shells: RemoteShell[] }[]>((looker) => {
      lookers++;
      looker.next([{ machine: "laptop", shells: [shell("t9")] }]);
      return () => lookers--;
    });
    service = new RemotePanelService(
      { hosts$, shells$, openedHere$, ...port } as unknown as RemoteShellsPort,
      { dispatch } as never,
      { indicators$: new BehaviorSubject(new Map()) } as never,
      { onDestroy: vi.fn() } as unknown as DestroyRef,
    );
  });

  it("shows the machines and their shells as they change", () => {
    hosts$.next([host("office", "connected")]);
    expect(service.hosts()).toEqual([host("office", "connected")]);

    shells$.next(new Map([["office", { status: "loaded", shells: [shell("t1")] }]]));
    expect(service.shells().get("office")).toEqual({ status: "loaded", shells: [shell("t1")] });

    shells$.next(new Map());
    expect(service.shells().size).toBe(0);
  });

  it("looks for what was opened here only while the panel is open", () => {
    expect(service.openedHere()).toEqual([]);

    service.open();
    service.open();
    expect(lookers).toBe(1);
    expect(service.openedHere()).toEqual([{ machine: "laptop", shells: [shell("t9")] }]);

    service.close();
    expect(lookers).toBe(0);
  });

  it("opens a shell, and says why it did not work", async () => {
    await service.openShell("office", "zsh");
    expect(port.open).toHaveBeenCalledWith("office", "zsh");

    port.open.mockRejectedValue(new Error("New shells are off on office (remote.new_shells)"));
    await service.openShell("office");
    expect(service.failure()).toBe("New shells are off on office (remote.new_shells)");
  });

  it("knows the profiles of a connected machine, and waits for them only so long", async () => {
    await expect(service.profiles(host("office", "connected"))).resolves.toEqual(["zsh"]);
    await expect(service.profiles(host("office", "disconnected"))).resolves.toEqual([]);
    port.profiles.mockRejectedValueOnce(new Error("gone"));
    await expect(service.profiles(host("office", "connected"))).resolves.toEqual([]);

    vi.useFakeTimers();
    port.profiles.mockReturnValueOnce(new Promise(() => undefined));
    const silent = service.profiles(host("office", "connected"));
    await vi.advanceTimersByTimeAsync(1000);
    await expect(silent).resolves.toEqual([]);
    vi.useRealTimers();
  });

  it("shows and ends a shell", async () => {
    await service.show("office", [shell("t1"), shell("t2")]);
    expect(port.show).toHaveBeenCalledWith("office", ["t1", "t2"]);

    await service.end("office", shell("t1"));
    expect(port.end).toHaveBeenCalledWith("office", "t1");
  });

  it("says why something did not work, until the next thing is tried or the panel closes", async () => {
    port.end.mockRejectedValueOnce(new Error("The host is not connected"));
    await service.end("office", shell("t1"));
    expect(service.failure()).toBe("The host is not connected");

    await service.end("office", shell("t1"));
    expect(service.failure()).toBeUndefined();

    port.end.mockRejectedValueOnce(new Error("The host is not connected"));
    await service.end("office", shell("t1"));
    service.close();
    expect(service.failure()).toBeUndefined();
  });

  it("hands back why a machine could not be saved", async () => {
    await expect(service.renameHost("office", "mac")).resolves.toBeUndefined();

    port.renameHost.mockRejectedValue(new Error("A remote needs a name."));
    await expect(service.renameHost("office", "mac")).resolves.toBe("A remote needs a name.");
  });

  it("removes a machine, and notifies when that machine did not hear of it", async () => {
    await service.removeHost(host("office", "connected"));
    expect(port.removeHost).toHaveBeenCalledWith("office");
    expect(dispatch).not.toHaveBeenCalled();

    port.removeHost.mockResolvedValue(false);
    await service.removeHost(host("office", "connected"));
    expect(dispatch).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "warning",
        header: "Removed office here only",
        body: expect.stringMatching(/^office could not be reached.*refused/),
      }),
    );
  });

  it("leaves a failed connection to the host's own state", async () => {
    port.connect.mockRejectedValue(new Error("Permission denied"));

    service.connect("office");
    await settled();

    expect(service.failure()).toBeUndefined();
  });
});
