import { Subject } from "rxjs";
import { describe, expect, it, vi } from "vitest";
import { RemoteKeepAwake } from "./remote-keep-awake.service";

describe("RemoteKeepAwake", () => {
  const configured = (keep_awake?: string) => ({ feature: { remote: { keep_awake } } });

  function keepAwake(set = vi.fn().mockResolvedValue(undefined)) {
    const configuration$ = new Subject<unknown>();
    const service = new RemoteKeepAwake(
      { configuration$ } as never,
      { set } as never,
      { onDestroy: () => () => undefined } as never,
    );
    return { configuration$, set, service };
  }

  it("keeps the machine awake while the feature runs and its config says on, and says each change once", async () => {
    const { configuration$, set, service } = keepAwake();
    service.start();

    configuration$.next(configured());
    configuration$.next(configured("on"));
    configuration$.next(configured("on"));
    await vi.waitFor(() => expect(set.mock.calls).toEqual([[false], [true]]));

    service.stop();
    await vi.waitFor(() => expect(set.mock.calls).toEqual([[false], [true], [false]]));
    configuration$.next(configured("off"));
    expect(set).toHaveBeenCalledTimes(3);
  });

  it("lets the machine sleep again only after what is on its way", async () => {
    let arrived!: () => void;
    const { configuration$, set, service } = keepAwake(
      vi.fn(() => new Promise<void>((resolve) => (arrived = resolve))),
    );
    service.start();
    configuration$.next(configured("on"));

    service.stop();
    expect(set.mock.calls).toEqual([[true]]);

    arrived();
    await vi.waitFor(() => expect(set.mock.calls).toEqual([[true], [false]]));
  });

  it("goes on after a failure", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { configuration$, set, service } = keepAwake(
      vi.fn().mockRejectedValueOnce(new Error("no power service")).mockResolvedValue(undefined),
    );
    service.start();
    configuration$.next(configured("on"));
    configuration$.next(configured("off"));

    await vi.waitFor(() => expect(set.mock.calls).toEqual([[true], [false]]));
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});
