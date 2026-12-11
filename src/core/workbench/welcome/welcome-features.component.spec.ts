import { provideZonelessChangeDetection } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { BrowserTestingModule, platformBrowserTesting } from "@angular/platform-browser/testing";
import { afterEach, describe, expect, it } from "vitest";
import { WelcomeFeaturesComponent } from "./welcome-features.component";

TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());

const checkbox = (checked: boolean) => ({ target: { checked } }) as unknown as Event;

describe("WelcomeFeaturesComponent", () => {
  afterEach(() => TestBed.resetTestingModule());

  it("turns a feature off when unchecked and on again when checked", () => {
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    const component = TestBed.runInInjectionContext(() => new WelcomeFeaturesComponent());
    const toggle = (component as unknown as { toggle(path: string, event: Event): void }).toggle;

    toggle.call(component, "feature.git", checkbox(false));
    expect([...component.off()]).toEqual(["feature.git"]);

    toggle.call(component, "feature.git", checkbox(true));
    expect([...component.off()]).toEqual([]);
  });
});
