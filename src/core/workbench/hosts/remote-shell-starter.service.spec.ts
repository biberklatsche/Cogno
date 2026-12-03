import { HostError } from "@cogno/platform";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { RemoteShellStarter } from "./remote-shell-starter.service";

describe("RemoteShellStarter", () => {
  let startShell: ReturnType<typeof vi.fn>;
  let connect: ReturnType<typeof vi.fn>;
  let showOf: ReturnType<typeof vi.fn>;
  let split: ReturnType<typeof vi.fn>;
  let inActiveTab: boolean;
  let publish: ReturnType<typeof vi.fn>;
  let starter: RemoteShellStarter;

  beforeEach(() => {
    startShell = vi.fn().mockResolvedValue("new");
    connect = vi.fn().mockResolvedValue({ os: "linux" });
    showOf = vi.fn().mockResolvedValue(undefined);
    split = vi.fn();
    inActiveTab = true;
    publish = vi.fn();
    starter = new RemoteShellStarter(
      { startShell } as never,
      { connect } as never,
      { labelOf: () => "office" } as never,
      { showOf } as never,
      {
        findHostByTerminalId: (id: string) => (id === "t1" ? "office-id" : undefined),
        isPaneInActiveTab: () => inActiveTab,
        split,
      } as never,
      { get: () => ({ host: { state: { cwd: "/srv" } } }) } as never,
      { publish } as never,
    );
  });

  const off = new HostError("newShellsOff", "This machine lets others open no new shells");

  it("connects, has the machine start a shell and shows it", async () => {
    await starter.open("office-id", "zsh");

    expect(connect).toHaveBeenCalledWith("office-id");
    expect(startShell).toHaveBeenCalledWith("office-id", { profile: "zsh" });
    expect(showOf).toHaveBeenCalledWith("office-id", ["new"]);
  });

  it("says which setting keeps it from opening one", async () => {
    startShell.mockRejectedValue(off);

    await expect(starter.open("office-id")).rejects.toThrow(
      "New shells are off on office (remote.new_shells)",
    );
    expect(showOf).not.toHaveBeenCalled();
  });

  it("splits with a shell on the same machine, in the same folder", async () => {
    await starter.split("t1", "vertical", "r");

    expect(startShell).toHaveBeenCalledWith("office-id", { workingDir: "/srv" });
    expect(split).toHaveBeenCalledWith("t1", "vertical", "r", {
      terminalId: "new",
      host: "office-id",
    });
  });

  it("shows the shell in a tab when the pane is out of sight by then", async () => {
    inActiveTab = false;

    await starter.split("t1", "vertical", "r");

    expect(split).not.toHaveBeenCalled();
    expect(showOf).toHaveBeenCalledWith("office-id", ["new"]);
  });

  it("splits nothing and says why when there is no new shell", async () => {
    startShell.mockRejectedValue(off);

    await starter.split("t1", "vertical", "r");

    expect(split).not.toHaveBeenCalled();
    expect(publish).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "Notification",
        payload: expect.objectContaining({
          header: "No new shell on office",
          body: "New shells are off on office (remote.new_shells)",
        }),
      }),
    );
  });

  it("leaves a pane of this machine alone", async () => {
    await starter.split("local", "vertical", "r");

    expect(startShell).not.toHaveBeenCalled();
  });
});
