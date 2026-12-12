import { DestroyRef, Injectable } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ConfigService } from "@cogno/core/infrastructure/config/config.service";
import { Background } from "@cogno/platform/background";
import { KeepAwake } from "@cogno/platform/keep-awake";
import { Logger } from "@cogno/platform/logger";
import { concatMap, distinctUntilChanged, map } from "rxjs";

/**
 * How long Cogno and this computer stay: `general.background` keeps Cogno
 * running without a window (started at login, in the tray),
 * `general.keep_awake` keeps the computer from sleeping when idle. Each is
 * one setting per app, whichever window says it; each change is said once,
 * in order, so the app keeps what came last.
 */
@Injectable({ providedIn: "root" })
export class AppLifetimeService {
  constructor(
    config: ConfigService,
    background: Background,
    keepAwake: KeepAwake,
    destroyRef: DestroyRef,
  ) {
    const follow = (
      key: "background" | "keep_awake",
      target: { set(on: boolean): Promise<void> },
    ) =>
      config.config$
        .pipe(
          map((current) => current.general?.[key] === true),
          distinctUntilChanged(),
          concatMap((on) =>
            target
              .set(on)
              .catch((error) => Logger.warn(`Could not change general.${key}: ${error}`)),
          ),
          takeUntilDestroyed(destroyRef),
        )
        .subscribe();
    follow("background", background);
    follow("keep_awake", keepAwake);
  }
}
