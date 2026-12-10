import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import { DragDropService } from "./drag-drop.service";
import { DragPreviewService } from "./drag-preview.service";
import type { DropService } from "./drop.service";

function press(): MouseEvent {
  const currentTarget = document.createElement("div");
  return { button: 0, clientX: 100, clientY: 100, currentTarget } as unknown as MouseEvent;
}

function windowMouse(type: "mousemove" | "mouseup", clientX: number, button = 0) {
  window.dispatchEvent(new MouseEvent(type, { clientX, clientY: 100, button }));
}

describe("DragDropService", () => {
  let service: DragDropService;
  let onRelease: Mock<(wasDragged: boolean) => void>;
  let drops: { drop: Mock<DropService["drop"]> };
  let preview: Record<"startDragPreview" | "updateDragPreviewPosition" | "stopDragPreview", Mock>;

  beforeEach(() => {
    drops = { drop: vi.fn<DropService["drop"]>() };
    preview = {
      startDragPreview: vi.fn(),
      updateDragPreviewPosition: vi.fn(),
      stopDragPreview: vi.fn(),
    };
    service = new DragDropService(
      preview as unknown as DragPreviewService,
      drops as unknown as DropService,
    );
    onRelease = vi.fn<(wasDragged: boolean) => void>();
  });

  afterEach(() => service.end());

  it("knows what is dragged once the press turned into a drag", () => {
    service.start(press(), { kind: "tab", tabId: "t1" }, onRelease);
    expect(service.dragged()).toBeUndefined();

    windowMouse("mousemove", 110);

    expect(service.dragged()).toEqual({ kind: "tab", tabId: "t1" });
  });

  it("shows no preview while the dragged item shows itself, and the preview when it does not", () => {
    const follower = { follow: vi.fn(() => true), settle: vi.fn() };
    service.start(press(), { kind: "tab", tabId: "t1" }, onRelease, follower);

    windowMouse("mousemove", 110);
    expect(follower.follow).toHaveBeenCalledTimes(1);
    expect(preview.startDragPreview).not.toHaveBeenCalled();

    follower.follow.mockReturnValue(false);
    windowMouse("mousemove", 120);
    expect(preview.startDragPreview).toHaveBeenCalledTimes(1);

    follower.follow.mockReturnValue(true);
    windowMouse("mousemove", 130);
    expect(preview.stopDragPreview).toHaveBeenCalled();
  });

  it("settles the item that showed itself when the drag ends, released or not", () => {
    const follower = { follow: vi.fn(() => true), settle: vi.fn() };
    service.start(press(), { kind: "tab", tabId: "t1" }, onRelease, follower);
    windowMouse("mousemove", 110);

    windowMouse("mouseup", 110);

    expect(follower.settle).toHaveBeenCalledTimes(1);
    service.end();
    expect(follower.settle).toHaveBeenCalledTimes(1);
  });

  it("takes a target only during a drag", () => {
    service.aim({ kind: "gap" });
    expect(service.target()).toBeUndefined();

    service.start(press(), { kind: "tab", tabId: "t1" }, onRelease);
    windowMouse("mousemove", 110);
    service.aim({ kind: "gap" });

    expect(service.target()).toEqual({ kind: "gap" });
  });

  it("drops what was dragged on the target, the drag forgotten before, then tells the release", () => {
    drops.drop.mockImplementation(() => {
      expect(service.dragged()).toBeUndefined();
      expect(onRelease).not.toHaveBeenCalled();
    });
    service.start(press(), { kind: "tab", tabId: "t1" }, onRelease);
    windowMouse("mousemove", 110);
    service.aim({ kind: "slot", id: "t2" });

    windowMouse("mouseup", 110);

    expect(drops.drop).toHaveBeenCalledExactlyOnceWith(
      { kind: "tab", tabId: "t1" },
      { kind: "slot", id: "t2" },
    );
    expect(onRelease).toHaveBeenCalledExactlyOnceWith(true);
  });

  it("drops nothing released over no target, and tells a click from a drag", () => {
    service.start(press(), { kind: "tab", tabId: "t1" }, onRelease);
    windowMouse("mousemove", 110);
    windowMouse("mouseup", 110);
    service.start(press(), { kind: "tab", tabId: "t1" }, onRelease);
    windowMouse("mouseup", 100);

    expect(drops.drop).not.toHaveBeenCalled();
    expect(onRelease.mock.calls).toEqual([[true], [false]]);
  });

  it("drops nothing when another button is released", () => {
    service.start(press(), { kind: "tab", tabId: "t1" }, onRelease);
    windowMouse("mousemove", 110);

    windowMouse("mouseup", 110, 2);

    expect(onRelease).not.toHaveBeenCalled();
    expect(drops.drop).not.toHaveBeenCalled();
    expect(service.dragged()).toBeUndefined();
  });

  it("ends the drag before it starts the next", () => {
    service.start(press(), { kind: "tab", tabId: "t1" }, onRelease);
    windowMouse("mousemove", 110);
    service.start(press(), { kind: "pane", terminalId: "p1", title: "" }, onRelease);

    expect(service.dragged()).toBeUndefined();
    windowMouse("mouseup", 100);
    expect(onRelease).toHaveBeenCalledTimes(1);
  });
});
