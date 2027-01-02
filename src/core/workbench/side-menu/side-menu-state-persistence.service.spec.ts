import { provideZonelessChangeDetection, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { BrowserTestingModule, platformBrowserTesting } from "@angular/platform-browser/testing";
import { AppBus } from "@cogno/core/workbench/bus/app-bus";
import type { FeatureHost } from "@cogno/core/workbench/feature-host/feature-host";
import type { SideMenuService } from "@cogno/core/workbench/side-menu/+state/side-menu.service";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getDestroyRef } from "../../../__test__/destroy-ref";
import {
  SideMenuPanelByTitleEntity,
  SideMenuPanelEntity,
  SideMenuStateRepository,
} from "./side-menu-state.repository";
import { SideMenuStatePersistenceService } from "./side-menu-state-persistence.service";

TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());

const state = { is_pinned: 1, is_expanded: 0, width_pixels: 420, is_open: 1, position: 0 };

describe("SideMenuStatePersistenceService", () => {
  let bus: AppBus;
  let keptByTitle: SideMenuPanelByTitleEntity[];
  let kept: SideMenuPanelEntity[];
  let repository: {
    loadPanels: ReturnType<typeof vi.fn>;
    savePanels: ReturnType<typeof vi.fn>;
    loadPanelsByTitle: ReturnType<typeof vi.fn>;
    carryOver: ReturnType<typeof vi.fn>;
  };
  let sideMenu: Record<string, ReturnType<typeof vi.fn> | ReturnType<typeof signal>>;
  let panels: Array<{ id: string; label: string }>;

  async function start(): Promise<void> {
    TestBed.runInInjectionContext(
      () =>
        new SideMenuStatePersistenceService(
          bus,
          sideMenu as unknown as SideMenuService,
          repository as unknown as SideMenuStateRepository,
          { getSideMenuFeatureDefinitions: () => panels } as unknown as FeatureHost,
          getDestroyRef(),
        ),
    );
    bus.publish({ type: "DBInitialized" });
    await vi.waitFor(() => expect(sideMenu["reopen"]).toHaveBeenCalled());
  }

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    bus = new AppBus();
    keptByTitle = [];
    kept = [];
    panels = [
      { id: "git", label: "Git" },
      { id: "remote", label: "Remote Machines" },
    ];
    repository = {
      loadPanels: vi.fn(async () => kept),
      savePanels: vi.fn(async () => {}),
      loadPanelsByTitle: vi.fn(async () => keptByTitle),
      carryOver: vi.fn(async (carried: SideMenuPanelEntity[]) => {
        kept = carried;
        keptByTitle = [];
      }),
    };
    sideMenu = {
      idsToBringBack: signal(new Set<string>()),
      pinnedIds: signal(new Set<string>()),
      expandingIds: signal(new Set<string>()),
      panelWidths: signal(new Map<string, number>()),
      draggedOrder: signal<string[]>([]),
      restorePinnedIds: vi.fn(),
      restoreExpandingIds: vi.fn(),
      setPanelWidths: vi.fn(),
      restoreOrder: vi.fn(),
      reopen: vi.fn(),
    };
  });

  it("restores the panels by their id", async () => {
    kept = [{ panel_id: "git", ...state }];

    await start();

    expect(repository.carryOver).not.toHaveBeenCalled();
    expect(sideMenu["restorePinnedIds"]).toHaveBeenCalledWith(["git"]);
    expect(sideMenu["setPanelWidths"]).toHaveBeenCalledWith(new Map([["git", 420]]));
    expect(sideMenu["reopen"]).toHaveBeenCalledWith(["git"]);
  });

  it("carries panels an older version kept by title over to their id, once", async () => {
    keptByTitle = [
      { label: "Remote Machines", ...state },
      { label: "Settings", ...state, position: 1 },
      { label: "A panel that is gone", ...state, position: 2 },
    ];

    await start();

    expect(repository.carryOver).toHaveBeenCalledExactlyOnceWith([
      { panel_id: "remote", ...state },
      { panel_id: "settings", ...state, position: 1 },
    ]);
    expect(sideMenu["restorePinnedIds"]).toHaveBeenCalledWith(["remote", "settings"]);
  });

  it("leaves the titles for the next start when the features did not come up", async () => {
    keptByTitle = [{ label: "Git", ...state }];
    panels = [];

    await start();

    expect(repository.carryOver).not.toHaveBeenCalled();
  });
});
