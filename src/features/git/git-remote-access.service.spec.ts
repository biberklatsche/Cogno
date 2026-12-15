import { TerminalNavigator } from "@cogno/core/api/terminal-navigator-port";
import { DialogService } from "@cogno/shared/ui";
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

  const shown = (): GitAccessDialogData => open.mock.calls[0]?.[1].data;

  beforeEach(() => {
    open = vi.fn();
    runInCwd = vi.fn().mockResolvedValue({ exitCode: 0, stdout: "osxkeychain\n" });
    originOf = vi.fn();
    service = new GitRemoteAccessService(
      {
        currentSession: () => ({ shellContext: { backendOs: "macos" } }),
        runInCwd,
      } as unknown as GitRepositoryService,
      { hosts: () => ({}) } as unknown as GitViewState,
      { open } as unknown as DialogService,
      {} as TerminalNavigator,
      { originOf } as unknown as GitSignIns,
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

  it("opens nothing for a local path", async () => {
    await service.open("/srv/git/repo.git");

    expect(open).not.toHaveBeenCalled();
  });
});
