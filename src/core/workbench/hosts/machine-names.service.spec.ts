import type { OtherCognoContract } from "@cogno/platform";
import { BehaviorSubject, Subject } from "rxjs";
import { describe, expect, it } from "vitest";
import { MachineNames, MachinesOfShells } from "./machine-names.service";
import { WaitingPaneState } from "./waiting-pane.component";

describe("MachineNames", () => {
  /** A tab of four shells: two on `a`, one here, one on `b`. */
  function tabOfFour() {
    const machines$ = new BehaviorSubject([]);
    const changes$ = new Subject<void>();
    const labels: Record<string, string> = { a: "office", b: "nas" };
    const hosts: Record<string, string | undefined> = { t1: "a", t2: undefined, t3: "b", t4: "a" };
    const waiting = new Map<string, WaitingPaneState>();
    const names = new MachineNames(
      {
        grids$: new BehaviorSubject([]),
        findTerminalIdsByTabId: () => ["t1", "t2", "t3", "t4"],
        findHostByTerminalId: (id: string) => hosts[id],
      } as never,
      { machines$, labelOf: (id: string) => labels[id] } as never,
      {} as never,
      { changes$, stateOf: (id: string) => waiting.get(id) } as never,
    );
    const wait = (id: string, state?: WaitingPaneState) => {
      if (state) waiting.set(id, state);
      else waiting.delete(id);
      changes$.next();
    };
    return { names, labels, machines$, wait };
  }

  it("names the other machines of a tab once each, and follows a rename", () => {
    const { names, labels, machines$ } = tabOfFour();
    const said: string[] = [];
    names.forTab$("tab-1").subscribe(({ running }) => said.push(running));

    labels["a"] = "work";
    machines$.next([]);
    machines$.next([]);

    expect(said).toEqual(["office, nas", "work, nas"]);
    let ofThisMachine: MachinesOfShells | undefined;
    names.forTerminal$("t2").subscribe((machines) => (ofThisMachine = machines));
    expect(ofThisMachine).toEqual({ running: "", missing: "", why: "" });
  });

  it("says which machines are missing and why, until their shells are shown again", () => {
    const { names, wait } = tabOfFour();
    const ofTab: MachinesOfShells[] = [];
    names.forTab$("tab-1").subscribe((machines) => ofTab.push(machines));
    let ofPane: MachinesOfShells | undefined;
    names.forTerminal$("t1").subscribe((machines) => (ofPane = machines));

    wait("t3", { status: "shellGone" });
    expect(ofTab.at(-1)).toEqual({
      running: "office",
      missing: "nas",
      why: "The shell no longer runs on nas",
    });

    // One of two shells of that machine: the pane says so, the tab still has the other.
    wait("t1", { status: "connecting" });
    expect(ofPane).toEqual({ running: "", missing: "office", why: "Connecting to office" });
    expect(ofTab.at(-1)?.running).toBe("office");

    wait("t1");
    wait("t3");
    expect(ofTab.at(-1)).toEqual({ running: "office, nas", missing: "", why: "" });
    expect(ofPane?.running).toBe("office");
  });

  it("tells two machines of the same name apart", () => {
    const { names, labels, wait } = tabOfFour();
    labels["b"] = "office";
    let ofTab: MachinesOfShells | undefined;
    names.forTab$("tab-1").subscribe((machines) => (ofTab = machines));
    expect(ofTab?.running).toBe("office");

    wait("t3", { status: "connecting" });

    expect(ofTab).toEqual({
      running: "office",
      missing: "office",
      why: "Connecting to office",
    });
  });

  it("says which machines show a tab's shells, and whether that is all of them", () => {
    const grids$ = new BehaviorSubject([]);
    const runtimes$ = new Subject<void>();
    const runtimes: Record<string, { status: string; takenBy?: OtherCognoContract }> = {
      t1: { status: "running" },
      t2: { status: "running" },
    };
    const names = new MachineNames(
      {
        grids$,
        findTerminalIdsByTabId: () => ["t1", "t2"],
        findHostByTerminalId: () => "nas",
      } as never,
      {
        machines$: new BehaviorSubject([]),
        nameOfCogno: ({ name }: OtherCognoContract, host: string) => name && `${name} at ${host}`,
      } as never,
      {
        runtimes$,
        changes$: new Subject<void>(),
        get: (id: string) => ({ host: { runtime: runtimes[id] } }),
      } as never,
      {} as never,
    );
    const said: unknown[] = [];
    names.shownElsewhereForTab$("tab-1").subscribe((shown) => said.push(shown));
    const now = (id: string, status: string, takenBy?: string) => {
      runtimes[id] = { status, takenBy: takenBy ? { name: takenBy, machine: null } : undefined };
      runtimes$.next();
    };

    now("t1", "takenOver", "office");
    // The same machine again, and one that does not say what it is called.
    now("t2", "takenOver", "office");
    now("t2", "takenOver");
    now("t1", "running");
    now("t2", "running");

    expect(said).toEqual([
      undefined,
      { by: "office at nas", all: false },
      { by: "office at nas", all: true },
      { by: "office at nas, another Cogno", all: true },
      { by: "", all: false },
      undefined,
    ]);
  });
});
