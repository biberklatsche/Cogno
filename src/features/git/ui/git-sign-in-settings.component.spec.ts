import type { DestroyRef } from "@angular/core";
import type { SignInStatus } from "@cogno/platform";
import { describe, expect, it, vi } from "vitest";
import type { GitSignIns, SignInAttempt } from "../git-sign-ins.service";
import { GitSignInSettingsComponent } from "./git-sign-in-settings.component";

function settingsWith(
  statuses: ReadonlyArray<SignInStatus>,
  attempts: Readonly<Record<string, SignInAttempt>> = {},
) {
  const onDestroy: Array<() => void> = [];
  const signIns = {
    statuses: () => statuses,
    status: (origin: string) => statuses.find((status) => status.origin === origin) ?? null,
    attempt: (origin: string) => attempts[origin],
    cancel: vi.fn(),
  };
  const component = new GitSignInSettingsComponent(
    signIns as unknown as GitSignIns,
    {
      onDestroy: (callback: () => void) => onDestroy.push(callback),
    } as unknown as DestroyRef,
  );
  return {
    component,
    signIns,
    close: () => {
      for (const callback of onDestroy) callback();
    },
  };
}

describe("GitSignInSettingsComponent", () => {
  it("lists the hosts Cogno signs in to, and how each stands", () => {
    const { component } = settingsWith([
      { origin: "https://github.com", username: null, persistent: true },
      { origin: "https://gitlab.com", username: null, persistent: false },
    ]);

    expect(component.hosts.map((host) => [host.label, component.note(host)])).toEqual([
      ["GitHub", undefined],
      ["GitLab", "Until Cogno quits"],
      ["Codeberg", undefined],
    ]);
  });

  it("lists a server signed in to by hand, next to the hosts it knows", () => {
    const { component } = settingsWith([
      { origin: "https://github.com", username: null, persistent: true },
      { origin: "https://gitlab.firma.de:8443", username: "me", persistent: true },
      { origin: "https://myorg@dev.azure.com", username: "bob", persistent: true },
    ]);

    expect(component.otherServers().map((server) => server.name)).toEqual([
      "gitlab.firma.de:8443 (me)",
      "dev.azure.com (bob)",
    ]);
  });

  it("shows a sign-in still waiting for the browser", () => {
    const { component } = settingsWith([], { "https://github.com": { waiting: true } });

    expect(component.note(component.hosts[0])).toBe("Finish in your browser…");
  });

  it("backs out of what still waits for the browser when the settings close", () => {
    const { component, signIns, close } = settingsWith([]);

    close();

    expect(signIns.cancel.mock.calls.map(([origin]) => origin)).toEqual(
      component.hosts.map((host) => host.origin),
    );
  });
});
