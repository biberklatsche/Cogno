import { Opener } from "@cogno/platform";
import { DialogRef } from "@cogno/shared/ui";
import { describe, expect, it, vi } from "vitest";
import {
  GitCredentialDialogComponent,
  GitCredentialDialogResult,
} from "./git-credential-dialog.component";

function setup(origin = "https://gitlab.firma.de") {
  const close = vi.fn();
  const component = new GitCredentialDialogComponent(
    { close } as unknown as DialogRef<GitCredentialDialogResult>,
    {
      origin,
      rejected: false,
      label: "GitLab",
      provider: null,
      token: null,
      tokenPage: null,
    },
    {} as Opener,
  );
  return { component, close };
}

describe("GitCredentialDialogComponent", () => {
  it("hands git the typed name and token, the name trimmed and the token as it is", () => {
    const { component, close } = setup();
    component.name.set(" me ");
    component.secret.set(" glpat-token ");

    component.useTyped();

    expect(close).toHaveBeenCalledWith({
      kind: "typed",
      username: "me",
      password: " glpat-token ",
      remember: true,
    });
  });

  it("remembers a login only when asked to, and never over http", () => {
    for (const [origin, remember] of [
      ["https://gitlab.firma.de", false],
      ["http://gitlab.firma.de", true],
    ] as const) {
      const { component, close } = setup(origin);
      component.name.set("me");
      component.secret.set("secret");
      component.remember.set(remember);

      component.useTyped();

      expect(close).toHaveBeenCalledWith(expect.objectContaining({ remember: false }));
    }
  });

  it("does not answer git without a token", () => {
    const { component, close } = setup();
    component.name.set("me");

    component.useTyped();

    expect(close).not.toHaveBeenCalled();
  });
});
