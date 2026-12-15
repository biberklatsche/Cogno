import { InputSignal, provideZonelessChangeDetection, signal } from "@angular/core";
import { SIGNAL } from "@angular/core/primitives/signals";
import { TestBed } from "@angular/core/testing";
import { BrowserTestingModule, platformBrowserTesting } from "@angular/platform-browser/testing";
import { BusyIndicatorService } from "@cogno/core/workbench/busy-indicator/busy-indicator.service";
import { DragDropService } from "@cogno/core/workbench/drag-drop/drag-drop.service";
import { DragPreviewService } from "@cogno/core/workbench/drag-drop/drag-preview.service";
import { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import type { SideMenuService } from "@cogno/core/workbench/side-menu/+state/side-menu.service";
import { BehaviorSubject, of } from "rxjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PaneHeaderComponent } from "./pane-header.component";

TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());

/** The specs run JIT without the compiler, so a signal input is fed through its node. */
function setInput<T>(input: InputSignal<T>, value: T): void {
  const node = input[SIGNAL];
  node.applyValueToInputSignal(node, value);
}

describe("PaneHeaderComponent", () => {
  let component: PaneHeaderComponent;
  let maximizedTerminalId: BehaviorSubject<string | undefined>;
  let gridListService: {
    activeGridIsSplit$: BehaviorSubject<boolean>;
    maximizedTerminalId$: BehaviorSubject<string | undefined>;
    togglePaneMaximize: ReturnType<typeof vi.fn>;
  };
  const hasOpenPinnedPanel = signal(false);

  beforeEach(() => {
    maximizedTerminalId = new BehaviorSubject<string | undefined>(undefined);
    gridListService = {
      activeGridIsSplit$: new BehaviorSubject(true),
      maximizedTerminalId$: maximizedTerminalId,
      togglePaneMaximize: vi.fn(),
    };
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    component = TestBed.runInInjectionContext(() => {
      const created = new PaneHeaderComponent(
        gridListService as unknown as GridListService,
        new DragDropService({} as DragPreviewService, {} as never),
        { forTerminal$: () => of([]) } as unknown as BusyIndicatorService,
        { forTerminal$: () => of("") } as never,
        { hasOpenPinnedPanel } as unknown as SideMenuService,
      );
      setInput(created.title, "zsh");
      setInput(created.terminalId, "term-1");
      return created;
    });
  });

  it("shows beside another pane or a pinned side panel, not for a terminal alone", () => {
    expect(component.shouldShow()).toBe(true);

    gridListService.activeGridIsSplit$.next(false);
    expect(component.shouldShow()).toBe(false);

    hasOpenPinnedPanel.set(true);
    expect(component.shouldShow()).toBe(true);
    hasOpenPinnedPanel.set(false);
  });

  it("maximizes this pane", () => {
    component.toggleMaximize();

    expect(gridListService.togglePaneMaximize).toHaveBeenCalledWith("term-1");
  });

  it("knows whether this pane is the maximized one", () => {
    expect(component.isMaximized()).toBe(false);

    maximizedTerminalId.next("term-1");
    expect(component.isMaximized()).toBe(true);

    maximizedTerminalId.next("term-2");
    expect(component.isMaximized()).toBe(false);
  });
});
