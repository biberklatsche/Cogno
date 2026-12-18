import { InputSignal, provideZonelessChangeDetection, signal } from "@angular/core";
import { SIGNAL } from "@angular/core/primitives/signals";
import { TestBed } from "@angular/core/testing";
import { BrowserTestingModule, platformBrowserTesting } from "@angular/platform-browser/testing";
import type { SessionHost, SessionRuntime } from "@cogno/core/session/host/session-host";
import { AppBus } from "@cogno/core/workbench/bus/app-bus";
import { BusyIndicatorService } from "@cogno/core/workbench/busy-indicator/busy-indicator.service";
import { DragDropService } from "@cogno/core/workbench/drag-drop/drag-drop.service";
import { DragPreviewService } from "@cogno/core/workbench/drag-drop/drag-preview.service";
import { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import type { SideMenuService } from "@cogno/core/workbench/side-menu/+state/side-menu.service";
import { TerminalSessionRegistry } from "@cogno/core/workbench/terminal/+state/terminal-session.registry";
import { BehaviorSubject, NEVER, of } from "rxjs";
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
  let sessions: TerminalSessionRegistry;
  let bus: AppBus;

  /** The pane's session, shown here or read along. */
  function register(readers: readonly (string | undefined)[], takenBy?: string) {
    const runtime: SessionRuntime = takenBy
      ? { status: "takenOver", takenBy }
      : { status: "running" };
    const host = {
      facts$: NEVER,
      runtime$: new BehaviorSubject(runtime),
      readsAlong$: of(!!takenBy),
      readers$: of(readers),
      stopReadAlong: vi.fn(),
    };
    sessions.register("term-1", {} as never, host as unknown as SessionHost);
    return host;
  }

  beforeEach(() => {
    sessions = new TerminalSessionRegistry();
    bus = new AppBus();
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
        { forTerminal$: () => of("office") } as never,
        { hasOpenPinnedPanel } as unknown as SideMenuService,
        sessions,
        bus,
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

  it("names the machine the shell runs on, and only once when it also reads along", () => {
    TestBed.tick();
    expect(component.machine()).toBe("office");

    register(["office"]);
    expect(component.tag()?.text).toBe("office reads along");
    expect(component.machine()).toBeUndefined();

    register(["laptop"]);
    expect(component.machine()).toBe("office");
  });

  it("shows for a terminal alone while another Cogno is at its shell", () => {
    TestBed.tick();
    gridListService.activeGridIsSplit$.next(false);
    expect(component.shouldShow()).toBe(false);

    const host = register(["laptop"]);
    expect(component.shouldShow()).toBe(true);

    component.actOnTag("reading");
    expect(host.stopReadAlong).toHaveBeenCalled();
  });

  it("says who types in a shell read along here, and takes it over", () => {
    TestBed.tick();
    register([], "laptop");
    vi.spyOn(bus, "publish");

    expect(component.tag()).toMatchObject({ kind: "typing", text: "laptop is typing" });
    component.actOnTag("typing");

    expect(bus.publish).toHaveBeenCalledWith({ type: "ReattachTerminal", payload: "term-1" });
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
