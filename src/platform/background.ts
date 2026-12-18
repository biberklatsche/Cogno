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

  /**
   * Hides this window instead of closing it, when Cogno runs in the
   * background and no other window is on the screen: it runs on, and opening
   * Cogno shows it again. False when it is to close for real.
   */
  hideWindow(): Promise<boolean> {
    return invoke("background_hide_window");
  }
}
