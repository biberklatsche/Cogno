import { Injectable } from "@angular/core";
import { invoke } from "@tauri-apps/api/core";

/**
 * Cogno in the background: it starts at login without a window, has an icon
 * in the tray, and keeps running when its last window closes. One setting
 * per app, whichever window asks: asked again with the same value, nothing
 * changes.
 */
@Injectable({ providedIn: "root" })
export class Background {
  set(on: boolean): Promise<void> {
    return invoke("background_set", { on });
  }
}
