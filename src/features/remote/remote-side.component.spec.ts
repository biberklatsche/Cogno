import { signal } from "@angular/core";
import type { HostShells, RemoteHost } from "@cogno/core/api/remote-shells-port";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PanelFailure, RemotePanelService } from "./remote-panel.service";
import type { RemoteTreeNode } from "./remote-shell-tree";
import { RemoteSideComponent } from "./remote-side.component";

/** The component's own decisions, without its template. */
class TestableRemoteSide extends RemoteSideComponent {
  override onHost(host: RemoteHost, toggle: () => void): void {
    super.onHost(host, toggle);
  }
  override connect(node: RemoteTreeNode): void {
    super.connect(node);
  }
  override menuOf(host: RemoteHost) {
    return super.menuOf(host);
  }
  override letsNobody(host: RemoteHost): boolean {
    return super.letsNobody(host);
  }
  override newShellHint(host: RemoteHost): string {
    return super.newShellHint(host);
  }
  override pair(): Promise<void> {
    return super.pair();
  }
  override connectionWord(host: RemoteHost): string {
    return super.connectionWord(host);
  }
  override connectionHint(host: RemoteHost): string {
    return super.connectionHint(host);
  }
}

function office(overrides: Partial<RemoteHost> = {}): RemoteHost {
  return { id: "office-id", name: "office", connection: "connected", profiles: [], ...overrides };
}

describe("RemoteSideComponent", () => {
  let panel: {
    hosts: ReturnType<typeof signal<readonly RemoteHost[]>>;
    shells: ReturnType<typeof signal<ReadonlyMap<string, HostShells>>>;
    failure: ReturnType<typeof signal<PanelFailure | undefined>>;
    removeHost: ReturnType<typeof vi.fn>;
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    openShell: ReturnType<typeof vi.fn>;
    openedHere: () => readonly never[];
  };
  let confirmed: boolean;
  let agreed: boolean;
  let component: TestableRemoteSide;

  beforeEach(() => {
    panel = {
      hosts: signal<readonly RemoteHost[]>([]),
      shells: signal<ReadonlyMap<string, HostShells>>(new Map()),
      failure: signal<PanelFailure | undefined>(undefined),
      removeHost: vi.fn().mockResolvedValue(undefined),
      connect: vi.fn(),
      disconnect: vi.fn(),
      openShell: vi.fn(),
      openedHere: () => [],
    };
    component = new TestableRemoteSide(
      panel as unknown as RemotePanelService,
      {} as never,
      { open: () => ({ result: Promise.resolve(confirmed) }) } as never,
      { agreed: () => Promise.resolve(agreed) } as never,
    );
  });

  it("opens the form to pair only once the user agreed to be reachable", async () => {
    agreed = false;
    await component.pair();
    expect(component.form()).toBeNull();

    agreed = true;
    await component.pair();
    expect(component.form()).toEqual({ kind: "pair" });
  });

  const labels = (host: RemoteHost) => component.menuOf(host).map(({ label }) => label);
  const choose = (host: RemoteHost, label: string) =>
    component
      .menuOf(host)
      .find((item) => item.label === label)
      ?.action?.();
  const failed = (worthRetrying: boolean) =>
    office({ connection: "failed", failure: { message: "No", worthRetrying } });

  it("connects a machine with a click, and folds one that is connected", () => {
    const toggle = vi.fn();

    component.onHost(office({ connection: "disconnected" }), toggle);
    component.onHost(failed(true), toggle);
    expect(panel.connect).toHaveBeenCalledTimes(2);
    expect(toggle).not.toHaveBeenCalled();

    component.onHost(office(), toggle);
    expect(toggle).toHaveBeenCalledOnce();

    // On its way already, or paired no more: nothing to connect.
    component.onHost(office({ connection: "connecting" }), toggle);
    component.onHost(failed(false), toggle);
    expect(panel.connect).toHaveBeenCalledTimes(2);
    expect(toggle).toHaveBeenCalledOnce();
  });

  it("gives only a machine that is not connected the arrow that connects it", () => {
    panel.hosts.set([office({ connection: "disconnected" }), office({ id: "home-id" })]);
    const [off, on] = component.nodes() as [RemoteTreeNode, RemoteTreeNode];

    expect(component.unconnected(off)).toBe(true);
    expect(component.unconnected(on)).toBe(false);

    component.connect(off);
    expect(panel.connect).toHaveBeenCalledExactlyOnceWith("office-id");
  });

  it("says of a connection that stands which way it takes, once that is known", () => {
    expect(component.connectionWord(office())).toBe("connected");
    expect(component.connectionHint(office())).toBe("");
    expect(component.connectionWord(office({ connection: "disconnected" }))).toBe("offline");

    expect(component.connectionWord(office({ way: "direct" }))).toBe("direct");
    expect(component.connectionWord(office({ way: "relay" }))).toBe("via relay");
    expect(component.connectionHint(office({ way: "relay" }))).toContain("through the relay");
  });

  it("offers in the menu what can be done with the machine now", () => {
    expect(labels(office())).toEqual(["Disconnect", "Rename", "Remove"]);
    expect(labels(office({ connection: "connecting" }))).toEqual(["Cancel", "Rename", "Remove"]);
    expect(labels(office({ connection: "disconnected" }))).toEqual(["Connect", "Rename", "Remove"]);
    expect(labels(failed(true))).toEqual(["Connect", "Rename", "Remove"]);
    expect(labels(failed(false))).toEqual(["Rename", "Remove"]);
  });

  it("offers new shells by the profiles of the machine", () => {
    const menu = component.menuOf(office({ profiles: ["zsh", "bash"] }));
    expect(menu.slice(0, 3)).toMatchObject([
      { label: "New zsh shell" },
      { label: "New bash shell" },
      { separator: true },
    ]);

    menu[1]?.action?.();
    expect(panel.openShell).toHaveBeenCalledWith("office-id", "bash");
  });

  it("offers no new shell on a machine that is known to let nobody", () => {
    expect(component.letsNobody(office())).toBe(true);
    expect(component.newShellHint(office())).toBe(
      "New shells are off on office. Switch on feature.remote.new_shells there.",
    );

    expect(component.letsNobody(office({ profiles: ["zsh"] }))).toBe(false);
    // It has not said yet: a new shell connects it first.
    const off = office({ connection: "disconnected" });
    expect(component.letsNobody(off)).toBe(false);
    expect(component.newShellHint(off)).toBe("New shell on office");
  });

  it("says under a machine what did not work there, and above them what is about none", () => {
    panel.hosts.set([office()]);
    const under = () =>
      component.nodes()[0]?.children.map((node) => (node.kind === "status" ? node.text : ""));

    panel.failure.set({ host: "office-id", message: "The shell is gone" });
    expect(under()).toEqual(["The shell is gone", "Looking for shells..."]);
    expect(component.failure()).toBeUndefined();

    panel.failure.set({ message: "Not shown" });
    expect(under()).toEqual(["Looking for shells..."]);
    expect(component.failure()).toBe("Not shown");

    // Its machine is not among the remotes any more.
    panel.failure.set({ host: "gone-id", message: "Not removed" });
    expect(component.failure()).toBe("Not removed");
  });

  it("hangs up, and opens the form to rename", () => {
    choose(office(), "Disconnect");
    expect(panel.disconnect).toHaveBeenCalledWith("office-id");

    choose(office(), "Rename");
    expect(component.form()).toEqual({ kind: "host", host: office() });
  });

  it("removes a machine only when that is confirmed", async () => {
    confirmed = false;
    choose(office(), "Remove");
    await Promise.resolve();
    await Promise.resolve();
    expect(panel.removeHost).not.toHaveBeenCalled();

    confirmed = true;
    choose(office(), "Remove");
    await vi.waitFor(() => expect(panel.removeHost).toHaveBeenCalledWith(office()));
  });
});
