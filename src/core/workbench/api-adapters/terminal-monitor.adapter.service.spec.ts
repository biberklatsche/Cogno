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
  let monitor: TerminalMonitorAdapterService;

  const loaded = (...ids: string[]): KnownSessions => ({
    status: "loaded",
    sessions: ids.map((terminalId) => ({
      terminalId,
      placement: { directory: `/${terminalId}`, splits: [] },
    })) as never,
  });
  const says = (known?: KnownSessions) =>
    sessions$.next(known ? new Map([["office", known]]) : new Map());

  beforeEach(() => {
    sessions$ = new BehaviorSubject<ReadonlyMap<string, KnownSessions>>(new Map());
    openHere = new Map();
    ended$ = new Subject();
    const sessionOf = (host: string, id: string) => {
      const known = sessions$.value.get(host);
      return known?.status === "loaded"
        ? known.sessions.find(({ terminalId }) => terminalId === id)
        : undefined;
    };
    monitor = new TerminalMonitorAdapterService(
      { on$: () => NEVER } as never,
      { onDestroy: () => () => undefined } as unknown as DestroyRef,
      { facts$: NEVER, has: (id: string) => openHere.has(id), get: () => undefined } as never,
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
