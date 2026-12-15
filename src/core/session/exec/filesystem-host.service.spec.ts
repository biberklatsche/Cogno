import { SessionDirEntry, SessionFiles } from "@cogno/platform/session-files";
import { firstValueFrom, of } from "rxjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FilesystemHostService } from "./filesystem-host.service";

const shellContext = {
  backendOs: "linux",
  shellType: "Bash",
} as const;

const files = {
  exists: vi.fn(async () => false),
  readTextFile: vi.fn(async () => ({ content: "", truncated: false })),
  list: vi.fn(async (): Promise<SessionDirEntry[]> => []),
  watchChanges$: vi.fn(() => of(undefined)),
} as unknown as SessionFiles;

describe("FilesystemHostService", () => {
  let service: FilesystemHostService;

  beforeEach(() => {
    service = new FilesystemHostService(files);
  });

  it("normalizes and resolves relative and absolute paths", () => {
    expect(service.normalizePath("/tmp/../workspace", shellContext)).toBe("/workspace");
    expect(service.resolvePath("/workspace", "src/app.ts", shellContext)).toBe(
      "/workspace/src/app.ts",
    );
    expect(service.resolvePath("/workspace", "/tmp/test.ts", shellContext)).toBe("/tmp/test.ts");
  });

  it("shows a path as the session's shell writes it", () => {
    const powershell = { backendOs: "windows", shellType: "PowerShell" } as const;
    const gitBash = { backendOs: "windows", shellType: "Bash" } as const;

    expect(service.displayPath("/c/dev/app", powershell)).toBe(String.raw`C:\dev\app`);
    expect(service.displayPath(String.raw`C:\dev\app`, powershell)).toBe(String.raw`C:\dev\app`);
    expect(service.displayPath(String.raw`C:\dev\app`, gitBash)).toBe("/c/dev/app");
  });

  it("preserves unusual path segments when the adapter accepts them", () => {
    expect(service.resolvePath("/workspace", "\0", shellContext)).toBe("/workspace/\0");
  });

  it("lists entries with query prioritization and filtering", async () => {
    vi.mocked(files.list).mockResolvedValue([
      { name: "apple", isDirectory: true, isFile: false },
      { name: "application.log", isDirectory: false, isFile: true },
      { name: "grape", isDirectory: false, isFile: true },
      { name: "unknown", isDirectory: false, isFile: false },
    ]);

    await expect(
      service.list("/workspace", "t1", shellContext, {
        query: "app",
        limit: 3,
      }),
    ).resolves.toEqual([
      { name: "apple", path: "/workspace/apple", kind: "directory" },
      { name: "application.log", path: "/workspace/application.log", kind: "file" },
    ]);

    await expect(
      service.list("/workspace", "t1", shellContext, {
        directoriesOnly: true,
      }),
    ).resolves.toEqual([{ name: "apple", path: "/workspace/apple", kind: "directory" }]);
  });

  it("returns an empty list when the folder holds nothing", async () => {
    vi.mocked(files.list).mockResolvedValue([]);

    await expect(service.list("/workspace", "t1", shellContext)).resolves.toEqual([]);
  });

  it("fails when the host cannot read a folder", async () => {
    const error = new Error("/root: Permission denied");
    vi.mocked(files.list).mockRejectedValueOnce(error);

    await expect(service.list("/root", "t1", shellContext)).rejects.toBe(error);
  });

  it("asks the host of the session whether a path exists and for a file's text", async () => {
    vi.mocked(files.exists).mockResolvedValue(true);
    vi.mocked(files.readTextFile).mockResolvedValue({ content: "hello", truncated: true });

    await expect(service.exists("/workspace/file.txt", "t1", shellContext)).resolves.toBe(true);
    await expect(
      service.readTextFile("/workspace/file.txt", "t1", shellContext, 5),
    ).resolves.toEqual({ content: "hello", truncated: true });

    expect(files.exists).toHaveBeenCalledWith("t1", "/workspace/file.txt");
    expect(files.readTextFile).toHaveBeenCalledWith("t1", "/workspace/file.txt", 5);
  });

  it("reads the paths of a shell on another machine there, by the same way", async () => {
    const remote = { backendOs: "linux", shellType: "Bash", host: "box" } as const;
    vi.mocked(files.exists).mockClear().mockResolvedValue(true);
    vi.mocked(files.list)
      .mockClear()
      .mockResolvedValue([{ name: "hosts", isDirectory: false, isFile: true }]);
    vi.mocked(files.watchChanges$).mockClear();

    await expect(service.list("/etc", "t2", remote)).resolves.toEqual([
      { name: "hosts", path: "/etc/hosts", kind: "file" },
    ]);
    await expect(service.exists("/etc/hosts", "t2", remote)).resolves.toBe(true);
    await firstValueFrom(service.watch$("/etc", "t2", remote));

    expect(files.list).toHaveBeenCalledWith("t2", "/etc");
    expect(files.exists).toHaveBeenCalledWith("t2", "/etc/hosts");
    expect(files.watchChanges$).toHaveBeenCalledWith("t2", "/etc");
  });
});
