import { RemoteShellsPort } from "@cogno/core/api/remote-shells-port";
import { TerminalNavigator } from "@cogno/core/api/terminal-navigator-port";
import { DialogService } from "@cogno/shared/ui";
import { of } from "rxjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GitRemoteAccessService } from "./git-remote-access.service";
import { GitRepositoryService } from "./git-repository.service";
import { GitSignIns } from "./git-sign-ins.service";
import { GitViewState } from "./git-view-state.service";
import { GitAccessDialogData } from "./ui/git-access-dialog.component";

describe("GitRemoteAccessService", () => {
  let open: ReturnType<typeof vi.fn>;
  let runInCwd: ReturnType<typeof vi.fn>;
  let originOf: ReturnType<typeof vi.fn>;
  let service: GitRemoteAccessService;
  /** The machine the bound session runs on; undefined for this one. */
  let host: string | undefined;

  const shown = (): GitAccessDialogData => open.mock.calls[0]?.[1].data;

  beforeEach(() => {
    open = vi.fn();
    runInCwd = vi.fn().mockResolvedValue({ exitCode: 0, stdout: "osxkeychain\n" });
    originOf = vi.fn();
    host = undefined;
    service = new GitRemoteAccessService(
      {
        currentSession: () => ({ shellContext: { backendOs: "macos", host } }),
        runInCwd,
      } as unknown as GitRepositoryService,
      { hosts: () => ({}) } as unknown as GitViewState,
      { open } as unknown as DialogService,
      {} as TerminalNavigator,
      { originOf } as unknown as GitSignIns,
      { hosts$: of([{ id: "m1", name: "studio" }]) } as unknown as RemoteShellsPort,
    );
  });

  it("shows the remote under the origin the backend spells, and asks git for its helpers there", async () => {
    originOf.mockResolvedValue("https://gitlab.com");

    await service.open("https://me@GitLab.com:443/group/repo.git");

    expect(originOf).toHaveBeenCalledWith("https://me@GitLab.com:443/group/repo.git");
    expect(shown().situation.origin).toBe("https://gitlab.com");
    expect(shown().situation.helpers).toEqual(["osxkeychain"]);
    expect(runInCwd.mock.calls[0]?.[0]).toContain("https://gitlab.com");
  });

  it("has no origin and asks for no helper over ssh", async () => {
    originOf.mockResolvedValue(null);

    await service.open("git@github.com:user/repo.git");

    expect(shown().situation.origin).toBeNull();
    expect(shown().situation).toEqual(
      expect.objectContaining({ host: "github.com", ssh: true, helpers: [] }),
    );
    expect(runInCwd).not.toHaveBeenCalled();
  });

  it("names the other machine git runs on, and lets nobody sign in from here", async () => {
    originOf.mockResolvedValue("https://github.com");
    host = "m1";

    await service.open("https://github.com/user/repo.git", { signIn: vi.fn() });

    expect(shown().situation.machine).toBe("studio");
    expect(shown().onSignIn).toBeNull();
  });

  it("names no machine for a session on this one", async () => {
    originOf.mockResolvedValue("https://github.com");
    const signIn = vi.fn();

    await service.open("https://github.com/user/repo.git", { signIn });

    expect(shown().situation.machine).toBeNull();
    expect(shown().onSignIn).toBe(signIn);
  });

  it("opens nothing for a local path", async () => {
    await service.open("/srv/git/repo.git");

    expect(open).not.toHaveBeenCalled();
  });
});
