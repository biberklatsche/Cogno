import { describe, expect, it } from "vitest";
import { browserSignIn, browserSignInHosts, gitHost, gitHostFor } from "./git-hosts";

describe("signing in in the browser", () => {
  it("lists the provider's own hosts for the settings", () => {
    expect(browserSignInHosts().map(({ label, origin }) => ({ label, origin }))).toEqual([
      { label: "GitHub", origin: "https://github.com" },
      { label: "GitLab", origin: "https://gitlab.com" },
      { label: "Codeberg", origin: "https://codeberg.org" },
    ]);
  });

  it("is offered on the provider's own host, as a public client", () => {
    expect(browserSignIn(gitHost("gitlab"), "gitlab.com", "https://gitlab.com")).toEqual({
      authorizeUrl: "https://gitlab.com/oauth/authorize",
      tokenUrl: "https://gitlab.com/oauth/token",
      scopes: ["read_repository", "write_repository"],
      clientId: expect.any(String),
      username: "oauth2",
    });
    expect(
      browserSignIn(gitHost("codeberg"), "codeberg.org", "https://codeberg.org"),
    ).not.toBeNull();
  });

  it("carries the secret GitHub demands", () => {
    expect(
      browserSignIn(gitHost("github"), "github.com", "https://github.com")?.clientSecret,
    ).toEqual(expect.any(String));
  });

  it("is not offered on an instance somebody runs themselves", () => {
    expect(
      browserSignIn(gitHost("gitlab"), "gitlab.firma.de", "https://gitlab.firma.de"),
    ).toBeNull();
    expect(
      browserSignIn(gitHost("github"), "github.firma.de", "https://github.firma.de"),
    ).toBeNull();
  });

  it("is not offered where no app can be registered", () => {
    expect(gitHost("azure").signIn).toBeUndefined();
    expect(gitHost("other").signIn).toBeUndefined();
  });
});

describe("browserSignIn", () => {
  const gitlab = gitHost("gitlab");

  it("is offered over https on the provider's own host", () => {
    expect(browserSignIn(gitlab, "gitlab.com", "https://gitlab.com")).not.toBeNull();
  });

  it("is not offered over http, where the token would travel in the clear", () => {
    expect(browserSignIn(gitlab, "gitlab.com", "http://gitlab.com")).toBeNull();
  });

  it("is not offered for a remote without an origin, as over ssh", () => {
    expect(browserSignIn(gitlab, "gitlab.com", null)).toBeNull();
  });

  it("is not offered on an instance somebody runs themselves", () => {
    expect(browserSignIn(gitlab, "gitlab.firma.de", "https://gitlab.firma.de")).toBeNull();
  });
});

describe("takesPassword", () => {
  it("is a matter of the provider, and of who runs the server", () => {
    expect(gitHost("github").takesPassword("github.firma.de")).toBe(false);
    expect(gitHost("gitlab").takesPassword("gitlab.com")).toBe(false);
    expect(gitHost("gitlab").takesPassword("gitlab.firma.de")).toBe(true);
    expect(gitHost("other").takesPassword("git.firma.de")).toBe(true);
  });
});

describe("gitHostFor", () => {
  it("takes a host for its owner, then for what the person said, then for nobody's", () => {
    const remembered = { "git.firma.de": "gitlab", "gitlab.com": "github" } as const;

    expect(gitHostFor("gitlab.com", remembered).id).toBe("gitlab");
    expect(gitHostFor("git.firma.de", remembered).id).toBe("gitlab");
    expect(gitHostFor("example.org", remembered).id).toBe("other");
  });

  it("guesses a self-managed server from its name until the person says otherwise", () => {
    expect(gitHostFor("gitlab.firma.de", {}).id).toBe("gitlab");
    expect(gitHostFor("github.firma.de", {}).id).toBe("github");
    expect(gitHostFor("gitlab.firma.de", { "gitlab.firma.de": "other" }).id).toBe("other");
  });
});
