import type { DestroyRef } from "@angular/core";
import type { KnownSessions } from "@cogno/core/workbench/hosts/sessions-reading";
import { BehaviorSubject, NEVER } from "rxjs";
import { beforeEach, describe, expect, it } from "vitest";
import { TerminalMonitorAdapterService } from "./terminal-monitor.adapter.service";

describe("TerminalMonitorAdapterService, for other machines", () => {
  let sessions$: BehaviorSubject<ReadonlyMap<string, KnownSessions>>;
  let programGone: (terminalId: string, host: string | undefined) => void;
  let openHere: Map<string, string | undefined>;
  let gone: string[];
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
        sessionOf,
        hostOf: (id: string) => (sessionOf("office", id) ? "office" : undefined),
      } as never,
      {
        findHostByTerminalId: (id: string) => openHere.get(id),
        findTabIdByTerminalId: (id: string) => (openHere.has(id) ? "tab" : undefined),
      } as never,
      {
        onProgramGone: async (listener: typeof programGone) => {
          programGone = listener;
          return () => undefined;
        },
      } as never,
    );
    gone = [];
    terminated = [];
    monitor.programGone$.subscribe((terminalId) => gone.push(terminalId));
    monitor.terminated$.subscribe((terminalId) => terminated.push(terminalId));
  });

  it("knows a terminal that is not open here, and where it is", () => {
    expect(monitor.isTerminalActive("r1")).toBe(false);
    says(loaded("r1"));

    expect(monitor.isTerminalActive("r1")).toBe(true);
    expect(monitor.getCwd("r1")).toBe("/r1");
  });

  it("says that a terminal is gone when it ended there or its machine is out of reach", () => {
    says(loaded("r1", "r2"));
    says(loaded("r2"));
    expect(terminated).toEqual(["r1"]);

    // It could not say: nothing is known to have ended.
    says({ status: "failed", reason: "no" });
    expect(terminated).toEqual(["r1"]);
    says();
    expect(terminated).toEqual(["r1", "r2"]);
  });

  it("does not say that a terminal with a pane here is gone: out of reach, it waits", () => {
    says(loaded("r1", "r2"));
    openHere.set("r1", "office");

    says();

    expect(terminated).toEqual(["r2"]);
  });

  it("takes the word of the machine a terminal runs on alone that its program is gone", () => {
    says(loaded("r1"));
    openHere.set("local", undefined);
    openHere.set("borrowed", "office");

    programGone("r1", "office");
    programGone("local", undefined);
    programGone("borrowed", "office");
    expect(gone).toEqual(["r1", "local", "borrowed"]);

    programGone("local", "office");
    programGone("borrowed", "mac");
    programGone("r1", "mac");
    programGone("unknown", "office");
    expect(gone).toHaveLength(3);
  });

  it("knows which terminals have a pane here", () => {
    says(loaded("r1"));
    openHere.set("local", undefined);

    expect(monitor.hasPane("local")).toBe(true);
    expect(monitor.hasPane("r1")).toBe(false);
  });
});
