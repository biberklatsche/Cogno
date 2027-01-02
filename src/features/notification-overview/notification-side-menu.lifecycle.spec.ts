import { Injector, provideZonelessChangeDetection, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { BrowserTestingModule, platformBrowserTesting } from "@angular/platform-browser/testing";
import type { SideMenuFeatureHandleContract } from "@cogno/core/api/contributions";
import type { NotificationCenterPort } from "@cogno/core/api/notification-center-port";
import { Subject } from "rxjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NotificationCenterStateService } from "./notification-center-state.service";
import { NotificationSideMenuLifecycle } from "./notification-side-menu.lifecycle";

TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());

describe("NotificationSideMenuLifecycle", () => {
  let unread: ReturnType<typeof signal<boolean>>;
  let stateService: {
    unread: typeof unread;
    start: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
    markRead: ReturnType<typeof vi.fn>;
  };
  let handle: SideMenuFeatureHandleContract;
  let overviewRequested: Subject<void>;
  let lifecycle: ReturnType<NotificationSideMenuLifecycle["create"]>;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    unread = signal(false);
    stateService = { unread, start: vi.fn(), stop: vi.fn(), markRead: vi.fn() };
    overviewRequested = new Subject();
    handle = {
      open: vi.fn(),
      dismiss: vi.fn(),
      showBeside: vi.fn(),
      registerKeybindListener: vi.fn(),
      updateBadgeColor: vi.fn(),
    };
    lifecycle = new NotificationSideMenuLifecycle(
      stateService as unknown as NotificationCenterStateService,
      { overviewRequested$: overviewRequested } as unknown as NotificationCenterPort,
    ).create(TestBed.inject(Injector), handle);
  });

  it("brings its panel up when the notifications are asked for, while the feature is on", () => {
    lifecycle.onModeChange?.("on");
    overviewRequested.next();
    expect(handle.open).toHaveBeenCalledOnce();

    lifecycle.onModeChange?.("off");
    overviewRequested.next();
    expect(handle.open).toHaveBeenCalledOnce();
  });

  it("collects while the feature is on and stops without a dot when it is off", () => {
    lifecycle.onModeChange?.("on");
    expect(stateService.start).toHaveBeenCalledOnce();

    lifecycle.onModeChange?.("off");
    expect(stateService.stop).toHaveBeenCalledOnce();
    expect(handle.updateBadgeColor).toHaveBeenLastCalledWith(undefined);
  });

  it("shows the dot while something is unread and marks it read on open", () => {
    lifecycle.onModeChange?.("on");
    unread.set(true);
    TestBed.tick();
    expect(handle.updateBadgeColor).toHaveBeenLastCalledWith("var(--highlight-color)");

    lifecycle.onOpen?.();
    expect(stateService.markRead).toHaveBeenCalledOnce();
    unread.set(false);
    TestBed.tick();
    expect(handle.updateBadgeColor).toHaveBeenLastCalledWith(undefined);
  });
});
