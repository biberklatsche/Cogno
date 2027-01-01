import type { NotificationCenterPort } from "@cogno/core/api/notification-center-port";
import type { ConfigService } from "@cogno/core/infrastructure/config/config.service";
import type { Opener } from "@cogno/platform/opener";
import type { OsPlatform } from "@cogno/platform/os";
import type { Updater, UpdaterState } from "@cogno/platform/updater";
import { BehaviorSubject, Subject } from "rxjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHECK_INTERVAL_MS, UpdaterService } from "./updater.service";

vi.mock("@cogno/platform/logger", () => ({ Logger: { error: vi.fn() } }));

function state(overrides: Partial<UpdaterState>): UpdaterState {
  return {
    phase: "idle",
    currentVersion: "0.5.0",
    version: null,
    installer: "cogno",
    ...overrides,
  };
}

/** The setting reaches Rust before the first check. */
const settled = () => vi.advanceTimersByTimeAsync(0);

describe("UpdaterService", () => {
  let state$: Subject<UpdaterState>;
  let announcement$: Subject<UpdaterState>;
  let updater: {
    state$: Subject<UpdaterState>;
    announcement$: Subject<UpdaterState>;
    check: ReturnType<typeof vi.fn>;
    setPrereleases: ReturnType<typeof vi.fn>;
  };
  let dispatch: ReturnType<typeof vi.fn>;
  let openUrl: ReturnType<typeof vi.fn>;
  type Configuration = {
    general?: {
      update_check?: boolean;
      update_install?: "background" | "ask";
      update_prereleases?: boolean;
    };
  };
  let config$: BehaviorSubject<Configuration>;
  let service: UpdaterService;

  beforeEach(() => {
    vi.useFakeTimers();
    state$ = new Subject<UpdaterState>();
    announcement$ = new Subject<UpdaterState>();
    updater = {
      state$,
      announcement$,
      check: vi.fn().mockResolvedValue(undefined),
      setPrereleases: vi.fn().mockResolvedValue(undefined),
    };
    dispatch = vi.fn();
    openUrl = vi.fn().mockResolvedValue(undefined);
    config$ = new BehaviorSubject<Configuration>({ general: { update_check: true } });
    service = new UpdaterService(
      updater as unknown as Updater,
      {
        get config() {
          return config$.value;
        },
        config$,
      } as unknown as ConfigService,
      { dispatch } as unknown as NotificationCenterPort,
      { openUrl } as unknown as Opener,
      { platform: () => "linux" } as unknown as OsPlatform,
    );
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  it("checks on start and then on its interval, downloading in the background by default", async () => {
    service.start();
    await settled();
    expect(updater.check).toHaveBeenLastCalledWith({ force: false, download: true });

    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS);
    expect(updater.check).toHaveBeenCalledTimes(2);
  });

  it("does not check on its own while update checks are off", async () => {
    config$.next({ general: { update_check: false } });
    service.start();
    await settled();
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS * 2);
    expect(updater.check).not.toHaveBeenCalled();
  });

  it("starts checking when update checks are switched on, and stops when they are switched off", async () => {
    config$.next({ general: { update_check: false } });
    service.start();
    await settled();

    config$.next({ general: { update_check: true } });
    await settled();
    expect(updater.check).toHaveBeenCalledOnce();

    config$.next({ general: { update_check: false } });
    await settled();
    await vi.advanceTimersByTimeAsync(CHECK_INTERVAL_MS * 2);
    expect(updater.check).toHaveBeenCalledOnce();
  });

  it("does not check again when a reload leaves update checks on", async () => {
    service.start();
    await settled();
    config$.next({ general: { update_check: true, update_install: "ask" } });
    await settled();
    expect(updater.check).toHaveBeenCalledOnce();
  });

  it("checks again when prereleases are switched on, and when they are switched off", async () => {
    service.start();
    await settled();

    config$.next({ general: { update_check: true, update_prereleases: true } });
    await settled();
    expect(updater.setPrereleases).toHaveBeenLastCalledWith(true);
    expect(updater.check).toHaveBeenCalledTimes(2);

    config$.next({ general: { update_check: true } });
    await settled();
    expect(updater.setPrereleases).toHaveBeenLastCalledWith(false);
    expect(updater.check).toHaveBeenCalledTimes(3);
  });

  it("only passes switched prereleases on while update checks are off", async () => {
    config$.next({ general: { update_check: false } });
    service.start();
    await settled();
    config$.next({ general: { update_check: false, update_prereleases: true } });
    await settled();
    expect(updater.setPrereleases).toHaveBeenLastCalledWith(true);
    expect(updater.check).not.toHaveBeenCalled();
  });

  it("does not download on its own when set to ask", async () => {
    config$.next({ general: { update_check: true, update_install: "ask" } });
    service.start();
    await settled();
    expect(updater.check).toHaveBeenLastCalledWith({ force: false, download: false });
  });

  it("checks when the user asks, also while update checks are off", async () => {
    config$.next({ general: { update_check: false } });
    await service.checkNow();
    expect(updater.check).toHaveBeenLastCalledWith({ force: true, download: true });
  });

  it("forces the check the user asks for", async () => {
    await service.checkNow();
    expect(updater.check).toHaveBeenLastCalledWith({ force: true, download: true });
  });

  it("shows the state without announcing it; announcing is Rust's call", () => {
    service.start();
    state$.next(state({ phase: "ready", version: "0.6.0" }));
    expect(service.state()?.phase).toBe("ready");
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("notifies about a version Rust announces as ready", () => {
    service.start();
    announcement$.next(state({ phase: "ready", version: "0.6.0" }));
    expect(dispatch).toHaveBeenCalledOnce();
    expect(dispatch.mock.calls[0][0].header).toBe("Cogno 0.6.0 is ready");
    expect(dispatch.mock.calls[0][0].body).toContain("install");
  });

  it("points to the download when the announced version cannot be installed here", () => {
    service.start();
    announcement$.next(state({ phase: "available", version: "0.6.0", installer: "user" }));
    expect(dispatch.mock.calls[0][0].header).toBe("Cogno 0.6.0 is available");
    expect(dispatch.mock.calls[0][0].body).toContain("download");
  });

  it("points to the package manager that owns the files", () => {
    service.start();
    announcement$.next(
      state({ phase: "available", version: "0.6.0", installer: "packageManager" }),
    );
    expect(dispatch.mock.calls[0][0].body).toBe("Update it with your package manager.");
  });

  it("opens the download page for this platform", async () => {
    await service.openDownloadPage();
    expect(openUrl).toHaveBeenCalledWith("https://dl.cogno.rocks/download/linux");
  });

  it("opens the download of the prerelease when those are on offer", async () => {
    config$.next({ general: { update_prereleases: true } });
    await service.openDownloadPage();
    expect(openUrl).toHaveBeenCalledWith(
      "https://dl.cogno.rocks/download/linux?channel=prerelease",
    );
  });
});
