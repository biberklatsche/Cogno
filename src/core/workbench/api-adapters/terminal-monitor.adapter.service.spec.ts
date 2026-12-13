import type { DestroyRef } from "@angular/core";
import type { KnownSessions } from "@cogno/core/workbench/hosts/sessions-reading";
import { BehaviorSubject, NEVER, Subject } from "rxjs";
import { beforeEach, describe, expect, it } from "vitest";
import { TerminalMonitorAdapterService } from "./terminal-monitor.adapter.service";

describe("TerminalMonitorAdapterService, for other machines", () => {
  let sessions$: BehaviorSubject<ReadonlyMap<string, KnownSessions>>;
  let openHere: Map<string, string | undefined>;
  let ended$: Subject<{ host: string; terminalId: string }>;
  let terminated: string[];
  let titlesHere: Map<string, string | undefined>;
  let monitor: TerminalMonitorAdapterService;

  const loaded = (...ids: string[]): KnownSessions => ({
    status: "loaded",
    sessions: ids.map((terminalId) => ({
      terminalId,
      placement: { directory: `/${terminalId}`, title: `${terminalId} works`, splits: [] },
    })) as never,
  });
  const says = (known?: KnownSessions) =>
    sessions$.next(known ? new Map([["office", known]]) : new Map());

  beforeEach(() => {
    sessions$ = new BehaviorSubject<ReadonlyMap<string, KnownSessions>>(new Map());
    openHere = new Map();
    ended$ = new Subject();
    titlesHere = new Map();
    const sessionOf = (host: string, id: string) => {
      const known = sessions$.value.get(host);
      return known?.status === "loaded"
        ? known.sessions.find(({ terminalId }) => terminalId === id)
        : undefined;
    };
    monitor = new TerminalMonitorAdapterService(
      { on$: () => NEVER } as never,
      { onDestroy: () => () => undefined } as unknown as DestroyRef,
      {
        facts$: NEVER,
        has: (id: string) => openHere.has(id),
        get: (id: string) =>
          titlesHere.has(id) ? { host: { state: { title: titlesHere.get(id) } } } : undefined,
      } as never,
      {
        sessions$,
        ended$,
        sessionOf,
        hostOf: (id: string) => (sessionOf("office", id) ? "office" : undefined),
      } as never,
      {
        findHostByTerminalId: (id: string) => openHere.get(id),
        findTabIdByTerminalId: (id: string) => (openHere.has(id) ? "tab" : undefined),
      } as never,
    );
    terminated = [];
    monitor.terminated$.subscribe((terminalId) => terminated.push(terminalId));
  });

  it("knows where a terminal is that is not open here", () => {
    says(loaded("r1"));

    expect(monitor.getCwd("r1")).toBe("/r1");
  });

  it("knows the title a program here set, else the one its machine says, and none it cleared", () => {
    says(loaded("r1", "r2"));
    titlesHere.set("r2", "r2 here");

    expect(monitor.getTitle("r1")).toBe("r1 works");
    expect(monitor.getTitle("r2")).toBe("r2 here");

    titlesHere.set("r2", undefined);
    expect(monitor.getTitle("r2")).toBe("r2 works");
  });

  it("says that a terminal is gone when it ended on its machine", () => {
    ended$.next({ host: "office", terminalId: "r1" });

    expect(terminated).toEqual(["r1"]);
  });

  it("does not say that a terminal with a pane here is gone: out of reach, it waits", () => {
    openHere.set("r1", "office");

    ended$.next({ host: "office", terminalId: "r1" });
    ended$.next({ host: "office", terminalId: "r2" });

    expect(terminated).toEqual(["r2"]);
  });
});
