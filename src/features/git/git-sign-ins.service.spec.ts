import { SignInStatus, SignIns } from "@cogno/platform";
import { describe, expect, it, vi } from "vitest";
import { GitSignIns } from "./git-sign-ins.service";

const provider = {
  authorizeUrl: "https://gitlab.com/oauth/authorize",
  tokenUrl: "https://gitlab.com/oauth/token",
  clientId: "client",
  scopes: ["write_repository"],
  username: "oauth2",
};
const gitlab: SignInStatus = { origin: "https://gitlab.com", username: null, persistent: true };

function setup(listed: ReadonlyArray<SignInStatus> = []) {
  let changed: (statuses: ReadonlyArray<SignInStatus>) => void = () => undefined;
  const platform = {
    list: vi.fn().mockResolvedValue(listed),
    onChanged: vi.fn((listener) => {
      changed = listener;
      return Promise.resolve(() => undefined);
    }),
    signIn: vi.fn(),
    originOf: vi.fn(),
    cancel: vi.fn().mockResolvedValue(undefined),
    signOut: vi.fn().mockResolvedValue(true),
  };
  const service = new GitSignIns(platform as unknown as SignIns, { onDestroy: vi.fn() } as never);
  return {
    service,
    platform,
    changed: (statuses: ReadonlyArray<SignInStatus>) => changed(statuses),
  };
}

describe("GitSignIns", () => {
  it("knows who is signed in from the start and follows the backend", async () => {
    const { service, changed } = setup([gitlab]);
    await vi.waitFor(() => expect(service.status("https://gitlab.com")).toEqual(gitlab));

    changed([]);

    expect(service.status("https://gitlab.com")).toBeNull();
  });

  it("hands a failed sign-in back as its reason", async () => {
    const { service, platform } = setup();
    platform.signIn.mockRejectedValue("The sign-in was cancelled.");

    expect(await service.signIn("https://gitlab.com", provider)).toBe("The sign-in was cancelled.");
  });

  it("has the backend spell the origin of a remote, and none when it cannot be asked", async () => {
    const { service, platform } = setup();
    platform.originOf.mockResolvedValueOnce("https://gitlab.com");
    platform.originOf.mockRejectedValueOnce("no backend");

    expect(await service.originOf("https://GitLab.com:443/group/repo.git")).toBe(
      "https://gitlab.com",
    );
    expect(await service.originOf("https://gitlab.com/group/repo.git")).toBeNull();
  });

  it("reports a stored sign-in as no failure", async () => {
    const { service, platform } = setup();
    platform.signIn.mockResolvedValue(gitlab);

    expect(await service.signIn("https://gitlab.com", provider)).toBeNull();
    expect(platform.signIn).toHaveBeenCalledWith("https://gitlab.com", provider);
  });

  it("shows a sign-in waiting for the browser, and why it did not happen", async () => {
    const { service, platform } = setup();
    let fail: (reason: string) => void = () => undefined;
    platform.signIn.mockReturnValue(new Promise((_, reject) => (fail = reject)));

    const signingIn = service.signIn("https://gitlab.com", provider);
    expect(service.attempt("https://gitlab.com")).toEqual({ waiting: true });

    fail("The browser gave no answer.");
    await signingIn;
    expect(service.attempt("https://gitlab.com")).toEqual({
      waiting: false,
      failure: "The browser gave no answer.",
    });
  });

  it("shows no failure for a sign-in the user backed out of", async () => {
    const { service, platform } = setup();
    let fail: (reason: string) => void = () => undefined;
    platform.signIn.mockReturnValue(new Promise((_, reject) => (fail = reject)));

    const signingIn = service.signIn("https://gitlab.com", provider);
    service.cancel("https://gitlab.com");
    expect(platform.cancel).toHaveBeenCalledWith("https://gitlab.com");
    fail("The sign-in was cancelled.");

    expect(await signingIn).toBe("The sign-in was cancelled.");
    expect(service.attempt("https://gitlab.com")).toEqual({ waiting: false, failure: undefined });
  });

  it("cancels nothing that is not waiting", () => {
    const { service, platform } = setup();

    service.cancel("https://gitlab.com");

    expect(platform.cancel).not.toHaveBeenCalled();
  });
});
