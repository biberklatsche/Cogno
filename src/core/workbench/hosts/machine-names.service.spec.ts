import { BehaviorSubject } from "rxjs";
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
});
