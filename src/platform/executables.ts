import { Injectable } from "@angular/core";
import { invoke } from "@tauri-apps/api/core";

/** Where the programs a user runs in a terminal live. */
@Injectable({ providedIn: "root" })
export class Executables {
  /**
   * The full path of each name that is found, in the PATH a shell started now
   * would get, so a program installed after Cogno started counts. One call
   * per batch: on macOS and Linux each call asks the login shell.
   */
  find(names: ReadonlyArray<string>): Promise<Readonly<Record<string, string>>> {
    return invoke<Record<string, string>>("find_executables", { names });
  }
}
