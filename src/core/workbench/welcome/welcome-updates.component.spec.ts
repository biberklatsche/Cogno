import { provideZonelessChangeDetection } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { BrowserTestingModule, platformBrowserTesting } from "@angular/platform-browser/testing";
import { Opener } from "@cogno/platform/opener";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WelcomeUpdatesComponent } from "./welcome-updates.component";

TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());

describe("WelcomeUpdatesComponent", () => {
  afterEach(() => TestBed.resetTestingModule());

  it("says no until the user says yes, and opens the privacy page in the browser", () => {
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    const openUrl = vi.fn().mockResolvedValue(undefined);
    const component = TestBed.runInInjectionContext(
      () => new WelcomeUpdatesComponent({ openUrl } as unknown as Opener),
    );

    expect(component.check()).toBe(false);
    (component as unknown as { openPrivacy(): void }).openPrivacy();

    expect(openUrl).toHaveBeenCalledWith("https://cogno.rocks/privacy/");
  });
});
