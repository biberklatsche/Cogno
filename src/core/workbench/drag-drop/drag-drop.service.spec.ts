import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import { DragDropService } from "./drag-drop.service";
import { DragPreviewService } from "./drag-preview.service";
import type { DropTarget } from "./drop-target";

function press(): MouseEvent {
  const currentTarget = document.createElement("div");
  return { button: 0, clientX: 100, clientY: 100, currentTarget } as unknown as MouseEvent;
}

function windowMouse(type: "mousemove" | "mouseup", clientX: number, button = 0) {
  window.dispatchEvent(new MouseEvent(type, { clientX, clientY: 100, button }));
}

describe("DragDropService", () => {
  let service: DragDropService;
  let onRelease: Mock<
    (target: DropTarget | undefined, wasDragged: boolean, ...rest: unknown[]) => void
  >;

  beforeEach(() => {
    service = new DragDropService({
      startDragPreview: vi.fn(),
      updateDragPreviewPosition: vi.fn(),
      stopDragPreview: vi.fn(),
    } as unknown as DragPreviewService);
    onRelease =
      vi.fn<(target: DropTarget | undefined, wasDragged: boolean, ...rest: unknown[]) => void>();
  });

  afterEach(() => service.end());

  it("knows what is dragged once the press turned into a drag", () => {
    service.start(press(), { kind: "tab", tabId: "t1" }, onRelease);
    expect(service.dragged()).toBeUndefined();

    windowMouse("mousemove", 110);

    expect(service.dragged()).toEqual({ kind: "tab", tabId: "t1" });
  });

  it("takes a target only during a drag", () => {
    service.aim({ kind: "gap" });
    expect(service.target()).toBeUndefined();

    service.start(press(), { kind: "tab", tabId: "t1" }, onRelease);
    windowMouse("mousemove", 110);
    service.aim({ kind: "gap" });

    expect(service.target()).toEqual({ kind: "gap" });
  });

  it("hands the target to the release and forgets the drag before", () => {
    service.start(press(), { kind: "tab", tabId: "t1" }, (target, wasDragged) => {
      onRelease(target, wasDragged, service.dragged(), service.target());
    });
    windowMouse("mousemove", 110);
    service.aim({ kind: "slot", id: "t2" });

    windowMouse("mouseup", 110);

    expect(onRelease).toHaveBeenCalledExactlyOnceWith(
      { kind: "slot", id: "t2" },
      true,
      undefined,
      undefined,
    );
  });

  it("tells a click from a drop", () => {
    service.start(press(), { kind: "tab", tabId: "t1" }, onRelease);

    windowMouse("mouseup", 100);

    expect(onRelease).toHaveBeenCalledExactlyOnceWith(undefined, false);
  });

  it("drops nothing when another button is released", () => {
    service.start(press(), { kind: "tab", tabId: "t1" }, onRelease);
    windowMouse("mousemove", 110);

    windowMouse("mouseup", 110, 2);

    expect(onRelease).not.toHaveBeenCalled();
    expect(service.dragged()).toBeUndefined();
  });

  it("ends the drag before it starts the next", () => {
    service.start(press(), { kind: "tab", tabId: "t1" }, onRelease);
    windowMouse("mousemove", 110);
    service.start(press(), { kind: "pane", terminalId: "p1" }, onRelease);

    expect(service.dragged()).toBeUndefined();
    windowMouse("mouseup", 100);
    expect(onRelease).toHaveBeenCalledTimes(1);
  });
});
