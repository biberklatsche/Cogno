import { BehaviorSubject } from "rxjs";
import { expect, it } from "vitest";
import { TerminalStatusAdapterService } from "./terminal-status.adapter.service";

it("says what each terminal's indicator shows: the one of the highest priority", () => {
  const face = { motif: "face", mood: "asking" };
  const equalizer = { motif: "equalizer", mood: "busy" };
  const all$ = new BehaviorSubject([
    { terminalId: "t1", indicator: face, priority: 10 },
    { terminalId: "t1", indicator: equalizer, priority: 2 },
    { terminalId: "t2", indicator: equalizer, priority: 2 },
  ]);
  let statuses: ReadonlyMap<string, unknown> = new Map();
  new TerminalStatusAdapterService({ all$ } as never).statuses$.subscribe(
    (next) => (statuses = next),
  );

  expect([...statuses]).toEqual([
    ["t1", { indicator: face, priority: 10 }],
    ["t2", { indicator: equalizer, priority: 2 }],
  ]);
});
