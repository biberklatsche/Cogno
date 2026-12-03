import { SeenSessionContract } from "@cogno/platform";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TauriMockFactory } from "../../../__test__/mocks/tauri-mock.factory";
import { ShellsOpenedHere } from "./shells-opened-here.service";

describe("ShellsOpenedHere", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("reads this machine's shells while somebody looks, and keeps those others opened", async () => {
    const own = TauriMockFactory.createSessionInfo("own") as SeenSessionContract;
    const opened = { ...own, terminalId: "t1", openedBy: { machine: "m", byYou: false } };
    let changed!: (host: string | undefined) => void;
    const unlisten = vi.fn();
    const sessions = vi.fn().mockResolvedValue([own, opened]);
    const service = new ShellsOpenedHere({
      sessions,
      onSessionsChanged: async (listener: typeof changed) => {
        changed = listener;
        return unlisten;
      },
    } as never);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sessions).not.toHaveBeenCalled();

    const seen: string[][] = [];
    const looking = service.sessions$.subscribe((next) =>
      seen.push(next.map(({ terminalId }) => terminalId)),
    );
    await vi.advanceTimersByTimeAsync(1000);
    expect(sessions).toHaveBeenCalledExactlyOnceWith(undefined);
    expect(seen).toEqual([["t1"]]);

    // Those of another machine are no business of this.
    changed("office");
    await vi.advanceTimersByTimeAsync(1000);
    expect(sessions).toHaveBeenCalledOnce();
    changed(undefined);
    await vi.advanceTimersByTimeAsync(1000);
    expect(sessions).toHaveBeenCalledTimes(2);

    looking.unsubscribe();
    await vi.advanceTimersByTimeAsync(0);
    expect(unlisten).toHaveBeenCalledOnce();
  });
});
