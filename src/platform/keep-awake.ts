import { Injectable } from "@angular/core";
import { invoke } from "@tauri-apps/api/core";

/**
 * Keeps this machine from sleeping when idle; the display may still turn off
 * and the session lock. One request per app, whichever window asks: asked
 * again with the same value, nothing changes. Quitting the app ends it.
 */
@Injectable({ providedIn: "root" })
export class KeepAwake {
  set(on: boolean): Promise<void> {
    return invoke("keep_awake_set", { on });
  }
}
