import { provideZonelessChangeDetection, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { BrowserTestingModule, platformBrowserTesting } from "@angular/platform-browser/testing";
import { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import { TabListService } from "@cogno/core/workbench/tab-list/+state/tab-list.service";
import { WorkspaceState } from "@cogno/core/workbench/workspace/workspace.model";
import { WorkspaceHostApplicationService } from "@cogno/core/workbench/workspace/workspace-host-application.service";
import { Subject } from "rxjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TerminalPlacementAdapterService } from "./terminal-placement.adapter.service";

TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());

describe("TerminalPlacementAdapterService", () => {
  let grids$: Subject<unknown>;
  let tabs$: Subject<unknown>;
  let workspaceList: ReturnType<typeof signal<WorkspaceState[]>>;
  let remote$: Subject<unknown>;
  let remoteTerminals: unknown;
  let hostOfOpen: string | undefined;
  let service: TerminalPlacementAdapterService;

  beforeEach(() => {
    hostOfOpen = undefined;
    grids$ = new Subject();
    tabs$ = new Subject();
    workspaceList = signal<WorkspaceState[]>([
      { id: "ws-a", name: "Alpha", grids: [], tabs: [], stacks: [] },
      { id: "ws-b", name: "Beta", color: "blue", grids: [], tabs: [], stacks: [] },
    ]);

    remote$ = new Subject();
    remoteTerminals = {
      sessions$: remote$,
      hostOf: (id: string) => (id === "r-1" ? "office-id" : undefined),
      sessionOf: () => ({
        placement: {
          workspace: { id: "w", name: "Cogno", position: 2, color: "magenta" },
          tab: { id: "t", title: "claude", position: 4 },
        },
      }),
    };
    const gridListService = {
      grids$,
      findWorkspaceIdentifierByTerminalId: vi.fn((terminalId: string) =>
        terminalId === "t-1" ? "ws-b" : undefined,
      ),
      findHostByTerminalId: vi.fn(() => hostOfOpen),
      findTabIdByTerminalId: vi.fn((terminalId: string) =>
        terminalId === "t-1" ? "tab-2" : undefined,
      ),
    };
    const tabListService = {
      slots$: tabs$,
      getTabConfigs: vi.fn(() => [
        { tabId: "tab-1", systemTitle: "first" },
        { tabId: "tab-2", systemTitle: "zsh", userTitle: "Agent", color: "red" },
      ]),
    };

    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    service = TestBed.runInInjectionContext(
      () =>
        new TerminalPlacementAdapterService(
          gridListService as unknown as GridListService,
          tabListService as unknown as TabListService,
          { workspaceList } as unknown as WorkspaceHostApplicationService,
          remoteTerminals as never,
          { labelOf: () => "office", machines$: remote$ } as never,
        ),
    );
  });

  it("resolves workspace and tab in display order", () => {
    expect(service.getPlacement("t-1")).toEqual({
      workspaceId: "ws-b",
      workspaceName: "Beta",
      workspaceColor: "blue",
      workspacePosition: 1,
      tabTitle: "Agent",
      tabColor: "red",
      tabIndex: 1,
    });
  });

  it("names the machine of a terminal of another one that is open here", () => {
    hostOfOpen = "office-id";
    expect(service.getPlacement("t-1")).toMatchObject({ workspaceName: "Beta", machine: "office" });
  });

  it("places a terminal of another machine that is not open here where it is there, last", () => {
    expect(service.getPlacement("r-1")).toMatchObject({
      workspaceId: "office-id:w",
      workspaceName: "office: Cogno",
      workspaceColor: "magenta",
      tabTitle: "claude",
      tabIndex: 4,
      machine: "office",
    });
    expect(service.getPlacement("r-1")?.workspacePosition).toBeGreaterThan(1000);
  });

  it("returns undefined for a terminal that is not laid out", () => {
    expect(service.getPlacement("unknown")).toBeUndefined();
  });

  it("signals a change when tabs, grids or workspaces change", () => {
    const changes = vi.fn();
    const subscription = service.changes$.subscribe(changes);

    tabs$.next([]);
    grids$.next([]);
    workspaceList.set([]);
    TestBed.tick();

    expect(changes).toHaveBeenCalledTimes(3);
    subscription.unsubscribe();
  });
});
