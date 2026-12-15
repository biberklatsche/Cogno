import { Injectable } from "@angular/core";
import { AutocompletePathSupport } from "@cogno/core/session/autocomplete/autocomplete-path.support";
import {
  Filesystem,
  FilesystemEntryContract,
  FilesystemListOptionsContract,
} from "@cogno/core/session/exec/filesystem";
import { SessionFiles, SessionTextFile } from "@cogno/platform/session-files";
import { ShellContextContract } from "@cogno/shared/domain";
import { Observable, throwError } from "rxjs";
import { createPathAdapter } from "../shells/shell-definitions";

/**
 * The files a session's paths name, read by the host of that session on the
 * machine it runs on - this one or another, by the same way. Nothing is read
 * from this machine's file system directly.
 */
@Injectable({ providedIn: "root" })
export class FilesystemHostService extends Filesystem {
  constructor(private readonly files: SessionFiles) {
    super();
  }

  /** The path as the file system of the session's machine takes it. */
  private hostPath(path: string, shellContext: ShellContextContract): string | undefined {
    return createPathAdapter(shellContext).render(path, { purpose: "backend_fs" });
  }

  normalizePath(path: string, shellContext: ShellContextContract): string {
    return createPathAdapter(shellContext).normalize(path);
  }

  displayPath(path: string, shellContext: ShellContextContract): string {
    const adapter = createPathAdapter(shellContext);
    return adapter.render(adapter.normalize(path), { purpose: "display" }) ?? path;
  }

  resolvePath(
    cwd: string,
    inputPath: string,
    shellContext: ShellContextContract,
  ): string | undefined {
    const adapter = createPathAdapter(shellContext);
    const absoluteLike =
      inputPath.startsWith("/") || /^[a-zA-Z]:/.test(inputPath) || inputPath.startsWith("\\\\");

    try {
      if (absoluteLike) {
        return adapter.normalize(inputPath);
      }

      const cwdBackend = adapter.render(cwd, { purpose: "backend_fs" });
      if (!cwdBackend) return undefined;
      const sep = cwdBackend.includes("\\") ? "\\" : "/";
      const joined = cwdBackend.endsWith(sep)
        ? `${cwdBackend}${inputPath}`
        : `${cwdBackend}${sep}${inputPath}`;
      return adapter.normalize(joined);
    } catch {
      return undefined;
    }
  }

  /**
   * A path that does not exist is a normal state while the user is typing
   * (`cd /ef` on the way to `/efg`), not a failure: the host lists it as
   * empty. Any other read error still surfaces.
   */
  async list(
    path: string,
    terminalId: string,
    shellContext: ShellContextContract,
    options?: FilesystemListOptionsContract,
  ): Promise<ReadonlyArray<FilesystemEntryContract>> {
    const adapter = createPathAdapter(shellContext);
    const backendPath = this.hostPath(path, shellContext);
    if (!backendPath) return [];

    const entries = await this.files.list(terminalId, backendPath);
    const prefixMatches: FilesystemEntryContract[] = [];
    const containsMatches: FilesystemEntryContract[] = [];
    const sep = backendPath.includes("\\") ? "\\" : "/";
    const query = options?.query?.trim().toLowerCase() ?? "";
    const limit = Math.max(1, options?.limit ?? Number.MAX_SAFE_INTEGER);

    for (const entry of entries) {
      const kind = entry.isDirectory ? "directory" : entry.isFile ? "file" : undefined;
      if (!kind) continue;
      if (options?.directoriesOnly && kind !== "directory") continue;
      if (options?.filesOnly && kind !== "file") continue;

      const childBackend = backendPath.endsWith(sep)
        ? `${backendPath}${entry.name}`
        : `${backendPath}${sep}${entry.name}`;
      let normalizedPath: string;
      try {
        normalizedPath = adapter.normalize(childBackend);
      } catch {
        continue;
      }

      const candidate = {
        name: entry.name,
        path: normalizedPath,
        kind,
      } satisfies FilesystemEntryContract;

      if (!query) {
        prefixMatches.push(candidate);
        if (prefixMatches.length >= limit) break;
        continue;
      }

      const entryNameLower = entry.name.toLowerCase();
      if (entryNameLower.startsWith(query)) {
        prefixMatches.push(candidate);
        continue;
      }
      if (entryNameLower.includes(query)) {
        containsMatches.push(candidate);
      }
    }

    if (!query) {
      return prefixMatches;
    }

    return [...prefixMatches, ...containsMatches].slice(0, limit);
  }

  async exists(
    path: string,
    terminalId: string,
    shellContext: ShellContextContract,
  ): Promise<boolean> {
    const backendPath = this.hostPath(path, shellContext);
    return backendPath ? this.files.exists(terminalId, backendPath) : false;
  }

  async readTextFile(
    path: string,
    terminalId: string,
    shellContext: ShellContextContract,
    maxBytes?: number,
  ): Promise<SessionTextFile> {
    const backendPath = this.hostPath(path, shellContext);
    if (!backendPath) {
      throw new Error(`Unable to render filesystem path '${path}'.`);
    }
    return this.files.readTextFile(terminalId, backendPath, maxBytes);
  }

  watch$(path: string, terminalId: string, shellContext: ShellContextContract): Observable<void> {
    const backendPath = this.hostPath(path, shellContext);
    if (!backendPath) {
      return throwError(() => new Error(`Unable to render filesystem path '${path}'.`));
    }
    return this.files.watchChanges$(terminalId, backendPath);
  }

  toDisplayPath(path: string, cwd: string, shellContext: ShellContextContract): string {
    return AutocompletePathSupport.toDisplayPath(path, cwd, createPathAdapter(shellContext));
  }

  appendPathSeparator(path: string, shellContext: ShellContextContract): string {
    return AutocompletePathSupport.appendDirectorySeparator(path, shellContext);
  }
}
