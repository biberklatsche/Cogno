import { Injectable } from "@angular/core";
import { Channel } from "@tauri-apps/api/core";
import { Observable } from "rxjs";
import { invokeHost } from "./host-error";

export type SessionTextFile = {
  readonly content: string;
  /** The file is longer than what was read. */
  readonly truncated: boolean;
};

export type SessionDirEntry = {
  readonly name: string;
  readonly isDirectory: boolean;
  readonly isFile: boolean;
};

/**
 * The files of the machine a session runs on. Every call names the session
 * by its terminal and asks that session's host, on this machine as on
 * another; paths are that machine's. A failure is a `HostError`.
 */
@Injectable({ providedIn: "root" })
export class SessionFiles {
  /** The file as text, at most `maxBytes` of it. */
  readTextFile(terminalId: string, path: string, maxBytes?: number): Promise<SessionTextFile> {
    return invokeHost<SessionTextFile>("session_read_text_file", { terminalId, path, maxBytes });
  }

  exists(terminalId: string, path: string): Promise<boolean> {
    return invokeHost<boolean>("session_path_exists", { terminalId, path });
  }

  /** What the folder holds; nothing when it does not exist. */
  list(terminalId: string, path: string): Promise<SessionDirEntry[]> {
    return invokeHost<SessionDirEntry[]>("session_list_dir", { terminalId, path });
  }

  /**
   * Emits once per burst of changes under `path`: files created, written,
   * renamed or removed. Reads, attribute changes and `*.lock` files do not
   * count; the host leaves them out.
   */
  watchChanges$(terminalId: string, path: string): Observable<void> {
    return new Observable<void>((subscriber) => {
      const onChange = new Channel<null>();
      onChange.onmessage = () => subscriber.next();
      let unsubscribed = false;
      let watch: number | undefined;
      const unwatch = (id: number) => void invokeHost("session_unwatch_path", { watch: id });
      invokeHost<number>("session_watch_path", { terminalId, path, onChange })
        .then((id) => {
          // A subscriber may leave before the watch stands.
          if (unsubscribed) unwatch(id);
          else watch = id;
        })
        .catch((error) => subscriber.error(error));
      return () => {
        unsubscribed = true;
        if (watch !== undefined) unwatch(watch);
      };
    });
  }
}
