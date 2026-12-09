import type { DestroyRef } from "@angular/core";
import type { TerminalProgramStatus } from "@cogno/core/api/program-status-port";
import type { KnownSessions } from "@cogno/core/workbench/hosts/sessions-reading";
import type { ProgramStatusMessage } from "@cogno/platform/program-status";
import { BehaviorSubject, Subject } from "rxjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProgramStatusAdapterService } from "./program-status.adapter.service";

describe("ProgramStatusAdapterService", () => {
  let sessions$: BehaviorSubject<ReadonlyMap<string, KnownSessions>>;
  let connections$: BehaviorSubject<ReadonlyMap<string, unknown>>;
  let removed$: Subject<{ payload?: string }>;
  let ended$: Subject<{ host: string; terminalId: string }>;
  let openHere: Map<string, string | undefined>;
  let hears: (message: ProgramStatusMessage) => void;
  let current: ProgramStatusMessage[];
  let currentLater: Promise<ProgramStatusMessage[]> | undefined;
  let shareStatus: ReturnType<typeof vi.fn>;
  let shown: ReadonlyMap<string, TerminalProgramStatus>;

  const loaded = (...ids: string[]): KnownSessions => ({
    status: "loaded",
    sessions: ids.map((terminalId) => ({ terminalId })) as never,
  });
  const says = (known?: KnownSessions) =>
    sessions$.next(known ? new Map([["office", known]]) : new Map());
  const reports = (
    terminalId: string,
    host?: string,
    more: Partial<ProgramStatusMessage> = {},
  ): ProgramStatusMessage => ({
    terminalId,
    ...(host ? { host } : {}),
    records: [{ id: "", state: "working", app: "codex" }],
    running: true,
    quiet: false,
    ...more,
  });

  async function adapter(): Promise<ProgramStatusAdapterService> {
    const known = (host: string) => sessions$.value.get(host);
    const service = new ProgramStatusAdapterService(
      {
        listen: async (listener: typeof hears) => {
          hears = listener;
          return () => undefined;
        },
        current: () => currentLater ?? Promise.resolve(current),
      } as never,
      { shareStatus } as never,
      {
        sessions$,
        ended$,
        sessionOf: (host: string, id: string) => {
          const reading = known(host);
          return reading?.status === "loaded"
            ? reading.sessions.find(({ terminalId }) => terminalId === id)
            : undefined;
        },
      } as never,
      {
        findHostByTerminalId: (id: string) => openHere.get(id),
        findTabIdByTerminalId: (id: string) => (openHere.has(id) ? "tab" : undefined),
      } as never,
      { connections$ } as never,
      { on$: () => removed$ } as never,
      { onDestroy: () => () => undefined } as unknown as DestroyRef,
    );
    service.statuses$.subscribe((statuses) => (shown = statuses));
    await vi.waitFor(() => expect(hears).toBeDefined());
    await Promise.resolve();
    await Promise.resolve();
    return service;
  }

  beforeEach(() => {
    sessions$ = new BehaviorSubject<ReadonlyMap<string, KnownSessions>>(new Map());
    connections$ = new BehaviorSubject<ReadonlyMap<string, unknown>>(new Map());
    removed$ = new Subject();
    ended$ = new Subject();
    openHere = new Map();
    current = [];
    currentLater = undefined;
    shareStatus = vi.fn().mockResolvedValue(undefined);
    hears = undefined as never;
  });

  it("shows what a program in a terminal here reports, until it reports nothing or the terminal ends", async () => {
    await adapter();

    hears(reports("t1"));
    expect(shown.get("t1")).toEqual({
      terminalId: "t1",
      records: [{ id: "", state: "working", app: "codex" }],
      running: true,
      quiet: false,
    });
    hears(reports("t2"));
    expect([...shown.keys()]).toEqual(["t1", "t2"]);

    hears(reports("t1", undefined, { records: [] }));
    removed$.next({ payload: "t2" });
    expect(shown.size).toBe(0);
  });

  it("starts with what was reported before the window listened, and notifies of none of it", async () => {
    current = [reports("t1", undefined, { quiet: true })];

    await adapter();

    expect(shown.get("t1")?.quiet).toBe(true);
  });

  it("does not put what it asked for over what it heard meanwhile", async () => {
    let answer: (statuses: ProgramStatusMessage[]) => void = () => undefined;
    currentLater = new Promise((resolve) => (answer = resolve));
    await adapter();

    hears(reports("t1", undefined, { records: [] }));
    answer([reports("t1", undefined, { quiet: true }), reports("t2", undefined, { quiet: true })]);
    await vi.waitFor(() => expect([...shown.keys()]).toEqual(["t2"]));
  });

  it("keeps news for who listens first", async () => {
    const service = new ProgramStatusAdapterService(
      {
        listen: async (listener: typeof hears) => {
          hears = listener;
          return () => undefined;
        },
        current: async () => [],
      } as never,
      { shareStatus } as never,
      { sessions$, ended$, sessionOf: () => undefined } as never,
      { findHostByTerminalId: () => undefined, findTabIdByTerminalId: () => undefined } as never,
      { connections$ } as never,
      { on$: () => removed$ } as never,
      { onDestroy: () => () => undefined } as unknown as DestroyRef,
    );
    await vi.waitFor(() => expect(hears).toBeDefined());

    hears(reports("t1"));
    service.statuses$.subscribe((statuses) => (shown = statuses));

    expect(shown.get("t1")?.quiet).toBe(false);
  });

  it("tells of news once: who reads later, or again, is told how things stand", async () => {
    const service = await adapter();

    hears(reports("t1"));
    expect(shown.get("t1")?.quiet).toBe(false);

    hears(reports("t2"));
    expect(shown.get("t1")?.quiet).toBe(true);
    let later: ReadonlyMap<string, TerminalProgramStatus> = new Map();
    service.statuses$.subscribe((statuses) => (later = statuses));
    expect([...later.values()].map(({ quiet }) => quiet)).toEqual([true, true]);
  });

  it("keeps as news what a machine said of a shell not known yet", async () => {
    await adapter();

    hears(reports("r1", "office"));
    says(loaded("r1"));

    expect(shown.get("r1")?.quiet).toBe(false);
  });

  it("forgets a borrowed terminal of a machine that shares no more when its pane closes", async () => {
    await adapter();
    says(loaded("r1"));
    openHere.set("r1", "office");
    connections$.next(new Map([["office", { status: "connected", statusShared: false }]]));
    hears(reports("r1", "office"));
    expect([...shown.keys()]).toEqual(["r1"]);

    openHere.delete("r1");
    removed$.next({ payload: "r1" });

    expect(shown.size).toBe(0);
  });

  it("takes a machine's word only for the shells known to be its own", async () => {
    await adapter();

    hears(reports("r1", "office"));
    expect(shown.size).toBe(0);

    says(loaded("r1"));
    expect([...shown.keys()]).toEqual(["r1"]);

    hears(reports("r1", "mac"));
    hears(reports("unknown", "office"));
    expect([...shown.keys()]).toEqual(["r1"]);
  });

  it("holds what a machine said of a shell until the shell ends, also while it cannot be read", async () => {
    await adapter();
    says(loaded("r1"));
    hears(reports("r1", "office"));

    says({ status: "failed", reason: "no" });
    expect([...shown.keys()]).toEqual(["r1"]);

    ended$.next({ host: "office", terminalId: "r1" });
    expect(shown.size).toBe(0);
  });

  it("waits one reading for a shell a machine spoke of before naming it, and forgets a machine that is gone", async () => {
    await adapter();
    hears(reports("early", "office"));
    hears(reports("never", "office"));

    // The reading that crossed what was said may not know it yet.
    says(loaded());
    says(loaded("early"));
    expect([...shown.keys()]).toEqual(["early"]);

    hears(reports("never", "office"));
    says();
    says(loaded("early", "never"));
    expect(shown.size).toBe(0);
  });

  it("forgets what a machine that shares no more said, but of a terminal open here", async () => {
    await adapter();
    says(loaded("r1", "r2"));
    hears(reports("r1", "office"));
    hears(reports("r2", "office"));
    openHere.set("r2", "office");

    connections$.next(new Map([["office", { status: "connected", statusShared: false }]]));
    expect([...shown.keys()]).toEqual(["r2"]);

    // What it said before is not shown again: it may no longer hold.
    connections$.next(new Map([["office", { status: "connected", statusShared: true }]]));
    expect([...shown.keys()]).toEqual(["r2"]);
  });

  it("does not let a machine speak of a terminal that is open here as another's", async () => {
    await adapter();
    says(loaded("t1"));
    openHere.set("t1", undefined);

    hears(reports("t1", "office"));

    expect(shown.size).toBe(0);
  });

  it("tells the host whether paired machines may follow", async () => {
    const service = await adapter();

    await service.share(true);

    expect(shareStatus).toHaveBeenCalledWith(true);
  });
});
