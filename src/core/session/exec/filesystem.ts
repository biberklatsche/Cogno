import type { SessionTextFile } from "@cogno/core/api/session-api";
import type { ShellContextContract } from "@cogno/shared/domain";
import type { Observable } from "rxjs";

type FilesystemEntryKindContract = "file" | "directory";

export interface FilesystemEntryContract {
  readonly name: string;
  readonly path: string;
  readonly kind: FilesystemEntryKindContract;
}

export interface FilesystemListOptionsContract {
  readonly directoriesOnly?: boolean;
  readonly filesOnly?: boolean;
  readonly query?: string;
  readonly limit?: number;
}

/**
 * The session's view of the file system; the DI token, implemented by
 * `FilesystemHostService`. What touches the file system names the session by
 * its terminal: its host reads, on the machine it runs on. The rest only
 * reckons with paths as the shell context writes them.
 */
export abstract class Filesystem {
  abstract normalizePath(path: string, shellContext: ShellContextContract): string;
  /** `path`, in any form the context understands, as its shell writes it. */
  abstract displayPath(path: string, shellContext: ShellContextContract): string;
  abstract resolvePath(
    cwd: string,
    inputPath: string,
    shellContext: ShellContextContract,
  ): string | undefined;
  abstract list(
    path: string,
    terminalId: string,
    shellContext: ShellContextContract,
    options?: FilesystemListOptionsContract,
  ): Promise<ReadonlyArray<FilesystemEntryContract>>;
  abstract exists(
    path: string,
    terminalId: string,
    shellContext: ShellContextContract,
  ): Promise<boolean>;
  /** The file as text, at most `maxBytes` of it. */
  abstract readTextFile(
    path: string,
    terminalId: string,
    shellContext: ShellContextContract,
    maxBytes?: number,
  ): Promise<SessionTextFile>;
  abstract watch$(
    path: string,
    terminalId: string,
    shellContext: ShellContextContract,
  ): Observable<void>;
  abstract toDisplayPath(path: string, cwd: string, shellContext: ShellContextContract): string;
  abstract appendPathSeparator(path: string, shellContext: ShellContextContract): string;
}
