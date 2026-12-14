import { TerminalPlacement } from "@cogno/core/api/terminal-placement-port";
import { SessionFact } from "@cogno/core/session/session-facts";
import { BehaviorSubject, Subject } from "rxjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionPlacementPublisher } from "./session-placement.publisher";

type FakeSession = {
  terminalId: string;
  host: {
    runtime$: BehaviorSubject<{ status: string }>;
    runtime: { status: string };
    facts$: Subject<SessionFact>;
    state: { cwd?: string; title?: string; shellContext: { host?: string } };
  };
};

function fakeSession(terminalId: string, remoteHost?: string): FakeSession {
  const runtime$ = new BehaviorSubject({ status: "starting" });
  return {
    terminalId,
    host: {
      runtime$,
      get runtime() {
        return runtime$.value;
      },
      facts$: new Subject<SessionFact>(),
      state: { cwd: undefined, title: undefined, shellContext: { host: remoteHost } },
    },
  };
}

const split = { direction: "vertical", ratio: 0.5, second: true };

/** In the workspace `name`, in the third tab of it. */
function placedIn(name: string): Partial<TerminalPlacement> {
  return {
    workspaceId: `ws-${name}`,
    workspaceName: name,
    workspaceColor: "blue",
    workspacePosition: 1,
    tabTitle: "build",
    tabIndex: 2,
  };
}

describe("SessionPlacementPublisher", () => {
  let entries: FakeSession[];
  let registryChanges: Subject<void>;
  let registryFacts: Subject<{ terminalId: string; fact: SessionFact }>;
  let registryRuntimes: Subject<{ terminalId: string; runtime: { status: string } }>;
  let placementChanges: Subject<void>;
  let placement: Partial<TerminalPlacement> | undefined;
  let openedBy: { byYou: boolean } | null;
  let place: ReturnType<typeof vi.fn>;

  function start(session: FakeSession): void {
    session.host.runtime$.next({ status: "running" });
  }

  beforeEach(() => {
    vi.useFakeTimers();
    entries = [];
    registryFacts = new Subject();
    registryRuntimes = new Subject();
    registryChanges = new Subject();
    placementChanges = new Subject();
    placement = placedIn("Cogno");
    openedBy = null;
    place = vi.fn().mockResolvedValue(undefined);
    new SessionPlacementPublisher(
      {
        get entries() {
          return entries;
        },
        has: (terminalId: string) => entries.some((entry) => entry.terminalId === terminalId),
        changes$: registryChanges,
        facts$: registryFacts,
        runtimes$: registryRuntimes,
      } as never,
      { getPlacement: () => placement, changes$: placementChanges } as never,
      { findTabIdByTerminalId: () => "tab-1", findSplitsByTerminalId: () => [split] } as never,
      { sessionOf: () => ({ openedBy }) } as never,
      { place } as never,
      { onDestroy: vi.fn() } as never,
    );
  });

  afterEach(() => vi.useRealTimers());

  /** Registers the session, as the registry does: its runtime is followed from then on. */
  function add(session: FakeSession): FakeSession {
    entries.push(session);
    session.host.runtime$.subscribe((runtime) =>
      registryRuntimes.next({ terminalId: session.terminalId, runtime }),
    );
    registryChanges.next();
    return session;
  }

  it("says where a shell sits once it runs, and not before", () => {
    const session = add(fakeSession("t1"));
    vi.advanceTimersByTime(1000);
    expect(place).not.toHaveBeenCalled();

    session.host.state.cwd = "/home/lars/cogno";
    start(session);
    vi.advanceTimersByTime(1000);

    expect(place).toHaveBeenCalledExactlyOnceWith(
      "t1",
      {
        workspace: { id: "ws-Cogno", name: "Cogno", position: 1, color: "blue" },
        tab: { id: "tab-1", title: "build", position: 2 },
        splits: [split],
        title: undefined,
        directory: "/home/lars/cogno",
      },
      undefined,
    );
  });

  it("says it again when title, directory or place changed, and only then", () => {
    const session = add(fakeSession("t1"));
    start(session);
    vi.advanceTimersByTime(1000);
    place.mockClear();

    session.host.state.title = "vim";
    registryFacts.next({ terminalId: "t1", fact: { type: "titleChanged", title: "vim" } });
    vi.advanceTimersByTime(1000);
    expect(place).toHaveBeenLastCalledWith(
      "t1",
      expect.objectContaining({ title: "vim" }),
      undefined,
    );

    session.host.state.cwd = "/tmp";
    registryFacts.next({ terminalId: "t1", fact: { type: "cwdReported", cwd: "/tmp" } });
    vi.advanceTimersByTime(1000);
    expect(place).toHaveBeenLastCalledWith(
      "t1",
      expect.objectContaining({ directory: "/tmp" }),
      undefined,
    );

    placement = placedIn("Other");
    placementChanges.next();
    vi.advanceTimersByTime(1000);
    expect(place).toHaveBeenLastCalledWith(
      "t1",
      expect.objectContaining({
        workspace: { id: "ws-Other", name: "Other", position: 1, color: "blue" },
      }),
      undefined,
    );
    expect(place).toHaveBeenCalledTimes(3);

    // Something moved, but not this shell.
    placementChanges.next();
    vi.advanceTimersByTime(1000);
    expect(place).toHaveBeenCalledTimes(3);
  });

  it("goes on placing a shell that another machine shows: it belongs here", () => {
    const session = add(fakeSession("t1"));
    start(session);
    vi.advanceTimersByTime(1000);
    session.host.runtime$.next({ status: "takenOver" });
    place.mockClear();

    placement = placedIn("Renamed");
    placementChanges.next();
    vi.advanceTimersByTime(1000);

    expect(place).toHaveBeenCalledOnce();
  });

  it("leaves the placement of a shell of another machine to the Cogno it belongs to", () => {
    start(add(fakeSession("t1", "office")));
    vi.advanceTimersByTime(1000);

    expect(place).not.toHaveBeenCalled();
  });

  it("says title and directory of a shell it opened on another machine, no more", () => {
    const session = add(fakeSession("t1", "office"));
    session.host.state.cwd = "/srv";
    start(session);
    vi.advanceTimersByTime(1000);
    expect(place).not.toHaveBeenCalled();

    // The machine says only now whose it is.
    openedBy = { byYou: true };
    placementChanges.next();
    vi.advanceTimersByTime(1000);

    expect(place).toHaveBeenCalledExactlyOnceWith(
      "t1",
      { splits: [], title: undefined, directory: "/srv" },
      "office",
    );
  });

  it("says a placement again that did not arrive", async () => {
    place.mockRejectedValueOnce(new Error("Unknown terminal"));
    start(add(fakeSession("t1")));
    await vi.advanceTimersByTimeAsync(1000);

    placementChanges.next();
    await vi.advanceTimersByTimeAsync(1000);

    expect(place).toHaveBeenCalledTimes(2);
  });

  it("places a shell anew that was started again under the same id", () => {
    const session = add(fakeSession("t1"));
    start(session);
    vi.advanceTimersByTime(1000);
    expect(place).toHaveBeenCalledOnce();

    // The shell ended and the user started a new one in the same session:
    // the host knows nothing of where that one sits.
    session.host.runtime$.next({ status: "exited" });
    session.host.runtime$.next({ status: "starting" });
    start(session);
    vi.advanceTimersByTime(1000);

    expect(place).toHaveBeenCalledTimes(2);
  });

  it("lets go of a session that is gone", () => {
    const session = add(fakeSession("t1"));
    start(session);
    vi.advanceTimersByTime(1000);
    place.mockClear();

    entries = [];
    registryChanges.next();
    registryFacts.next({ terminalId: "t1", fact: { type: "titleChanged", title: "late" } });
    vi.advanceTimersByTime(1000);

    expect(place).not.toHaveBeenCalled();
  });
});
