import { signal } from "@angular/core";
import type { HostShells, RemoteHost } from "@cogno/core/api/remote-shells-port";
import type { Opener } from "@cogno/platform";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RemotePanelService } from "./remote-panel.service";
import { RemoteSideComponent } from "./remote-side.component";

/** The component's own decisions, without its template. */
class TestableRemoteSide extends RemoteSideComponent {
  override onHost(host: RemoteHost, toggle: () => void): void {
    super.onHost(host, toggle);
  }
  override menuOf(host: RemoteHost, profiles: readonly string[] = []) {
    return super.menuOf(host, profiles);
  }
}

function office(overrides: Partial<RemoteHost> = {}): RemoteHost {
  return { id: "office-id", name: "office", connection: "connected", ...overrides };
}

describe("RemoteSideComponent", () => {
  let panel: {
    hosts: ReturnType<typeof signal<readonly RemoteHost[]>>;
    shells: ReturnType<typeof signal<ReadonlyMap<string, HostShells>>>;
    failure: ReturnType<typeof signal<string | undefined>>;
    removeHost: ReturnType<typeof vi.fn>;
    connect: ReturnType<typeof vi.fn>;
    disconnect: ReturnType<typeof vi.fn>;
    openShell: ReturnType<typeof vi.fn>;
    openedHere: () => readonly never[];
  };
  let confirmed: boolean;
  let component: TestableRemoteSide;

  beforeEach(() => {
    panel = {
      hosts: signal<readonly RemoteHost[]>([]),
      shells: signal<ReadonlyMap<string, HostShells>>(new Map()),
      failure: signal<string | undefined>(undefined),
      removeHost: vi.fn().mockResolvedValue(undefined),
      connect: vi.fn(),
      disconnect: vi.fn(),
      openShell: vi.fn(),
      openedHere: () => [],
    };
    component = new TestableRemoteSide(
      panel as unknown as RemotePanelService,
      { openUrl: vi.fn() } as unknown as Opener,
      {} as never,
      { open: () => ({ result: Promise.resolve(confirmed) }) } as never,
    );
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

  it("offers in the menu what can be done with the machine now", () => {
    expect(labels(office())).toEqual(["Disconnect", "Rename", "Remove"]);
    expect(labels(office({ connection: "connecting" }))).toEqual(["Cancel", "Rename", "Remove"]);
    expect(labels(office({ connection: "disconnected" }))).toEqual(["Connect", "Rename", "Remove"]);
    expect(labels(failed(true))).toEqual(["Connect", "Rename", "Remove"]);
    expect(labels(failed(false))).toEqual(["Rename", "Remove"]);
  });

  it("offers new shells by the profiles of the machine", () => {
    const menu = component.menuOf(office(), ["zsh", "bash"]);
    expect(menu.slice(0, 3)).toMatchObject([
      { label: "New zsh shell" },
      { label: "New bash shell" },
      { separator: true },
    ]);

    menu[1]?.action?.();
    expect(panel.openShell).toHaveBeenCalledWith("office-id", "bash");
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
