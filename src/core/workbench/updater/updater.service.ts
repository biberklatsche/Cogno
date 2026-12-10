import { Injectable, Signal, signal } from "@angular/core";
import { NotificationCenterPort } from "@cogno/core/api/notification-center-port";
import { ConfigService } from "@cogno/core/infrastructure/config/config.service";
import { Logger } from "@cogno/platform/logger";
import { Opener } from "@cogno/platform/opener";
import { OsPlatform } from "@cogno/platform/os";
import { Updater, UpdaterState } from "@cogno/platform/updater";
import { distinctUntilChanged, EMPTY, interval, map, startWith, switchMap } from "rxjs";

/** How often a running window asks for a check; Rust skips the ones that come too close together. */
export const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

const DOWNLOAD_BASE_URL = "https://dl.cogno.rocks/download";

type InstallMode = "background" | "ask";

/**
 * Follows the app's update state and asks for checks while the window is open.
 * The state itself is Rust's (one per app); this window only shows it, and
 * turns the announcement Rust sends it - once per app and version - into a
 * notification.
 */
@Injectable({ providedIn: "root" })
export class UpdaterService {
  private readonly stateSignal = signal<UpdaterState | undefined>(undefined);
  readonly state: Signal<UpdaterState | undefined> = this.stateSignal.asReadonly();

  constructor(
    private readonly updater: Updater,
    private readonly config: ConfigService,
    private readonly notificationCenter: NotificationCenterPort,
    private readonly opener: Opener,
    private readonly os: OsPlatform,
  ) {}

  /**
   * Called once, by the always-on updater panel; the service lives as long as
   * the window. Checks on its own only while `general.update_check` is on: the
   * first check when it is switched on, then on the interval.
   */
  start(): void {
    this.updater.state$.subscribe((state) => this.stateSignal.set(state));
    this.updater.announcement$.subscribe((state) => this.announce(state));
    this.config.config$
      .pipe(
        map((config) => config.general?.update_check === true),
        distinctUntilChanged(),
        switchMap((enabled) => (enabled ? interval(CHECK_INTERVAL_MS).pipe(startWith(0)) : EMPTY)),
      )
      .subscribe(() => void this.check(false));
  }

  checkNow(): Promise<void> {
    return this.check(true);
  }

  /** Installs and restarts; a failure arrives as the `failed` state. */
  async install(): Promise<void> {
    try {
      await this.updater.install();
    } catch (error) {
      Logger.error(`[Updater] Install failed: ${String(error)}`);
    }
  }

  openDownloadPage(): Promise<void> {
    return this.opener.openUrl(`${DOWNLOAD_BASE_URL}/${this.os.platform()}`);
  }

  private async check(force: boolean): Promise<void> {
    try {
      await this.updater.check({ force, download: this.installMode() === "background" });
    } catch (error) {
      Logger.error(`[Updater] Check failed: ${String(error)}`);
    }
  }

  /** A check by hand can come before the config is loaded, at the first start: the default then. */
  private installMode(): InstallMode {
    try {
      return this.config.config.general?.update_install ?? "background";
    } catch {
      return "background";
    }
  }

  private announce(state: UpdaterState): void {
    this.notificationCenter.dispatch({
      header: `Cogno ${state.version} is ${state.phase === "ready" ? "ready" : "available"}`,
      body: state.installable
        ? "Open About Cogno in the side menu to install it."
        : "Open About Cogno in the side menu to download it.",
      type: "info",
      timestamp: new Date(),
    });
  }
}
