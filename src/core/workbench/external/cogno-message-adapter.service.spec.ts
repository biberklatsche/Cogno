import type { DestroyRef } from "@angular/core";
import type { KnownSessions } from "@cogno/core/workbench/hosts/sessions-reading";
import type { TerminalIpcMessage } from "@cogno/shared/domain";
import { BehaviorSubject } from "rxjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CognoMessageAdapterService } from "./cogno-message-adapter.service";

describe("CognoMessageAdapterService", () => {
  let receive: (message: TerminalIpcMessage) => void;
  let dispatch: ReturnType<typeof vi.fn>;
  let replayHooks: ReturnType<typeof vi.fn>;
  let sessions$: BehaviorSubject<ReadonlyMap<string, KnownSessions>>;
  let openHere: Map<string, string | undefined>;

  beforeEach(() => {
    dispatch = vi.fn();
    replayHooks = vi.fn().mockResolvedValue(undefined);
    sessions$ = new BehaviorSubject<ReadonlyMap<string, KnownSessions>>(new Map());
    openHere = new Map();
    const known = (host: string) => sessions$.value.get(host);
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
        known,
        sessionOf: (host: string, id: string) => {
          const of = known(host);
          return of?.status === "loaded" ? of.sessions.find((s) => s.terminalId === id) : undefined;
        },
      } as never,
      {
        findTabIdByTerminalId: (id: string) => (openHere.has(id) ? "tab" : undefined),
        findHostByTerminalId: (id: string) => openHere.get(id),
      } as never,
      { replayHooks } as never,
      { onDestroy: () => () => undefined } as unknown as DestroyRef,
    );
  });

  /** What each machine says now: its terminals, `undefined` while it is read. */
  const read = (hosts: Record<string, string[] | undefined>) => {
    const next = new Map<string, KnownSessions>(sessions$.value);
    for (const [host, ids] of Object.entries(hosts)) {
      next.set(
        host,
        ids
          ? { status: "loaded", sessions: ids.map((terminalId) => ({ terminalId })) as never }
          : { status: "loading" },
      );
    }
    sessions$.next(next);
  };
  const from = (host: string | null, terminalId?: string, command = "hook") =>
    receive({ command, host, ...(terminalId ? { terminalId } : {}) });
  const passedOn = () => dispatch.mock.calls.map(([message]) => message.command);

  it("passes on what this machine says of this window's terminals, and what names none", async () => {
    openHere.set("t1", undefined);
    openHere.set("borrowed", "office");
    from(null, "t1", "own");
    from(null, undefined, "unnamed");
    // Of a shell another window has, or none: it is not placed here.
    from(null, "elsewhere", "foreign");
    from(null, "borrowed", "not this machine's");

    expect(passedOn()).toEqual(["own", "unnamed"]);
    await vi.waitFor(() => expect(replayHooks).toHaveBeenCalledOnce());
  });

  it("holds what another machine says until its shells are known, in order", () => {
    read({ office: undefined });
    from("office", "r1", "first");
    from("office", "r1", "second");
    expect(passedOn()).toEqual([]);

    read({ office: ["r1"] });
    from("office", "r1", "third");
    expect(passedOn()).toEqual(["first", "second", "third"]);
  });

  it("holds what comes before this window knows that the machine is connected", () => {
    from("office", "r1");
    read({ mac: ["m1"] });

    read({ office: ["r1"] });
    expect(passedOn()).toEqual(["hook"]);
  });

  it("waits for the next reading of that machine with a shell not known yet", () => {
    read({ office: [], mac: [] });
    from("office", "new");
    // Another machine is read in between, more than once.
    read({ mac: [] });
    read({ mac: ["m1"] });
    expect(passedOn()).toEqual([]);

    read({ office: ["new"] });
    expect(passedOn()).toEqual(["hook"]);
  });

  it("drops what is said of a shell the machine does not have, or of one that is gone", () => {
    read({ office: [] });
    from("office", "r9");
    read({ office: [] });
    read({ office: ["r9"] });
    expect(passedOn()).toEqual([]);

    read({ mac: undefined });
    from("mac", "m1");
    sessions$.next(new Map());
    read({ mac: ["m1"] });
    expect(passedOn()).toEqual([]);
  });

  it("lets no machine speak for a terminal of another one that is open here", () => {
    // The machine claims a shell under the id of one of this machine.
    read({ office: ["local", "borrowed"] });
    openHere.set("local", undefined);
    openHere.set("borrowed", "office");

    from("office", "local", "forged");
    from("office", "borrowed", "own");

    expect(passedOn()).toEqual(["own"]);
  });
});
