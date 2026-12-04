import { Injector, provideZonelessChangeDetection, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { BrowserTestingModule, platformBrowserTesting } from "@angular/platform-browser/testing";
import type { SideMenuFeatureHandleContract } from "@cogno/core/api/contributions";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentSharing } from "./agent-sharing.service";
import type { CodingAgentStartupService } from "./coding-agent-startup.service";
import type { AgentAttention, CodingAgentStatusService } from "./coding-agent-status.service";
import { CodingAgentsSideMenuLifecycle } from "./coding-agents-side-menu.lifecycle";

TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());

describe("CodingAgentsSideMenuLifecycle", () => {
  let attention: ReturnType<typeof signal<AgentAttention>>;
  let rescan: ReturnType<typeof vi.fn>;
  let statusService: {
    attention: typeof attention;
    start: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
  };
  let sharing: { start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn> };
  let handle: SideMenuFeatureHandleContract;
  let lifecycle: ReturnType<CodingAgentsSideMenuLifecycle["create"]>;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    attention = signal<AgentAttention>(undefined);
    rescan = vi.fn().mockResolvedValue(undefined);
    statusService = { attention, start: vi.fn(), stop: vi.fn() };
    sharing = { start: vi.fn(), stop: vi.fn() };
    handle = {
      dismiss: vi.fn(),
      registerKeybindListener: vi.fn(),
      updateBadgeColor: vi.fn(),
    };
    lifecycle = new CodingAgentsSideMenuLifecycle(
      { rescan } as unknown as CodingAgentStartupService,
      statusService as unknown as CodingAgentStatusService,
      sharing as unknown as AgentSharing,
    ).create(TestBed.inject(Injector), handle);
  });

  it("follows the agents and scans for them while the feature is on, and stops when it is off", () => {
    lifecycle.onModeChange?.("on");
    expect(statusService.start).toHaveBeenCalledOnce();
    expect(sharing.start).toHaveBeenCalledOnce();
    expect(rescan).toHaveBeenCalledOnce();

    lifecycle.onModeChange?.("off");
    expect(statusService.stop).toHaveBeenCalledOnce();
    expect(sharing.stop).toHaveBeenCalledOnce();
  });

  it("colours the menu badge by attention while the feature is on", () => {
    lifecycle.onModeChange?.("on");
    TestBed.tick();
    expect(handle.updateBadgeColor).toHaveBeenLastCalledWith(undefined);

    attention.set("question");
    TestBed.tick();
    expect(handle.updateBadgeColor).toHaveBeenLastCalledWith("var(--color-yellow)");

    attention.set("error");
    TestBed.tick();
    expect(handle.updateBadgeColor).toHaveBeenLastCalledWith("var(--color-red)");
  });

  it("stops updating the badge once the feature is off", () => {
    lifecycle.onModeChange?.("on");
    TestBed.tick();
    lifecycle.onModeChange?.("off");
    const calls = vi.mocked(handle.updateBadgeColor).mock.calls.length;

    attention.set("error");
    TestBed.tick();
    expect(vi.mocked(handle.updateBadgeColor).mock.calls.length).toBe(calls);
  });

  it("rescans on open", () => {
    lifecycle.onOpen?.();
    expect(rescan).toHaveBeenCalled();
  });
});
