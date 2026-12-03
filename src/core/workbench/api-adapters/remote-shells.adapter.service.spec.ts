import { HostShells, RemoteHost } from "@cogno/core/api/remote-shells-port";
import { RemoteSessions } from "@cogno/core/workbench/hosts/remote-terminals.service";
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
  let sessions$: BehaviorSubject<ReadonlyMap<string, RemoteSessions>>;
  let killSession: ReturnType<typeof vi.fn>;
  let takeBack: ReturnType<typeof vi.fn>;
  let findTab: ReturnType<typeof vi.fn>;
  let navigate: ReturnType<typeof vi.fn>;
  let publish: ReturnType<typeof vi.fn>;
  let adapter: RemoteShellsAdapterService;

  beforeEach(() => {
    connections$ = new BehaviorSubject<ReadonlyMap<string, HostConnectionContract>>(new Map());
    machines$ = new BehaviorSubject<readonly PairedMachineContract[]>([office]);
    rename = vi.fn().mockResolvedValue(undefined);
    removePaired = vi.fn().mockResolvedValue(true);
    disconnect = vi.fn().mockResolvedValue(undefined);
    sessions$ = new BehaviorSubject<ReadonlyMap<string, RemoteSessions>>(new Map());
    killSession = vi.fn().mockResolvedValue(undefined);
    takeBack = vi.fn().mockResolvedValue(false);
    findTab = vi.fn();
    navigate = vi.fn().mockResolvedValue(undefined);
    publish = vi.fn();
    adapter = new RemoteShellsAdapterService(
      { connections$, connect: vi.fn(), disconnect } as never,
      {
        machines$,
        get machines() {
          return machines$.value;
        },
      } as never,
      { rename, remove: removePaired } as never,
      { killSession } as never,
      { takeBack } as never,
      { findTabIdByTerminalId: findTab } as never,
      { navigateToTerminal: navigate } as never,
      { publish } as never,
      { sessions$ } as never,
    );
  });

  it("lists the paired machines with how far their connection is", () => {
    let hosts: readonly RemoteHost[] = [];
    adapter.hosts$.subscribe((next) => (hosts = next));
    expect(hosts).toEqual([
      { id: "office-id", name: "office", connection: "disconnected", failure: undefined },
    ]);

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
          { attached: { to: "otherClient", by: "lars-laptop" } },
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

  describe("showing a shell here", () => {
    it("opens a tab for a shell no pane here shows; the pane asks for it itself", async () => {
      await adapter.show("office", "t1");

      // The user asked for it here: the new pane takes it from whoever shows it.
      expect(publish).toHaveBeenCalledWith({
        type: "CreateTab",
        payload: expect.objectContaining({
          terminalId: "t1",
          host: "office",
          isActive: true,
          takeOver: true,
        }),
      });
    });

    it("goes to the pane that shows it already", async () => {
      findTab.mockReturnValue("tab-1");

      await adapter.show("office", "t1");

      expect(navigate).toHaveBeenCalledWith("t1");
      expect(publish).not.toHaveBeenCalled();
    });

    it("takes a shell back that another Cogno shows, and waits until it is here", async () => {
      takeBack.mockResolvedValue(true);
      findTab.mockReturnValue("tab-1");

      await adapter.show("office", "t1");

      expect(takeBack).toHaveBeenCalledWith("t1", true);
      expect(navigate).not.toHaveBeenCalled();
      expect(publish).not.toHaveBeenCalled();
    });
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
