import { provideZonelessChangeDetection, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { BrowserTestingModule, platformBrowserTesting } from "@angular/platform-browser/testing";
import type { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import type { SideMenuService } from "@cogno/core/workbench/side-menu/+state/side-menu.service";
import { of } from "rxjs";
import { describe, expect, it, vi } from "vitest";
import { GridListComponent } from "./grid-list.component";

TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());

describe("GridListComponent", () => {
  it("restores the maximized terminal when a pinned panel under it gets the keyboard", () => {
    const keyboardInPinnedPanel = signal(false);
    const minimizePane = vi.fn();
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    const component = TestBed.runInInjectionContext(
      () =>
        new GridListComponent(
          { maximizedTerminalId$: of("term-1"), minimizePane } as unknown as GridListService,
          { keyboardInPinnedPanel } as unknown as SideMenuService,
        ),
    );
    TestBed.tick();
    expect(minimizePane).not.toHaveBeenCalled();
    expect(component.panelsCovered()).toBe(true);

    keyboardInPinnedPanel.set(true);
    TestBed.tick();
    expect(minimizePane).toHaveBeenCalledOnce();
    expect(component.panelsCovered()).toBe(false);
  });
});
