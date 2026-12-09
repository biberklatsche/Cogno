import { HostError } from "@cogno/platform";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TerminalOpener } from "./terminal-opener.service";

describe("TerminalOpener", () => {
  let open: Set<string>;
  let workspaceOf: ReturnType<typeof vi.fn>;
  let selectTab: ReturnType<typeof vi.fn>;
  let focus: ReturnType<typeof vi.fn>;
  let restoreWorkspace: ReturnType<typeof vi.fn>;
  let takeBack: ReturnType<typeof vi.fn>;
  let hostOf: ReturnType<typeof vi.fn>;
  let sessionOf: ReturnType<typeof vi.fn>;
  let publish: ReturnType<typeof vi.fn>;
  let session: ReturnType<typeof vi.fn>;
  let opener: TerminalOpener;

  beforeEach(() => {
    open = new Set();
    workspaceOf = vi.fn((): string | undefined => "ws-1");
    selectTab = vi.fn();
    focus = vi.fn();
    restoreWorkspace = vi.fn().mockResolvedValue(undefined);
    takeBack = vi.fn().mockResolvedValue(false);
    hostOf = vi.fn();
    sessionOf = vi.fn();
    publish = vi.fn();
    session = vi.fn().mockResolvedValue({});
    opener = new TerminalOpener(
      {
        findTabIdByTerminalId: (id: string) => (open.has(id) ? `tab-of-${id}` : undefined),
        findWorkspaceIdentifierByTerminalId: workspaceOf,
        deferFocusTo: focus,
      } as never,
      { selectTab } as never,
      {
        getActiveWorkspace: () => ({ id: "ws-1" }),
        getWorkspaceById: (id: string) => ({ id }),
        restoreWorkspace,
      } as never,
      { takeBack } as never,
      { hostOf, sessionOf } as never,
      { publish } as never,
      { session } as never,
    );
  });

  const opened = () => publish.mock.calls.map(([action]) => action.payload);

  it("goes to the pane of an open terminal, and takes it back from another Cogno", async () => {
    open.add("t1");

    await opener.show("t1");

    expect(selectTab).toHaveBeenCalledWith("tab-of-t1");
    expect(focus).toHaveBeenCalledWith("t1");
    expect(takeBack).toHaveBeenCalledWith("t1", true);
    expect(restoreWorkspace).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
  });

  it("switches to the workspace the pane is in, the way the user does", async () => {
    open.add("t1");
    workspaceOf.mockReturnValue("ws-2");

    await opener.show("t1");

    expect(restoreWorkspace).toHaveBeenCalledWith({ id: "ws-2" });
  });

  it("opens a shell of a connected machine by its id alone", async () => {
    hostOf.mockReturnValue("office");

    await opener.show("t1");

    expect(opened()).toEqual([
      expect.objectContaining({
        pane: { terminalId: "t1", host: "office" },
        isActive: true,
        takeOver: true,
      }),
    ]);
  });

  it("opens nothing for a terminal nobody knows", async () => {
    await opener.show("gone");

    expect(publish).not.toHaveBeenCalled();
  });

  it("opens a whole tab with its splits, without the shells that are open here", async () => {
    open.add("t1");
    const half = (second: boolean) => ({ direction: "vertical", ratio: 0.3, second });
    const splits: Record<string, unknown[]> = {
      t2: [half(true), { ...half(false), direction: "horizontal" }],
      t3: [half(true), { ...half(true), direction: "horizontal" }],
    };
    sessionOf.mockImplementation((_host: string, id: string) => ({
      placement: { splits: splits[id] },
    }));

    await opener.showOf("office", ["t1", "t2", "t3"]);

    expect(opened()[0].pane).toEqual({
      splitDirection: "horizontal",
      ratio: 0.3,
      leftChild: { terminalId: "t2", host: "office" },
      rightChild: { terminalId: "t3", host: "office" },
    });
  });

  it("opens a tab for a shell of this machine that no pane has, taking it over", async () => {
    await opener.showHere("t1");
    expect(opened()).toEqual([
      expect.objectContaining({ pane: { terminalId: "t1" }, isActive: true, takeOver: true }),
    ]);

    open.add("t1");
    await opener.showHere("t1");
    expect(selectTab).toHaveBeenCalledWith("tab-of-t1");
    expect(publish).toHaveBeenCalledOnce();
  });

  it("opens no tab for a shell of this machine that ended meanwhile: a new one would start", async () => {
    const gone = new HostError("sessionNotFound", "No shell runs under t1");
    session.mockRejectedValueOnce(gone);

    await expect(opener.showHere("t1")).rejects.toBe(gone);

    expect(session).toHaveBeenCalledWith(undefined, "t1");
    expect(publish).not.toHaveBeenCalled();
  });

  it("goes to the first when all are open", async () => {
    open.add("t1").add("t2");

    await opener.showOf("office", ["t1", "t2"]);

    expect(selectTab).toHaveBeenCalledWith("tab-of-t1");
    expect(publish).not.toHaveBeenCalled();
  });
});
