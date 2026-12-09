import { Injectable } from "@angular/core";
import type { ProgramRecord } from "@cogno/shared/domain";
import { UnlistenFn } from "@tauri-apps/api/event";
import { invokeHost } from "./host-error";
import { listenInThisWindow } from "./window-events";

/**
 * What the programs in a terminal report, all of it, as the app sends it
 * (`program_status.rs`, `program-status.contract.json`).
 */
export type ProgramStatusMessage = {
  readonly terminalId: string;
  /** The paired machine it comes from, by its id; none for this one. */
  readonly host?: string;
  /** May be empty: nothing is reported any more. */
  readonly records: ReadonlyArray<ProgramRecord>;
  /** Whether the program that reported still runs. */
  readonly running: boolean;
  /**
   * Nobody is to be notified of it by this window: it is no news - this
   * window or the app began to listen -, or another window notifies of it.
   */
  readonly quiet: boolean;
};

/**
 * What the programs in the terminals report (OSC 7501), as the hosts of
 * their machines read it. Of this machine a window hears what is of its
 * panes; of another machine every window hears.
 */
@Injectable({ providedIn: "root" })
export class ProgramStatusSource {
  listen(listener: (status: ProgramStatusMessage) => void): Promise<UnlistenFn> {
    return listenInThisWindow<ProgramStatusMessage>("program-status", listener);
  }

  /** What is reported now, as far as it is for this window, which has just begun. */
  current(): Promise<ProgramStatusMessage[]> {
    return invokeHost<ProgramStatusMessage[]>("host_program_statuses");
  }
}
