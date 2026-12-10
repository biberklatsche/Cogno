import type { DestroyRef } from "@angular/core";
import { HostError, SeenSessionContract } from "@cogno/platform";
import { HostConnectionContract, Hosts } from "@cogno/platform/hosts";
import { BehaviorSubject } from "rxjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TauriMockFactory } from "../../../__test__/mocks/tauri-mock.factory";
import type { RemoteHostsService } from "./remote-hosts.service";
import { RemoteTerminals } from "./remote-terminals.service";
import type { KnownSessions } from "./sessions-reading";

function session(terminalId: string): SeenSessionContract {
  return TauriMockFactory.createSessionInfo(terminalId) as SeenSessionContract;
}

describe("RemoteTerminals", () => {
  let connections$: BehaviorSubject<ReadonlyMap<string, HostConnectionContract>>;
  let sessions: ReturnType<typeof vi.fn<(host: string) => Promise<SeenSessionContract[]>>>;
  let changed: (host: string | undefined) => void;
  let service: RemoteTerminals;
  let known: ReadonlyMap<string, KnownSessions>;

  const connect = (...hosts: string[]) =>
    connections$.next(
      new Map(
        hosts.map((host) => [
          host,
          { status: "connected", statusShared: null, profiles: [], way: null },
        ]),
      ),
    );
  const passed = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  beforeEach(() => {
    vi.useFakeTimers();
    connections$ = new BehaviorSubject<ReadonlyMap<string, HostConnectionContract>>(new Map());
    sessions = vi.fn(async (host: string) => [session(host)]);
    service = new RemoteTerminals(
      {
        sessions,
        onSessionsChanged: async (listener: typeof changed) => {
          changed = listener;
          return () => undefined;
        },
      } as unknown as Hosts,
      { connections$ } as unknown as RemoteHostsService,
      { onDestroy: () => () => undefined } as unknown as DestroyRef,
    );
    service.sessions$.subscribe((next) => (known = next));
  });

  afterEach(() => vi.useRealTimers());

  it("reads a machine's shells once it is connected, and forgets them when it is gone", async () => {
    connect("office");
    expect(known.get("office")).toEqual({ status: "loading" });
    await passed(0);
    expect(known.get("office")).toEqual({ status: "loaded", sessions: [session("office")] });

    connect();
    expect(known.size).toBe(0);
  });

  it("knows on which machine a shell runs", async () => {
    connect("office", "mac");
    expect(service.hostOf("mac")).toBeUndefined();
    await passed(0);

    expect(service.hostOf("mac")).toBe("mac");
    expect(service.sessionOf("mac", "mac")).toEqual(session("mac"));
    expect(service.sessionOf("office", "mac")).toBeUndefined();
    expect(service.hostOf("nobody")).toBeUndefined();
  });

  it("reads them again when the machine says that they changed", async () => {
    connect("office");
    await passed(1000);
    sessions.mockResolvedValue([session("new")]);

    changed("office");
    await passed(0);

    expect(known.get("office")).toEqual({ status: "loaded", sessions: [session("new")] });
  });

  it("reads at most twice a second, however often they change, and misses no change", async () => {
    connect("office");
    await passed(0);
    for (let i = 0; i < 20; i++) changed("office");
    await passed(499);
    expect(sessions).toHaveBeenCalledOnce();

    await passed(1);
    expect(sessions).toHaveBeenCalledTimes(2);
    await passed(5000);
    expect(sessions).toHaveBeenCalledTimes(2);
  });

  it("reads again what changed while the machine was asked", async () => {
    let answer!: (sessions: SeenSessionContract[]) => void;
    sessions.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    connect("office");
    await passed(1000);
    changed("office");

    answer([session("old")]);
    await passed(500);

    expect(known.get("office")).toEqual({ status: "loaded", sessions: [session("office")] });
  });

  it("takes no answer of a connection that is gone", async () => {
    let answer!: (sessions: SeenSessionContract[]) => void;
    sessions.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    connect("office");
    await passed(0);
    connect();
    connect("office");
    await passed(0);

    answer([session("late")]);
    await passed(0);

    expect(known.get("office")).toEqual({ status: "loaded", sessions: [session("office")] });
  });

  it("reads again when the connections say anything: one may be a new one", async () => {
    connect("office");
    await passed(1000);
    connect("office", "mac");
    await passed(1000);

    expect(sessions.mock.calls.filter(([host]) => host === "office")).toHaveLength(2);
  });

  it("says why a machine could not be read, and asks it again later", async () => {
    sessions.mockRejectedValueOnce(new HostError("unexpectedReply", "Did not understand"));
    connect("office");
    await passed(0);
    expect(known.get("office")).toEqual({ status: "failed", reason: "Did not understand" });

    await passed(5000);
    expect(known.get("office")?.status).toBe("loaded");
  });

  it("says that a shell ended when its machine names it no more, or is connected no more", async () => {
    const ended: string[] = [];
    service.ended$.subscribe(({ host, terminalId }) => ended.push(`${host}:${terminalId}`));
    sessions.mockResolvedValueOnce([session("r1"), session("r2")]);
    connect("office");
    await passed(0);

    sessions.mockResolvedValueOnce([session("r2")]);
    changed("office");
    await passed(500);
    expect(ended).toEqual([`office:${session("r1").terminalId}`]);

    // It could not say: nothing is known to have ended.
    sessions.mockRejectedValueOnce(new HostError("unexpectedReply", "Did not understand"));
    changed("office");
    await passed(500);
    expect(ended).toHaveLength(1);

    connect();
    expect(ended).toEqual([
      `office:${session("r1").terminalId}`,
      `office:${session("r2").terminalId}`,
    ]);
  });
});
