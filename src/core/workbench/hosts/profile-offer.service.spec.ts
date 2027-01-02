import type { DestroyRef } from "@angular/core";
import { INTEGRATION_VERSION } from "@cogno/core/session/shells/shell-integration.manifest";
import { Subject } from "rxjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProfileOffer } from "./profile-offer.service";

const zsh = { shell_type: "ZSH", path: "/bin/zsh" };
const bash = { shell_type: "Bash", path: "/bin/bash" };

const config = { shell: { default: "bash", order: ["zsh"], profiles: { bash, zsh } } };

describe("ProfileOffer", () => {
  let config$: Subject<unknown>;
  let offerProfiles: ReturnType<typeof vi.fn>;
  let offer: ProfileOffer;

  beforeEach(() => {
    config$ = new Subject();
    offerProfiles = vi.fn().mockResolvedValue(undefined);
    offer = new ProfileOffer(
      { config$ } as never,
      { offerProfiles } as never,
      { onDestroy: () => () => undefined } as unknown as DestroyRef,
    );
  });

  it("offers the profiles in their order while new shells are on", async () => {
    offer.setNewShells(true);
    config$.next(config);

    await vi.waitFor(() =>
      expect(offerProfiles).toHaveBeenCalledExactlyOnceWith(
        [
          { name: "zsh", profile: zsh, integrationVersion: INTEGRATION_VERSION },
          { name: "bash", profile: bash, integrationVersion: INTEGRATION_VERSION },
        ],
        "bash",
      ),
    );
  });

  it("offers the next only when the last has arrived", async () => {
    let arrived!: () => void;
    offerProfiles.mockImplementationOnce(() => new Promise<void>((resolve) => (arrived = resolve)));
    offer.setNewShells(true);
    config$.next(config);
    offer.setNewShells(false);
    await Promise.resolve();
    expect(offerProfiles).toHaveBeenCalledTimes(1);

    arrived();
    await vi.waitFor(() => expect(offerProfiles).toHaveBeenCalledTimes(2));
    expect(offerProfiles).toHaveBeenLastCalledWith([], undefined);
  });

  it("offers none until the Remote feature lets paired machines open shells", () => {
    config$.next(config);

    expect(offerProfiles).toHaveBeenCalledExactlyOnceWith([], undefined);
  });

  it("says nothing again that did not change", async () => {
    offer.setNewShells(true);
    config$.next(config);
    offer.setNewShells(true);
    config$.next(config);

    await vi.waitFor(() => expect(offerProfiles).toHaveBeenCalledOnce());
    await new Promise((resolve) => setTimeout(resolve));
    expect(offerProfiles).toHaveBeenCalledOnce();
  });
});
