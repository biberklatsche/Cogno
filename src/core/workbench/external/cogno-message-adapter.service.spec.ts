import type { DestroyRef } from "@angular/core";
import type { TerminalIpcMessage } from "@cogno/shared/domain";
import { Subject } from "rxjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CognoMessageAdapterService } from "./cogno-message-adapter.service";

describe("CognoMessageAdapterService", () => {
  let receive: (message: TerminalIpcMessage) => void;
  let dispatch: ReturnType<typeof vi.fn>;
  let replayHooks: ReturnType<typeof vi.fn>;
  let sessions$: Subject<void>;
  /** The terminals of each machine; none known while it is `undefined`. */
  let known: Record<string, string[] | undefined>;
  let openHere: Map<string, string | undefined>;

  beforeEach(() => {
    dispatch = vi.fn();
    replayHooks = vi.fn().mockResolvedValue(undefined);
    sessions$ = new Subject();
    known = {};
    openHere = new Map();
    new CognoMessageAdapterService(
      {
        register: async (listener: typeof receive) => {
          receive = listener;
          return () => undefined;
        },
      } as never,
      { dispatch } as never,
      {
        sessions$,
        knows: (host: string) => (host in known ? known[host] !== undefined : undefined),
        sessionOf: (host: string, id: string) => known[host]?.find((other) => other === id),
      } as never,
      {
        findTabIdByTerminalId: (id: string) => (openHere.has(id) ? "tab" : undefined),
        findHostByTerminalId: (id: string) => openHere.get(id),
      } as never,
      { replayHooks } as never,
      { onDestroy: () => () => undefined } as unknown as DestroyRef,
    );
  });

  const from = (host: string | null, terminalId?: string, command = "hook") =>
    receive({ command, host, ...(terminalId ? { terminalId } : {}) });
  const passedOn = () => dispatch.mock.calls.map(([message]) => message.command);

  it("passes on what this machine says at once, and asks for what was said before", async () => {
    from(null, "t1");
    expect(passedOn()).toEqual(["hook"]);
    await vi.waitFor(() => expect(replayHooks).toHaveBeenCalledOnce());
  });

  it("holds what another machine says until its shells are known, in order", () => {
    known["office"] = undefined;
    from("office", "r1", "first");
    from("office", "r1", "second");
    sessions$.next();
    expect(passedOn()).toEqual([]);

    known["office"] = ["r1"];
    from("office", "r1", "third");
    sessions$.next();
    expect(passedOn()).toEqual(["first", "second", "third"]);
  });

  it("waits for one more reading with what is said of a shell not known yet", () => {
    known["office"] = [];
    from("office", "new");
    sessions$.next();
    expect(passedOn()).toEqual([]);

    known["office"] = ["new"];
    sessions$.next();
    expect(passedOn()).toEqual(["hook"]);
  });

  it("drops what is said of a shell the machine does not have, or of one that is gone", () => {
    known["office"] = [];
    from("office", "r9");
    sessions$.next();
    sessions$.next();
    known["office"] = ["r9"];
    sessions$.next();
    expect(passedOn()).toEqual([]);

    known["mac"] = undefined;
    from("mac", "m1");
    delete known["mac"];
    sessions$.next();
    known["mac"] = ["m1"];
    sessions$.next();
    expect(passedOn()).toEqual([]);
  });

  it("lets no machine speak for a terminal of another one that is open here", () => {
    // The machine claims a shell under the id of one of this machine.
    known["office"] = ["local", "borrowed"];
    openHere.set("local", undefined);
    openHere.set("borrowed", "office");

    from("office", "local", "forged");
    from("office", "borrowed", "own");

    expect(passedOn()).toEqual(["own"]);
  });
});
