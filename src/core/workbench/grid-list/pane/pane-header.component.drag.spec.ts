import { InputSignal, provideZonelessChangeDetection } from "@angular/core";
import { SIGNAL } from "@angular/core/primitives/signals";
import { TestBed } from "@angular/core/testing";
import { BrowserTestingModule, platformBrowserTesting } from "@angular/platform-browser/testing";
import { BusyIndicatorService } from "@cogno/core/workbench/busy-indicator/busy-indicator.service";
import { DragDropService } from "@cogno/core/workbench/drag-drop/drag-drop.service";
import { DragPreviewService } from "@cogno/core/workbench/drag-drop/drag-preview.service";
import type { DropTarget } from "@cogno/core/workbench/drag-drop/drop-target";
import { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import { TabListService } from "@cogno/core/workbench/tab-list/+state/tab-list.service";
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
    swapPanes: ReturnType<typeof vi.fn>;
    movePane: ReturnType<typeof vi.fn>;
    movePaneToNewTab: ReturnType<typeof vi.fn>;
    focusActiveTerminal: ReturnType<typeof vi.fn>;
  };
  let tabListService: {
    currentTabOfSlot: ReturnType<typeof vi.fn>;
    selectTab: ReturnType<typeof vi.fn>;
    placeSlot: ReturnType<typeof vi.fn>;
    placeTabInStack: ReturnType<typeof vi.fn>;
  };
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
      swapPanes: vi.fn(),
      movePane: vi.fn(),
      movePaneToNewTab: vi.fn(() => "new-tab"),
      focusActiveTerminal: vi.fn(),
    };
    tabListService = {
      currentTabOfSlot: vi.fn((id: string) => (id === "stack-1" ? "tab-3" : id)),
      selectTab: vi.fn(),
      placeSlot: vi.fn(),
      placeTabInStack: vi.fn(),
    };
    dragPreview = {
      startDragPreview: vi.fn(),
      updateDragPreviewPosition: vi.fn(),
      stopDragPreview: vi.fn(),
    };
    dragDrop = new DragDropService(dragPreview as unknown as DragPreviewService);

    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    component = TestBed.runInInjectionContext(() => {
      const created = new PaneHeaderComponent(
        gridListService as unknown as GridListService,
        tabListService as unknown as TabListService,
        dragDrop,
        { forTerminal$: () => of([]) } as unknown as BusyIndicatorService,
        { forTerminal$: () => of("") } as never,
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

    expect(dragDrop.dragged()).toEqual({ kind: "pane", terminalId: "term-1" });
    expect(dragPreview.startDragPreview).toHaveBeenCalledExactlyOnceWith(
      headerRectangle,
      clientX,
      clientY,
    );
  });

  it("swaps with the pane whose middle it is released over", () => {
    dropOn({ kind: "pane", terminalId: "term-2", side: "swap" });

    expect(gridListService.swapPanes).toHaveBeenCalledExactlyOnceWith("term-1", "term-2");
    expect(gridListService.movePane).not.toHaveBeenCalled();
  });

  it("splits the pane whose edge it is released over", () => {
    dropOn({ kind: "pane", terminalId: "term-2", side: "bottom" });

    expect(gridListService.movePane).toHaveBeenCalledExactlyOnceWith("term-1", {
      terminalId: "term-2",
      side: "bottom",
    });
  });

  it("goes into the tab, or the stack's current tab, it is released over, and shows it", () => {
    dropOn({ kind: "slot", id: "stack-1" });

    expect(gridListService.movePane).toHaveBeenCalledExactlyOnceWith("term-1", { tabId: "tab-3" });
    expect(tabListService.selectTab).toHaveBeenCalledExactlyOnceWith("tab-3");
  });

  it("becomes a new tab at the gap it is released over", () => {
    dropOn({ kind: "gap", place: { kind: "slot", id: "tab-2", side: "before" } });

    expect(gridListService.movePaneToNewTab).toHaveBeenCalledExactlyOnceWith("term-1");
    expect(tabListService.placeSlot).toHaveBeenCalledExactlyOnceWith("new-tab", "tab-2", "before");
  });

  it("becomes a member of an expanded stack at a gap between its members", () => {
    dropOn({
      kind: "gap",
      place: { kind: "segment", id: "tab-4", stackId: "stack-1", side: "after" },
    });

    expect(tabListService.placeTabInStack).toHaveBeenCalledExactlyOnceWith(
      "new-tab",
      "stack-1",
      "tab-4",
      "after",
    );
  });

  it("becomes the last tab at the gap at the end of the bar", () => {
    dropOn({ kind: "gap" });

    expect(gridListService.movePaneToNewTab).toHaveBeenCalledExactlyOnceWith("term-1");
    expect(tabListService.placeSlot).not.toHaveBeenCalled();
  });

  it("changes nothing when released over no target, or without having moved", () => {
    dropOn(undefined);
    component.startPaneDrag(mouseDown());
    windowMouse("mouseup", 100, 100);

    expect(gridListService.swapPanes).not.toHaveBeenCalled();
    expect(gridListService.movePane).not.toHaveBeenCalled();
    expect(gridListService.movePaneToNewTab).not.toHaveBeenCalled();
    expect(gridListService.focusActiveTerminal).toHaveBeenCalled();
  });

  it("ends the drag without a drop when another button is released", () => {
    component.startPaneDrag(mouseDown());
    windowMouse("mousemove", 110, 100);
    dragDrop.aim({ kind: "gap" });
    windowMouse("mouseup", 110, 100, 2);

    expect(dragDrop.dragged()).toBeUndefined();
    expect(gridListService.movePaneToNewTab).not.toHaveBeenCalled();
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
