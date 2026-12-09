import { BehaviorSubject } from "rxjs";
import { expect, it, vi } from "vitest";
import { OpenedHereAdapterService } from "./opened-here.adapter.service";

it("lists the shells paired machines opened here by machine, as those are called, and shows or ends one", async () => {
  const machines$ = new BehaviorSubject([
    { name: "office", endpointId: "office-id" },
    { name: "laptop", endpointId: "laptop-id" },
  ]);
  const session = (terminalId: string, machine: string) => ({
    terminalId,
    placement: { splits: [] },
    attached: { to: "nowhere" },
    openedBy: { machine, byYou: false },
  });
  const sessions$ = new BehaviorSubject([
    session("t1", "laptop-id"),
    session("t2", "office-id"),
    session("t3", "laptop-id"),
  ]);
  const showHere = vi.fn().mockResolvedValue(undefined);
  const killSession = vi.fn().mockResolvedValue(undefined);
  const adapter = new OpenedHereAdapterService(
    {
      machines$,
      labelOf: (id: string) => machines$.value.find((m) => m.endpointId === id)?.name ?? id,
    } as never,
    { showHere } as never,
    { killSession } as never,
    { sessions$ } as never,
  );
  let opened: readonly { machine: string; shells: readonly { terminalId: string }[] }[] = [];
  adapter.openedHere$.subscribe((next) => (opened = next));

  expect(
    opened.map(({ machine, shells }) => [machine, shells.map((shell) => shell.terminalId)]),
  ).toEqual([
    ["laptop", ["t1", "t3"]],
    ["office", ["t2"]],
  ]);
  await adapter.show("t1");
  expect(showHere).toHaveBeenCalledWith("t1");
  await adapter.end("t1");
  expect(killSession).toHaveBeenCalledWith(undefined, "t1");
});
