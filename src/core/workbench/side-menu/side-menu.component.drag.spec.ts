import { ElementRef, provideZonelessChangeDetection } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { BrowserTestingModule, platformBrowserTesting } from "@angular/platform-browser/testing";
import { AppBus } from "@cogno/core/workbench/bus/app-bus";
import { DragDropService } from "@cogno/core/workbench/drag-drop/drag-drop.service";
import type { DragPreviewService } from "@cogno/core/workbench/drag-drop/drag-preview.service";
import type { DropService } from "@cogno/core/workbench/drag-drop/drop.service";
import type { KeybindService } from "@cogno/core/workbench/keybindings/keybind.service";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SideMenuService } from "./+state/side-menu.service";
import { SideMenuComponent } from "./side-menu.component";

TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());

/** Pins what a press on a pinned panel's header does, through the real pointer and mouse events. */
describe("SideMenuComponent: a press on a pinned panel's header", () => {
  let service: SideMenuService;
  let dragDrop: DragDropService;
  let component: SideMenuComponent;
  let panel: HTMLElement;
  let header: HTMLElement;

  beforeEach(() => {
    service = new SideMenuService(new AppBus(), {
      registerListener: vi.fn(),
      unregisterListener: vi.fn(),
    } as unknown as KeybindService);
    service.addMenuItem({
      label: "Git",
      icon: "mdiViewDashboard",
      actionName: "open_workspace",
      component: null,
    });
    service.togglePin("Git");
    service.open("Git", false);
    dragDrop = new DragDropService(
      {
        startDragPreview: vi.fn(),
        updateDragPreviewPosition: vi.fn(),
        stopDragPreview: vi.fn(),
      } as unknown as DragPreviewService,
      { drop: vi.fn() } as unknown as DropService,
    );

    // The specs run without the compiler: the template's part that matters, by hand.
    const host = document.createElement("app-side-menu");
    host.innerHTML = `<aside data-label="Git" class="in-row" tabindex="-1"><header></header></aside>`;
    document.body.append(host);
    panel = host.querySelector("aside") as HTMLElement;
    header = host.querySelector("header") as HTMLElement;

    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    component = TestBed.runInInjectionContext(
      () => new SideMenuComponent(service, new ElementRef(host), dragDrop),
    );
    header.addEventListener("mousedown", (event) => component.startDrag(event, "Git"));
    TestBed.tick();
  });

  afterEach(() => {
    dragDrop.end();
    component.ngOnDestroy();
    document.body.innerHTML = "";
  });

  function press(): void {
    const at = { bubbles: true, cancelable: true, button: 0, clientX: 100, clientY: 10 };
    const pointerDown = new MouseEvent("pointerdown", at);
    // A press within 10 ms of the opening is taken for the one that opened the panel.
    Object.defineProperty(pointerDown, "timeStamp", { value: Number.MAX_SAFE_INTEGER });
    header.dispatchEvent(pointerDown);
    header.dispatchEvent(new MouseEvent("mousedown", at));
  }

  function move(clientX: number): void {
    window.dispatchEvent(new MouseEvent("mousemove", { clientX, clientY: 10 }));
  }

  it("gives the panel the keyboard and drags it", () => {
    press();
    move(50);

    expect(service.focusedLabel()).toBe("Git");
    expect(dragDrop.dragged()).toEqual({ kind: "panel", label: "Git" });
  });

  it("drags it at its size after it was expanded and lost the keyboard", () => {
    service.open("Git");
    service.toggleExpanding("Git");
    service.keyboardMovedTo(undefined);

    press();
    move(50);

    expect(service.isExpanded("Git")).toBe(false);
    expect(dragDrop.dragged()).toEqual({ kind: "panel", label: "Git" });
  });

  it("takes the focus back to the panel that lost it to the page", () => {
    service.open("Git");
    (document.activeElement as HTMLElement | null)?.blur();

    press();

    expect(document.activeElement).toBe(panel);
  });
});
