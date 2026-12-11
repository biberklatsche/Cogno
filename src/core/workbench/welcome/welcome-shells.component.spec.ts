import { provideZonelessChangeDetection } from "@angular/core";
import { SIGNAL } from "@angular/core/primitives/signals";
import { TestBed } from "@angular/core/testing";
import { BrowserTestingModule, platformBrowserTesting } from "@angular/platform-browser/testing";
import { Shell } from "@cogno/platform/shells";
import { afterEach, describe, expect, it } from "vitest";
import { WelcomeShellsComponent } from "./welcome-shells.component";

TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());

const zsh: Shell = { name: "zsh", path: "/bin/zsh", shell_type: "ZSH" };
const bash: Shell = { name: "bash", path: "/bin/bash", shell_type: "Bash" };

describe("WelcomeShellsComponent", () => {
  afterEach(() => TestBed.resetTestingModule());

  it("keeps the last shell checked", () => {
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    const component = TestBed.runInInjectionContext(() => new WelcomeShellsComponent());
    const node = component.shells[SIGNAL];
    node.applyValueToInputSignal(node, [zsh, bash]);
    const toggle = (shell: Shell, target: { checked: boolean }) =>
      (component as unknown as { toggle(shell: Shell, event: Event): void }).toggle(shell, {
        target,
      } as unknown as Event);

    toggle(zsh, { checked: false });
    const last = { checked: false };
    toggle(bash, last);

    expect(last.checked).toBe(true);
    expect([...component.off()]).toEqual([zsh]);
  });
});
