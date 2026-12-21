import type { OtherCognoContract } from "@cogno/platform";
import { BehaviorSubject, Subject } from "rxjs";
import { describe, expect, it } from "vitest";
import { MachineNames } from "./machine-names.service";

describe("MachineNames", () => {
  it("names the other machines of a tab once each, and follows a rename", () => {
    const grids$ = new BehaviorSubject([]);
    const machines$ = new BehaviorSubject([]);
    const labels: Record<string, string> = { a: "office", b: "nas" };
    const names = new MachineNames(
      {
        grids$,
        findHostsByTabId: () => ["a", undefined, "b", "a"],
        findHostByTerminalId: () => undefined,
      } as never,
      { machines$, labelOf: (id: string) => labels[id] } as never,
      {} as never,
    );
    const said: string[] = [];
    names.forTab$("tab-1").subscribe((name) => said.push(name));

    labels["a"] = "work";
    machines$.next([]);
    grids$.next([]);

    expect(said).toEqual(["office, nas", "work, nas"]);
    let ofThisMachine: string | undefined;
    names.forTerminal$("t1").subscribe((name) => (ofThisMachine = name));
    expect(ofThisMachine).toBe("");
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
