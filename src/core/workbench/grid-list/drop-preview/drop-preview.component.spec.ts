import { ElementRef, provideZonelessChangeDetection } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { BrowserTestingModule, platformBrowserTesting } from "@angular/platform-browser/testing";
import { DragDropService } from "@cogno/core/workbench/drag-drop/drag-drop.service";
import { DragPreviewService } from "@cogno/core/workbench/drag-drop/drag-preview.service";
import type { Dragged } from "@cogno/core/workbench/drag-drop/drop-target";
import type { GridConfig } from "@cogno/core/workbench/grid-layout";
import { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import { BehaviorSubject, of } from "rxjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DropPreviewComponent } from "./drop-preview.component";

TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());

/** `A` (shown): t1 | t2, 206 x 100 with a 6px gap. `B`: t3. */
const grids: GridConfig[] = [
  {
    tabId: "A",
    pane: {
      splitDirection: "vertical",
      ratio: 0.5,
      leftChild: { terminalId: "t1" },
      rightChild: { terminalId: "t2" },
    },
  },
  { tabId: "B", pane: { terminalId: "t3" } },
];

/** Pins what the preview over the grid shows while a pane or a tab is dragged over it. */
describe("DropPreviewComponent", () => {
  let component: DropPreviewComponent;
  let dragDrop: DragDropService;
  let maximizedTerminalId: BehaviorSubject<string | undefined>;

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
    TestBed.tick();
  }

  const boxes = () =>
    Object.fromEntries(
      component
        .items()
        .map((item) => [item.key, { ...item.box, land: item.land, gone: item.gone }]),
    );

  const boxOf = (key: string) => boxes()[key];

  beforeEach(() => {
    vi.useFakeTimers();
    maximizedTerminalId = new BehaviorSubject<string | undefined>(undefined);
    dragDrop = new DragDropService(
      {
        startDragPreview: vi.fn(),
        updateDragPreviewPosition: vi.fn(),
        stopDragPreview: vi.fn(),
      } as unknown as DragPreviewService,
      {} as never,
    );
    const host = document.createElement("app-drop-preview");
    host.style.setProperty("--pane-gap", "6px");
    document.body.replaceChildren(host);
    Object.defineProperty(host, "clientWidth", { value: 206 });
    Object.defineProperty(host, "clientHeight", { value: 100 });
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    component = TestBed.runInInjectionContext(
      () =>
        new DropPreviewComponent(
          {
            activeTabId$: of("A"),
            maximizedTerminalId$: maximizedTerminalId,
            getGridConfigs: () => grids,
            findTitleByTerminalId: (id: string) => `title ${id}`,
          } as unknown as GridListService,
          dragDrop,
          new ElementRef(host),
        ),
    );
  });

  afterEach(() => {
    dragDrop.end();
    vi.useRealTimers();
  });

  it("shows nothing while nothing is dragged over a pane", () => {
    startDrag({ kind: "pane", terminalId: "t1", title: "" });

    expect(component.on()).toBe(false);
    expect(component.items()).toEqual([]);
  });

  it("starts every box where its pane stands and moves it to its place after the drop", () => {
    startDrag({ kind: "pane", terminalId: "t1", title: "" });
    dragDrop.aim({ kind: "pane", terminalId: "t2", side: "bottom" });
    TestBed.tick();

    expect(component.on()).toBe(true);
    expect(boxes()).toEqual({
      t2: { x: 106, y: 0, w: 100, h: 100, land: false, gone: false },
      t1: { x: 0, y: 0, w: 100, h: 100, land: true, gone: false },
    });
    expect(component.items().map((item) => item.label)).toEqual(["title t2", "title t1"]);

    vi.advanceTimersToNextFrame();
    vi.advanceTimersToNextFrame();

    expect(boxes()).toEqual({
      t2: { x: 0, y: 0, w: 206, h: 47, land: false, gone: false },
      t1: { x: 0, y: 53, w: 206, h: 47, land: true, gone: false },
    });
  });

  it("grows what comes from another tab out of the edge it lands on", () => {
    startDrag({ kind: "tab", tabId: "B" });
    dragDrop.aim({ kind: "pane", terminalId: "t1", side: "left" });
    TestBed.tick();

    expect(boxOf("t3")).toEqual({ x: 0, y: 0, w: 0, h: 100, land: true, gone: false });
  });

  it("starts from a maximized pane filling the grid, and lets the panes it hid grow back", () => {
    maximizedTerminalId.next("t1");
    TestBed.tick();
    startDrag({ kind: "tab", tabId: "B" });
    dragDrop.aim({ kind: "pane", terminalId: "t1", side: "right" });
    TestBed.tick();

    expect(boxOf("t1")).toMatchObject({ x: 0, y: 0, w: 206, h: 100 });
    expect(boxOf("t2")).toMatchObject({ x: 106, w: 0 });
    expect(boxOf("t3")).toMatchObject({ x: 206, w: 0, land: true });

    vi.advanceTimersToNextFrame();
    vi.advanceTimersToNextFrame();

    expect(boxOf("t1")).toMatchObject({ x: 0, w: 47 });
    expect(boxOf("t3")).toMatchObject({ x: 53, w: 47 });
    expect(boxOf("t2")).toMatchObject({ x: 106, w: 100 });
  });

  it("sends the boxes back and fades when the pointer leaves the panes", () => {
    startDrag({ kind: "tab", tabId: "B" });
    dragDrop.aim({ kind: "pane", terminalId: "t1", side: "left" });
    TestBed.tick();
    vi.advanceTimersToNextFrame();
    vi.advanceTimersToNextFrame();

    dragDrop.aim(undefined);
    TestBed.tick();

    expect(boxOf("t3")).toMatchObject({ w: 0, gone: true });
    expect(boxOf("t1")).toMatchObject({ x: 0, w: 100 });
    vi.advanceTimersByTime(500);
    expect(component.on()).toBe(false);
    expect(component.items()).toEqual([]);
  });

  it("is gone at once when the drag ends: the grid shows the drop itself", () => {
    startDrag({ kind: "pane", terminalId: "t1", title: "" });
    dragDrop.aim({ kind: "pane", terminalId: "t2", side: "swap" });
    TestBed.tick();

    dragDrop.end();
    TestBed.tick();

    expect(component.on()).toBe(false);
    expect(component.items()).toEqual([]);
  });
});
