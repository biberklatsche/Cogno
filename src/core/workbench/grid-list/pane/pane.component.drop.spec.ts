import { ElementRef, InputSignal, provideZonelessChangeDetection } from "@angular/core";
import { SIGNAL } from "@angular/core/primitives/signals";
import { TestBed } from "@angular/core/testing";
import { BrowserTestingModule, platformBrowserTesting } from "@angular/platform-browser/testing";
import { DragDropService } from "@cogno/core/workbench/drag-drop/drag-drop.service";
import { DragPreviewService } from "@cogno/core/workbench/drag-drop/drag-preview.service";
import type { Dragged } from "@cogno/core/workbench/drag-drop/drop-target";
import { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import { PaneSessionManager } from "@cogno/core/workbench/grid-list/+state/pane-session-manager";
import { of } from "rxjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Pane } from "../+model/model";
import { PaneComponent } from "./pane.component";

TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());

/** The specs run JIT without the compiler, so a signal input is fed through its node. */
function setInput<T>(input: InputSignal<T>, value: T): void {
  const node = input[SIGNAL];
  node.applyValueToInputSignal(node, value);
}

/** A 200 x 100 pane at (0, 0). */
function moveTo(x: number, y: number): MouseEvent {
  const currentTarget = document.createElement("app-pane");
  vi.spyOn(currentTarget, "getBoundingClientRect").mockReturnValue({
    left: 0,
    top: 0,
    width: 200,
    height: 100,
  } as DOMRect);
  return { clientX: x, clientY: y, currentTarget } as unknown as MouseEvent;
}

/** Pins where a drag lands on a pane: what may land there and on which zone. */
describe("PaneComponent as a drop target", () => {
  let component: PaneComponent;
  let dragDrop: DragDropService;
  /** p1 and p2 are in tab A, p3 in tab B. */
  const tabOf: Record<string, string> = { p1: "A", p2: "A", p3: "B" };

  function startDrag(dragged: Dragged): void {
    dragDrop.start(
      {
        button: 0,
        clientX: 0,
        clientY: 0,
        currentTarget: document.createElement("div"),
      } as unknown as MouseEvent,
      dragged,
      () => {},
    );
    window.dispatchEvent(new MouseEvent("mousemove", { clientX: 50, clientY: 50 }));
  }

  beforeEach(() => {
    dragDrop = new DragDropService(
      {
        startDragPreview: vi.fn(),
        updateDragPreviewPosition: vi.fn(),
        stopDragPreview: vi.fn(),
      } as unknown as DragPreviewService,
      {} as never,
    );
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    component = TestBed.runInInjectionContext(() => {
      const created = new PaneComponent(
        { mount: vi.fn() } as unknown as PaneSessionManager,
        {
          maximizedTerminalId$: of(undefined),
          findTabIdByTerminalId: (id: string) => tabOf[id],
        } as unknown as GridListService,
        dragDrop,
        new ElementRef(document.createElement("app-pane")),
      );
      setInput(created.pane, { terminalId: "p2" } as Pane);
      return created;
    });
  });

  afterEach(() => dragDrop.end());

  it("splits on the edge of a pane of its own grid and swaps over the middle", () => {
    startDrag({ kind: "pane", terminalId: "p1", title: "" });

    component.aimAt(moveTo(10, 50));
    expect(dragDrop.target()).toEqual({ kind: "pane", terminalId: "p2", side: "left" });

    component.aimAt(moveTo(100, 50));
    expect(dragDrop.target()).toEqual({ kind: "pane", terminalId: "p2", side: "swap" });
  });

  it("only splits for a pane from another grid and for a tab", () => {
    startDrag({ kind: "pane", terminalId: "p3", title: "" });
    component.aimAt(moveTo(100, 40));
    expect(dragDrop.target()).toEqual({ kind: "pane", terminalId: "p2", side: "top" });

    startDrag({ kind: "tab", tabId: "B" });
    component.aimAt(moveTo(100, 60));
    expect(dragDrop.target()).toEqual({ kind: "pane", terminalId: "p2", side: "bottom" });
  });

  it("takes nothing of itself or of its own tab", () => {
    startDrag({ kind: "pane", terminalId: "p2", title: "" });
    component.aimAt(moveTo(10, 50));
    expect(dragDrop.target()).toBeUndefined();

    startDrag({ kind: "tab", tabId: "A" });
    component.aimAt(moveTo(10, 50));
    expect(dragDrop.target()).toBeUndefined();
  });

  it("aims at nothing without a drag", () => {
    component.aimAt(moveTo(10, 50));

    expect(dragDrop.target()).toBeUndefined();
  });

  it("gives up its target when the pointer leaves", () => {
    startDrag({ kind: "pane", terminalId: "p1", title: "" });
    component.aimAt(moveTo(10, 50));

    component.leave();

    expect(dragDrop.target()).toBeUndefined();
  });
});
