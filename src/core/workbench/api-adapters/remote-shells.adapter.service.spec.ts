import { HostShells, RemoteHost } from "@cogno/core/api/remote-shells-port";
import { KnownSessions } from "@cogno/core/workbench/hosts/sessions-reading";
import {
  HostError,
  PairedMachineContract,
  SeenSessionContract,
  SessionPlacementContract,
} from "@cogno/platform";
import { HostConnectionContract } from "@cogno/platform/hosts";
import { BehaviorSubject } from "rxjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RemoteShellsAdapterService } from "./remote-shells.adapter.service";

const laptop: PairedMachineContract = { name: "laptop", endpointId: "laptop-id" };
const office: PairedMachineContract = { name: "office", endpointId: "office-id" };

describe("RemoteShellsAdapterService", () => {
  let connections$: BehaviorSubject<ReadonlyMap<string, HostConnectionContract>>;
  let machines$: BehaviorSubject<readonly PairedMachineContract[]>;
  let rename: ReturnType<typeof vi.fn>;
  let removePaired: ReturnType<typeof vi.fn>;
  let disconnect: ReturnType<typeof vi.fn>;
  let sessions$: BehaviorSubject<ReadonlyMap<string, KnownSessions>>;
  let killSession: ReturnType<typeof vi.fn>;
  let showOf: ReturnType<typeof vi.fn>;
  let showHere: ReturnType<typeof vi.fn>;
  let open: ReturnType<typeof vi.fn>;
  let setNewShells: ReturnType<typeof vi.fn>;
  let adapter: RemoteShellsAdapterService;

  beforeEach(() => {
    connections$ = new BehaviorSubject<ReadonlyMap<string, HostConnectionContract>>(new Map());
    machines$ = new BehaviorSubject<readonly PairedMachineContract[]>([office]);
    rename = vi.fn().mockResolvedValue(undefined);
    removePaired = vi.fn().mockResolvedValue(true);
    disconnect = vi.fn().mockResolvedValue(undefined);
    sessions$ = new BehaviorSubject<ReadonlyMap<string, KnownSessions>>(new Map());
    killSession = vi.fn().mockResolvedValue(undefined);
    showOf = vi.fn().mockResolvedValue(undefined);
    showHere = vi.fn().mockResolvedValue(undefined);
    open = vi.fn().mockResolvedValue(undefined);
    setNewShells = vi.fn();
    adapter = new RemoteShellsAdapterService(
      { connections$ } as never,
      {
        machines$,
        labelOf: (id: string) => machines$.value.find((m) => m.endpointId === id)?.name,
        get machines() {
          return machines$.value;
        },
      } as never,
      { rename, remove: removePaired } as never,
      { killSession, disconnect, connect: vi.fn() } as never,
      { showOf, showHere } as never,
      { open } as never,
      { setNewShells } as never,
      { sessions$ } as never,
    );
  });

  it("lets paired machines open new shells here as the Remote feature says", () => {
    adapter.offerNewShells(true);

    expect(setNewShells).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("lists the paired machines with how far their connection is", () => {
    let hosts: readonly RemoteHost[] = [];
    adapter.hosts$.subscribe((next) => (hosts = next));
    expect(hosts).toEqual([
      {
        id: "office-id",
        name: "office",
        connection: "disconnected",
        profiles: [],
      },
    ]);

    const connected = { status: "connected" as const, statusShared: null, profiles: ["zsh"] };
    connections$.next(new Map([["office-id", { ...connected, way: null }]]));
    expect(hosts[0]).toMatchObject({ connection: "connected", profiles: ["zsh"], way: undefined });

    // The way the connection takes, once it said so and whenever it changes.
    connections$.next(new Map([["office-id", { ...connected, way: "relay" }]]));
    expect(hosts[0]?.way).toBe("relay");
    connections$.next(new Map([["office-id", { ...connected, way: "direct" }]]));
    expect(hosts[0]?.way).toBe("direct");

    connections$.next(
      new Map([
        [
          "office-id",
          { status: "failed", failure: { code: "connectFailed", message: "No route to host" } },
        ],
      ]),
    );
    expect(hosts[0]).toMatchObject({
      connection: "failed",
      failure: { message: "No route to host", worthRetrying: true },
    });

    connections$.next(
      new Map([
        [
          "office-id",
          {
            status: "failed",
            failure: { code: "notPaired", message: "Not paired any more" },
          },
        ],
      ]),
    );
    // Connecting again fails the same way until the machines are paired again.
    expect(hosts[0]).toMatchObject({ failure: { worthRetrying: false } });

    machines$.next([office, { name: "nas", endpointId: "b" }]);
    expect(hosts.map(({ name }) => name)).toEqual(["office", "nas"]);

    machines$.next([]);
    expect(hosts).toEqual([]);
  });

  describe("a paired machine", () => {
    beforeEach(() => machines$.next([office, laptop]));

    it("is renamed in the pairing, whatever the name; its connection stays", async () => {
      await adapter.renameHost("laptop-id", " office ");

      // Whether that is a name, the app says.
      expect(rename).toHaveBeenCalledWith("laptop-id", " office ");
      // It is known by its id: what stands, and its panes, are untouched.
      expect(disconnect).not.toHaveBeenCalled();
    });

    it("is hung up on and removed from the pairing, and says whether that machine heard", async () => {
      await expect(adapter.removeHost("laptop-id")).resolves.toBe(true);
      expect(disconnect).toHaveBeenCalledWith("laptop-id");
      expect(removePaired).toHaveBeenCalledWith("laptop-id");

      removePaired.mockResolvedValue(false);
      await expect(adapter.removeHost("laptop-id")).resolves.toBe(false);
    });
  });

  describe("the shells of a machine", () => {
    function session(
      terminalId: string,
      placement: Partial<SessionPlacementContract> = {},
      overrides: Partial<SeenSessionContract> = {},
    ): SeenSessionContract {
      return {
        terminalId,
        placement: { splits: [], ...placement },
        profile: {
          shell_type: "PowerShell",
          inject_cogno_cli: true,
          enable_shell_integration: true,
          load_user_rc: true,
        },
        size: { cols: 80, rows: 24 },
        attached: { to: "nowhere" },
        openedBy: null,
        shownInThisWindow: false,
        ...overrides,
      };
    }

    /** What the port says of the office, with these sessions there. */
    function shellsOf(...sessions: SeenSessionContract[]) {
      sessions$.next(new Map([["office", { status: "loaded", sessions }]]));
      let known: HostShells | undefined;
      adapter.shells$.subscribe((shells) => (known = shells.get("office"))).unsubscribe();
      return known?.status === "loaded" ? known.shells : [];
    }

    it("come in the words of the Cogno they belong to", () => {
      const workspace = { id: "ws", name: "Cogno", position: 0 };
      const tab = { id: "tab", title: "build", position: 0 };
      const [shell] = shellsOf(
        session(
          "t1",
          { workspace, tab, title: null, directory: "C:\\dev" },
          { attached: { to: "otherClient", by: "lars-laptop", owner: false } },
        ),
      );

      expect(shell).toMatchObject({
        terminalId: "t1",
        workspace: { id: "ws", name: "Cogno" },
        tab: { id: "tab", title: "build" },
        title: undefined,
        directory: "C:\\dev",
        shown: "otherCogno",
        shownBy: "lars-laptop",
      });
    });

    it("come in the order of the Cogno they belong to", () => {
      const at = (workspace: number, tab: number, ...seconds: boolean[]) => ({
        // The ids say nothing of the order.
        workspace: { id: `ws-${9 - workspace}`, name: "Cogno", position: workspace },
        tab: { id: `tab-${9 - tab}`, title: "zsh", position: tab },
        splits: seconds.map((second) => ({ direction: "vertical" as const, ratio: 0.5, second })),
      });
      const shells = shellsOf(
        session("unplaced"),
        session("w1", at(1, 0)),
        session("right-bottom", at(0, 1, true, true)),
        session("left", at(0, 1, false)),
        session("right-top", at(0, 1, true, false)),
        session("first", at(0, 0)),
      );

      expect(shells.map(({ terminalId }) => terminalId)).toEqual([
        "first",
        "left",
        "right-top",
        "right-bottom",
        "w1",
        "unplaced",
      ]);
    });

    it("come in the same order whichever way they were listed", () => {
      const splits = (...seconds: boolean[]) => ({
        splits: seconds.map((second) => ({ direction: "vertical" as const, ratio: 0.5, second })),
      });
      // The ids alone would order them the other way round.
      const whole = session("z-whole", splits());
      const second = session("a-second", splits(true));

      const order = (...sessions: SeenSessionContract[]) =>
        shellsOf(...sessions).map(({ terminalId }) => terminalId);

      expect(order(whole, second)).toEqual(["z-whole", "a-second"]);
      expect(order(second, whole)).toEqual(["z-whole", "a-second"]);
    });

    it("tell the Cogno they belong to from yet another one", () => {
      const by = (owner: boolean) => ({
        attached: { to: "otherClient" as const, by: "pc", owner },
      });
      const shells = shellsOf(session("t1", {}, by(true)), session("t2", {}, by(false)));

      expect(shells.map(({ shown }) => shown)).toEqual(["itsCogno", "otherCogno"]);
    });

    it("say whether they were opened from here or from yet another machine", () => {
      const by = (byYou: boolean) => ({ openedBy: { machine: "m", byYou } });
      const shells = shellsOf(
        session("t1"),
        session("t2", {}, by(true)),
        session("t3", {}, by(false)),
      );

      expect(shells.map(({ openedFrom }) => openedFrom)).toEqual([undefined, "here", "elsewhere"]);
    });

    it("tell this window from the other windows of this Cogno", () => {
      // The app says which of its windows shows a shell.
      const here = { attached: { to: "thisClient" as const } };
      const shells = shellsOf(
        session("t1", {}, { ...here, shownInThisWindow: true }),
        session("t2", {}, here),
      );

      expect(shells.map(({ shown }) => shown)).toEqual(["thisWindow", "otherWindow"]);
    });
  });

  it("opens a new shell by a profile", async () => {
    await adapter.open("office", "zsh");

    expect(open).toHaveBeenCalledWith("office", "zsh");
  });

  it("shows shells here, whoever shows them now", async () => {
    await adapter.show("office", ["t1", "t2"]);

    expect(showOf).toHaveBeenCalledWith("office", ["t1", "t2"]);
  });

  it("ends a shell on its machine", async () => {
    await adapter.end("office", "t1");

    expect(killSession).toHaveBeenCalledWith("office", "t1");
  });

  it("takes a shell that ended already as ended, and any other failure as one", async () => {
    killSession.mockRejectedValueOnce(new HostError("sessionNotFound", "gone"));
    await expect(adapter.end("office", "t1")).resolves.toBeUndefined();

    killSession.mockRejectedValueOnce(new HostError("notConnected", "not connected"));
    await expect(adapter.end("office", "t1")).rejects.toMatchObject({ code: "notConnected" });
  });
});
