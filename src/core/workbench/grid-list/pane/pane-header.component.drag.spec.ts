import { InputSignal, provideZonelessChangeDetection } from "@angular/core";
import { SIGNAL } from "@angular/core/primitives/signals";
import { TestBed } from "@angular/core/testing";
import { BrowserTestingModule, platformBrowserTesting } from "@angular/platform-browser/testing";
import { AppBus } from "@cogno/core/workbench/bus/app-bus";
import { BusyIndicatorService } from "@cogno/core/workbench/busy-indicator/busy-indicator.service";
import { DragDropService } from "@cogno/core/workbench/drag-drop/drag-drop.service";
import { DragPreviewService } from "@cogno/core/workbench/drag-drop/drag-preview.service";
import { DropService } from "@cogno/core/workbench/drag-drop/drop.service";
import type { DropTarget } from "@cogno/core/workbench/drag-drop/drop-target";
import { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import type { SideMenuService } from "@cogno/core/workbench/side-menu/+state/side-menu.service";
import { TerminalSessionRegistry } from "@cogno/core/workbench/terminal/+state/terminal-session.registry";
import { Observable, of } from "rxjs";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { PaneHeaderComponent } from "./pane-header.component";

TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());

const headerRectangle = { width: 300, height: 20 } as DOMRect;

function mouseDown(overrides: Partial<{ button: number; clientX: number; clientY: number }> = {}) {
  const currentTarget = document.createElement("div");
  vi.spyOn(currentTarget, "getBoundingClientRect").mockReturnValue(headerRectangle);
  return {
    button: 0,
    clientX: 100,
    clientY: 100,
    target: currentTarget,
    currentTarget,
    preventDefault: vi.fn(),
    stopPropagation: vi.fn(),
    ...overrides,
  } as unknown as MouseEvent & {
    preventDefault: ReturnType<typeof vi.fn>;
    stopPropagation: ReturnType<typeof vi.fn>;
  };
}

/** The specs run JIT without the compiler, so a signal input is fed through its node. */
function setInput<T>(input: InputSignal<T>, value: T): void {
  const node = input[SIGNAL];
  node.applyValueToInputSignal(node, value);
}

/** Counts the listeners added to `window` from now on that were not removed again. */
function trackWindowListeners(): () => number {
  const listeners: unknown[] = [];
  const active = new Set<string>();
  const key = (type: string, listener: unknown) => {
    if (!listeners.includes(listener)) listeners.push(listener);
    return `${type}:${listeners.indexOf(listener)}`;
  };
  const add = window.addEventListener.bind(window);
  const remove = window.removeEventListener.bind(window);
  const addSpy = vi.spyOn(window, "addEventListener").mockImplementation(((
    type: string,
    listener: EventListener,
    options?: boolean,
  ) => {
    active.add(key(type, listener));
    add(type, listener, options);
  }) as typeof window.addEventListener);
  const removeSpy = vi.spyOn(window, "removeEventListener").mockImplementation(((
    type: string,
    listener: EventListener,
    options?: boolean,
  ) => {
    active.delete(key(type, listener));
    remove(type, listener, options);
  }) as typeof window.removeEventListener);
  onTestFinished(() => {
    addSpy.mockRestore();
    removeSpy.mockRestore();
  });
  return () => active.size;
}

function windowMouse(type: "mousemove" | "mouseup", clientX: number, clientY: number, button = 0) {
  window.dispatchEvent(new MouseEvent(type, { clientX, clientY, button, bubbles: true }));
}

/**
 * Pins the press / threshold / drag / drop behaviour of the pane header: the
 * drag runs through the window's drag service, and the release does what the
 * target under the pointer says.
 */
describe("PaneHeaderComponent drag interaction", () => {
  let component: PaneHeaderComponent;
  let dragDrop: DragDropService;
  let gridListService: {
    activeGridIsSplit$: Observable<boolean>;
    maximizedTerminalId$: Observable<string | undefined>;
    focusActiveTerminal: ReturnType<typeof vi.fn>;
  };
  let drops: { drop: ReturnType<typeof vi.fn> };
  let dragPreview: {
    startDragPreview: ReturnType<typeof vi.fn>;
    updateDragPreviewPosition: ReturnType<typeof vi.fn>;
    stopDragPreview: ReturnType<typeof vi.fn>;
  };

  /** Presses the header, moves past the threshold, aims at `target` and releases. */
  function dropOn(target: DropTarget | undefined): void {
    component.startPaneDrag(mouseDown());
    windowMouse("mousemove", 110, 100);
    dragDrop.aim(target);
    windowMouse("mouseup", 110, 100);
  }

  beforeEach(() => {
    gridListService = {
      activeGridIsSplit$: of(false),
      maximizedTerminalId$: of(undefined),
      focusActiveTerminal: vi.fn(),
    };
    drops = { drop: vi.fn() };
    dragPreview = {
      startDragPreview: vi.fn(),
      updateDragPreviewPosition: vi.fn(),
      stopDragPreview: vi.fn(),
    };
    dragDrop = new DragDropService(
      dragPreview as unknown as DragPreviewService,
      drops as unknown as DropService,
    );

    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    component = TestBed.runInInjectionContext(() => {
      const created = new PaneHeaderComponent(
        gridListService as unknown as GridListService,
        dragDrop,
        { forTerminal$: () => of([]) } as unknown as BusyIndicatorService,
        { forTerminal$: () => of({ running: "", missing: "", why: "" }) } as never,
        { hasOpenPinnedPanel: () => false } as unknown as SideMenuService,
        new TerminalSessionRegistry(),
        new AppBus(),
      );
      setInput(created.title, "zsh");
      setInput(created.terminalId, "term-1");
      return created;
    });
  });

  afterEach(() => {
    dragDrop.end();
  });

  it("takes the press for itself and keeps terminal focus", () => {
    const event = mouseDown();

    component.startPaneDrag(event);

    expect(event.preventDefault).toHaveBeenCalled();
    expect(event.stopPropagation).toHaveBeenCalled();
    expect(gridListService.focusActiveTerminal).toHaveBeenCalledTimes(1);
    expect(dragDrop.dragged()).toBeUndefined();
  });

  it("drags nothing below the 4px threshold", () => {
    component.startPaneDrag(mouseDown());
    windowMouse("mousemove", 103, 97);

    expect(dragDrop.dragged()).toBeUndefined();
    expect(dragPreview.startDragPreview).not.toHaveBeenCalled();
  });

  it.each([
    ["horizontally", 104, 100],
    ["vertically", 100, 96],
  ])("drags the pane once the pointer moved 4px %s", (_axis, clientX, clientY) => {
    component.startPaneDrag(mouseDown());
    windowMouse("mousemove", clientX, clientY);

    expect(dragDrop.dragged()).toEqual({ kind: "pane", terminalId: "term-1", title: "zsh" });
    expect(dragPreview.startDragPreview).toHaveBeenCalledExactlyOnceWith(
      headerRectangle,
      clientX,
      clientY,
    );
  });

  it("drops the pane, with its title, on what it is released over", () => {
    dropOn({ kind: "pane", terminalId: "term-2", side: "bottom" });

    expect(drops.drop).toHaveBeenCalledExactlyOnceWith(
      { kind: "pane", terminalId: "term-1", title: "zsh" },
      { kind: "pane", terminalId: "term-2", side: "bottom" },
    );
  });

  it("changes nothing when released over no target, or without having moved", () => {
    dropOn(undefined);
    component.startPaneDrag(mouseDown());
    windowMouse("mouseup", 100, 100);

    expect(drops.drop).not.toHaveBeenCalled();
    expect(gridListService.focusActiveTerminal).toHaveBeenCalled();
  });

  it("ends the drag without a drop when another button is released", () => {
    component.startPaneDrag(mouseDown());
    windowMouse("mousemove", 110, 100);
    dragDrop.aim({ kind: "gap" });
    windowMouse("mouseup", 110, 100, 2);

    expect(dragDrop.dragged()).toBeUndefined();
    expect(drops.drop).not.toHaveBeenCalled();
    expect(dragPreview.stopDragPreview).toHaveBeenCalled();
  });

  it("ignores a press with another button", () => {
    const event = mouseDown({ button: 2 });

    component.startPaneDrag(event);
    windowMouse("mousemove", 200, 200);

    expect(event.preventDefault).not.toHaveBeenCalled();
    expect(dragDrop.dragged()).toBeUndefined();
  });

  it("leaves no window listener behind after a release", () => {
    const activeWindowListeners = trackWindowListeners();

    component.startPaneDrag(mouseDown());
    expect(activeWindowListeners()).toBe(2);
    window.dispatchEvent(new MouseEvent("mouseup", { button: 0 }));
    expect(activeWindowListeners()).toBe(0);
  });
});
