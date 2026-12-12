import { Logger } from "@cogno/platform/logger";
import { Subject } from "rxjs";
import { describe, expect, it, vi } from "vitest";
import { AppLifetimeService } from "./app-lifetime.service";

describe("AppLifetimeService", () => {
  const configured = (general: { background?: boolean; keep_awake?: boolean }) => ({ general });

  function lifetime(
    background = vi.fn().mockResolvedValue(undefined),
    keepAwake = vi.fn().mockResolvedValue(undefined),
  ) {
    const config$ = new Subject<unknown>();
    new AppLifetimeService(
      { config$ } as never,
      { set: background } as never,
      { set: keepAwake } as never,
      { onDestroy: () => () => undefined } as never,
    );
    return { config$, background, keepAwake };
  }

  it("says each switch as the config has it, and each change once", async () => {
    const { config$, background, keepAwake } = lifetime();

    config$.next(configured({}));
    config$.next(configured({ background: true }));
    config$.next(configured({ background: true, keep_awake: true }));
    config$.next(configured({ background: true, keep_awake: true }));

    await vi.waitFor(() => {
      expect(background.mock.calls).toEqual([[false], [true]]);
      expect(keepAwake.mock.calls).toEqual([[false], [true]]);
    });
  });

  it("says the next change only after the one on its way", async () => {
    let arrived!: () => void;
    const { config$, background } = lifetime(
      vi.fn(() => new Promise<void>((resolve) => (arrived = resolve))),
    );
    config$.next(configured({ background: true }));
    config$.next(configured({ background: false }));
    expect(background.mock.calls).toEqual([[true]]);

    arrived();
    await vi.waitFor(() => expect(background.mock.calls).toEqual([[true], [false]]));
  });

  it("goes on after a failure", async () => {
    const warn = vi.spyOn(Logger, "warn").mockImplementation(() => undefined);
    const { config$, keepAwake } = lifetime(
      undefined,
      vi.fn().mockRejectedValueOnce(new Error("no power service")).mockResolvedValue(undefined),
    );
    config$.next(configured({ keep_awake: true }));
    config$.next(configured({ keep_awake: false }));

    await vi.waitFor(() => expect(keepAwake.mock.calls).toEqual([[true], [false]]));
    expect(warn).toHaveBeenCalledOnce();
    warn.mockRestore();
  });
});
