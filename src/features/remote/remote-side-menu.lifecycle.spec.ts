import { describe, expect, it, vi } from "vitest";
import type { RemoteKeepAwake } from "./remote-keep-awake.service";
import type { RemotePairingRequestPrompt } from "./remote-pairing-request.prompt";
import type { RemotePanelService } from "./remote-panel.service";
import type { RemoteReach } from "./remote-reach.service";
import { RemoteSideMenuLifecycle } from "./remote-side-menu.lifecycle";

describe("RemoteSideMenuLifecycle", () => {
  it("makes this machine reachable for paired machines only while Remote is on", () => {
    const reach = { start: vi.fn(), stop: vi.fn() };
    const listen = vi.fn();
    const stop = vi.fn();
    const keepAwake = { start: vi.fn(), stop: vi.fn() };
    const lifecycle = new RemoteSideMenuLifecycle(
      {} as RemotePanelService,
      reach as unknown as RemoteReach,
      { listen, stop } as unknown as RemotePairingRequestPrompt,
      keepAwake as unknown as RemoteKeepAwake,
    ).create();
    expect(listen).not.toHaveBeenCalled();

    lifecycle.onModeChange?.("on");
    expect(reach.start).toHaveBeenCalledOnce();
    expect(reach.stop).not.toHaveBeenCalled();
    // Another machine may ask to pair with this one, while Remote is on.
    expect(listen).toHaveBeenCalledOnce();
    // Kept awake as the config says, before anyone connects.
    expect(keepAwake.start).toHaveBeenCalledOnce();

    lifecycle.onModeChange?.("off");
    expect(reach.stop).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();
    expect(keepAwake.stop).toHaveBeenCalledOnce();
  });
});
