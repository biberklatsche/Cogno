import { signal } from "@angular/core";
import type { ApplicationConfigurationPort } from "@cogno/core/api/application-configuration-port";
import type { RemoteHost } from "@cogno/core/api/remote-shells-port";
import { DialogRef, type DialogService } from "@cogno/shared/ui";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { RemotePanelService } from "./remote-panel.service";
import { RemoteReachablePrompt } from "./remote-reachable.prompt";

describe("RemoteReachablePrompt", () => {
  let hosts: ReturnType<typeof signal<readonly RemoteHost[]>>;
  let relay: string | undefined;
  let open: ReturnType<typeof vi.fn>;
  let dialog: DialogRef<boolean>;
  let prompt: RemoteReachablePrompt;

  beforeEach(() => {
    hosts = signal<readonly RemoteHost[]>([]);
    relay = "https://relay.cogno.rocks";
    open = vi.fn(() => {
      dialog = new DialogRef<boolean>(1, () => undefined);
      return dialog;
    });
    prompt = new RemoteReachablePrompt(
      { hosts } as unknown as RemotePanelService,
      {
        getConfiguration: () => ({ feature: { remote: { relay } } }),
      } as unknown as ApplicationConfigurationPort,
      { open } as unknown as DialogService,
    );
  });

  it("asks nothing while a machine is paired: this one is reachable already", async () => {
    hosts.set([{ id: "office-id", name: "office", connection: "disconnected", profiles: [] }]);

    expect(await prompt.agreed()).toBe(true);
    expect(open).not.toHaveBeenCalled();
  });

  it("asks with no machine paired, and goes on only when the user agrees", async () => {
    const answer = prompt.agreed();
    dialog.close(true);
    expect(await answer).toBe(true);

    // Nothing is kept: paired with nobody, the user is asked again.
    const again = prompt.agreed();
    expect(open).toHaveBeenCalledTimes(2);
    dialog.close(false);
    expect(await again).toBe(false);
  });

  it("takes a dialog closed any other way as a no", async () => {
    const answer = prompt.agreed();
    dialog.close();

    expect(await answer).toBe(false);
  });

  it("asks once, however often pairing is asked for meanwhile", async () => {
    const first = prompt.agreed();
    const second = prompt.agreed();
    dialog.close(true);

    expect(await Promise.all([first, second])).toEqual([true, true]);
    expect(open).toHaveBeenCalledOnce();
  });

  it("names the relay this machine connects to", () => {
    void prompt.agreed();
    expect(open.mock.calls[0][1].data).toEqual({ relay: "relay.cogno.rocks" });
    dialog.close(false);
  });

  it("names no relay when only the local network is reached", () => {
    relay = "off";

    void prompt.agreed();

    expect(open.mock.calls[0][1].data).toEqual({ relay: undefined });
  });
});
