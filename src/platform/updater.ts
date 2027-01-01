import { Injectable } from "@angular/core";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Observable } from "rxjs";
import { fromTauriListener } from "./tauri-listener";
import { listenInThisWindow } from "./window-events";

const UPDATER_STATE_EVENT = "updater-state";
const UPDATER_ANNOUNCEMENT_EVENT = "updater-announcement";

type UpdaterPhase =
  | "idle"
  | "checking"
  | "upToDate"
  | "available"
  | "downloading"
  | "ready"
  | "failed";

/** The app's one update state; Rust owns it and broadcasts every change to all windows. */
export interface UpdaterState {
  readonly phase: UpdaterPhase;
  readonly currentVersion: string;
  /** The version on offer, while one is available, downloading or ready. */
  readonly version: string | null;
  /** Who installs a new version; where it is the user, only the download page helps. */
  readonly installer: "cogno" | "packageManager" | "user";
}

@Injectable({ providedIn: "root" })
export class Updater {
  /** The current state first, then every change. */
  readonly state$: Observable<UpdaterState> = fromTauriListener<UpdaterState>(
    (emit) => listen<UpdaterState>(UPDATER_STATE_EVENT, ({ payload }) => emit(payload)),
    () => invoke<UpdaterState>("updater_state"),
  );

  /**
   * A new version the user should hear about: once per app and version, and
   * only in the window Rust picked for it (the focused one).
   */
  readonly announcement$: Observable<UpdaterState> = fromTauriListener<UpdaterState>((emit) =>
    listenInThisWindow<UpdaterState>(UPDATER_ANNOUNCEMENT_EVENT, emit),
  );

  /**
   * Whether versions not yet released for everyone count too. A change
   * withdraws the version on offer, but never goes online by itself.
   */
  setPrereleases(prereleases: boolean): Promise<void> {
    return invoke("updater_set_prereleases", { prereleases });
  }

  /**
   * Asks for a check. Without `force`, a check shortly after the last one is
   * skipped, so every window may ask on its own schedule. With `download`, an
   * update Cogno installs itself is fetched right away.
   */
  check(options: { force: boolean; download: boolean }): Promise<void> {
    return invoke("updater_check", options);
  }

  /**
   * Installs the update - downloading it first when needed - and restarts the
   * app, once every window agreed and saved like for a quit. A user's no
   * resolves too: the update stays ready.
   */
  install(): Promise<void> {
    return invoke("updater_install");
  }
}
