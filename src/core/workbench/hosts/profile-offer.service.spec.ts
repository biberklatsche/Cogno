import type { DestroyRef } from "@angular/core";
import { INTEGRATION_VERSION } from "@cogno/core/session/shells/shell-integration.writer";
import { Subject } from "rxjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ProfileOffer } from "./profile-offer.service";

const zsh = { shell_type: "ZSH", path: "/bin/zsh" };
const bash = { shell_type: "Bash", path: "/bin/bash" };

function config(newShells: "on" | "off" | undefined) {
  return {
    remote: { new_shells: newShells },
    shell: { default: "bash", order: ["zsh"], profiles: { bash, zsh } },
  };
}

describe("ProfileOffer", () => {
  let config$: Subject<unknown>;
  let offerProfiles: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    config$ = new Subject();
    offerProfiles = vi.fn().mockResolvedValue(undefined);
    new ProfileOffer(
      { config$ } as never,
      { offerProfiles } as never,
      { onDestroy: () => () => undefined } as unknown as DestroyRef,
    );
  });

  it("offers the profiles in their order while new shells are on", () => {
    config$.next(config("on"));

    expect(offerProfiles).toHaveBeenCalledExactlyOnceWith(
      [
        { name: "zsh", profile: zsh, integrationVersion: INTEGRATION_VERSION },
        { name: "bash", profile: bash, integrationVersion: INTEGRATION_VERSION },
      ],
      "bash",
    );
  });

  it("offers the next only when the last has arrived", async () => {
    let arrived!: () => void;
    offerProfiles.mockImplementationOnce(() => new Promise<void>((resolve) => (arrived = resolve)));
    config$.next(config("on"));
    config$.next(config("off"));
    expect(offerProfiles).toHaveBeenCalledTimes(1);

    arrived();
    await vi.waitFor(() => expect(offerProfiles).toHaveBeenCalledTimes(2));
    expect(offerProfiles).toHaveBeenLastCalledWith([], undefined);
  });

  it("offers none while they are off, also when the config does not say", async () => {
    config$.next(config(undefined));
    expect(offerProfiles).toHaveBeenLastCalledWith([], undefined);

    config$.next(config("on"));
    config$.next(config("off"));
    await vi.waitFor(() => expect(offerProfiles).toHaveBeenCalledTimes(3));
    expect(offerProfiles).toHaveBeenLastCalledWith([], undefined);
  });

  it("says nothing again that did not change", () => {
    config$.next(config("on"));
    config$.next(config("on"));

    expect(offerProfiles).toHaveBeenCalledOnce();
  });
});
