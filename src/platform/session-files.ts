import { Injectable } from "@angular/core";
import { Channel } from "@tauri-apps/api/core";
import { Observable } from "rxjs";
import { invokeHost } from "./host-error";
import { fromTauriListener } from "./tauri-listener";

/** A file's text as it was read. */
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

  /**
   * What the folder holds whose name contains `query`, upper or lower case,
   * only of one `kind` when named; nothing when it does not exist. Of a huge folder only a part.
   */
  list(
    terminalId: string,
    path: string,
    query: string,
    kind?: "directory" | "file",
  ): Promise<SessionDirEntry[]> {
    return invokeHost<SessionDirEntry[]>("session_list_dir", { terminalId, path, query, kind });
  }

  /**
   * Emits once per burst of changes under `path`: files created, written,
   * renamed or removed. Reads, attribute changes and `*.lock` files do not
   * count; the host leaves them out.
   */
  watchChanges$(terminalId: string, path: string): Observable<void> {
    return fromTauriListener<void>(async (emit) => {
      const onChange = new Channel<null>();
      onChange.onmessage = () => emit();
      const watch = await invokeHost<number>("session_watch_path", { terminalId, path, onChange });
      return () => void invokeHost("session_unwatch_path", { watch });
    });
  }
}
