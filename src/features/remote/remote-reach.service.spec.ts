import { Subject } from "rxjs";
import { describe, expect, it, vi } from "vitest";
import { RemoteReach } from "./remote-reach.service";

describe("RemoteReach", () => {
  const configured = (remote: { relay?: string; new_shells?: string }) => ({
    feature: { remote },
  });

  function reach(enable = vi.fn().mockResolvedValue(undefined)) {
    const configuration$ = new Subject<unknown>();
    const pairing = { enable, disable: vi.fn().mockResolvedValue(undefined) };
    const shells = { offerNewShells: vi.fn() };
    const service = new RemoteReach(
      { configuration$ } as never,
      pairing as never,
      shells as never,
      { onDestroy: () => () => undefined } as never,
    );
    return { configuration$, pairing, shells, service };
  }

  it("switches pairing on with the relay of the config, again when it changes, and off when stopped", async () => {
    const { configuration$, pairing, service } = reach();
    service.start();

    configuration$.next(configured({ relay: "https://relay.example" }));
    configuration$.next(configured({ relay: "https://relay.example", new_shells: "on" }));
    configuration$.next(configured({ relay: "off" }));
    await vi.waitFor(() =>
      expect(pairing.enable.mock.calls).toEqual([["https://relay.example"], [null]]),
    );

    service.stop();
    await vi.waitFor(() => expect(pairing.disable).toHaveBeenCalledOnce());
    configuration$.next(configured({ relay: "https://other.example" }));
    expect(pairing.enable).toHaveBeenCalledTimes(2);
  });

  it("switches pairing off only after what is on its way", async () => {
    let arrived!: () => void;
    const { configuration$, pairing, service } = reach(
      vi.fn(() => new Promise<void>((resolve) => (arrived = resolve))),
    );
    service.start();
    configuration$.next(configured({}));

    service.stop();
    expect(pairing.disable).not.toHaveBeenCalled();

    arrived();
    await vi.waitFor(() => expect(pairing.disable).toHaveBeenCalledOnce());
  });

  it("withdraws the offer as soon as the setting is missing or invalid", () => {
    const { configuration$, shells, service } = reach();
    service.start();

    for (const setting of [undefined, "off", "true", true, 1, null]) {
      configuration$.next(configured({ new_shells: "on" }));
      expect(shells.offerNewShells).toHaveBeenLastCalledWith(true);
      configuration$.next({ feature: { remote: { new_shells: setting } } });
      expect(shells.offerNewShells).toHaveBeenLastCalledWith(false);
    }
    service.stop();
  });

  it("lets paired machines open new shells as the config says, and none once stopped", () => {
    const { configuration$, shells, service } = reach();
    service.start();

    configuration$.next(configured({}));
    configuration$.next(configured({ new_shells: "on" }));
    configuration$.next(configured({ new_shells: "on", relay: "off" }));
    service.stop();

    expect(shells.offerNewShells.mock.calls).toEqual([[false], [true], [false]]);
  });
});
