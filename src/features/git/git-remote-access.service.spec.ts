import { RemoteShellsPort } from "@cogno/core/api/remote-shells-port";
import { TerminalNavigator } from "@cogno/core/api/terminal-navigator-port";
import { DialogService } from "@cogno/shared/ui";
import { of } from "rxjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GitRemoteAccessService } from "./git-remote-access.service";
import { GitPlace, GitRepositoryService } from "./git-repository.service";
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

  /** The machine of the terminal that has the focus. */
  let focused: string | undefined;
  let insertInput: ReturnType<typeof vi.fn>;

  const place = () =>
    ({ shellContext: { backendOs: "macos", host }, runInCwd }) as unknown as GitPlace;
  const shown = (): GitAccessDialogData => open.mock.calls[0]?.[1].data;

  beforeEach(() => {
    open = vi.fn();
    runInCwd = vi.fn().mockResolvedValue({ exitCode: 0, stdout: "osxkeychain\n" });
    originOf = vi.fn();
    host = undefined;
    focused = undefined;
    insertInput = vi.fn().mockResolvedValue({ status: "inserted" });
    service = new GitRemoteAccessService(
      {
        currentSession: () => ({
          shellContext: { backendOs: "macos", host: focused },
          insertInput,
        }),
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

    await service.open("https://me@GitLab.com:443/group/repo.git", place());

    expect(originOf).toHaveBeenCalledWith("https://me@GitLab.com:443/group/repo.git");
    expect(shown().situation.origin).toBe("https://gitlab.com");
    expect(shown().situation.helpers).toEqual(["osxkeychain"]);
    expect(runInCwd.mock.calls[0]?.[0]).toContain("https://gitlab.com");
  });

  it("has no origin and asks for no helper over ssh", async () => {
    originOf.mockResolvedValue(null);

    await service.open("git@github.com:user/repo.git", place());

    expect(shown().situation.origin).toBeNull();
    expect(shown().situation).toEqual(
      expect.objectContaining({ host: "github.com", ssh: true, helpers: [] }),
    );
    expect(runInCwd).not.toHaveBeenCalled();
  });

  it("names the other machine git runs on", async () => {
    originOf.mockResolvedValue("https://github.com");
    host = "m1";

    await service.open("https://github.com/user/repo.git", place());

    expect(shown().situation.machine).toBe("studio");
  });

  it("names no machine for a session on this one", async () => {
    originOf.mockResolvedValue("https://github.com");
    const signIn = vi.fn();

    await service.open("https://github.com/user/repo.git", place(), { signIn });

    expect(shown().situation.machine).toBeNull();
    expect(shown().onSignIn).toBe(signIn);
  });

  it("is about the machine git ran on, not the one of the terminal in front", async () => {
    originOf.mockResolvedValue("https://github.com");
    focused = "m1";

    await service.open("https://github.com/user/repo.git", place(), { rejected: true });

    expect(shown().situation.machine).toBeNull();
    expect(await shown().onInsert("gh auth login")).toContain("another machine");
    expect(insertInput).not.toHaveBeenCalled();
  });

  it("opens nothing for a local path", async () => {
    await service.open("/srv/git/repo.git", place());

    expect(open).not.toHaveBeenCalled();
  });
});
