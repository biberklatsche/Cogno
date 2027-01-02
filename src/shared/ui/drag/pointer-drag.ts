import { DragPreviewService } from "./drag-preview.service";

/** How far the pointer has to travel from the press before it counts as a drag. */
const DRAG_START_DISTANCE_IN_PIXELS = 4;

/**
 * A dragged item that can show itself where the pointer is, in place of the
 * preview: `follow` says on every move whether it does; `settle` puts it back.
 */
export interface DragFollower {
  follow(event: MouseEvent): boolean;
  settle(): void;
}

interface PointerDragHandlers {
  /** The pointer crossed the threshold: the press turned into a drag. */
  onDragStart?(): void;
  /** The pointer moved in a drag; true when the dragged item showed itself, so no preview is needed. */
  onMove?(event: MouseEvent): boolean;
  /** The left button was released. `dragged` tells a drop from a plain click. */
  onRelease(event: MouseEvent, dragged: boolean): void;
  /** Another button was released: the interaction is abandoned. */
  onCancel?(): void;
}

/**
 * Follows the pointer from a press (`mousedown`) until its release: past the
 * threshold it shows the drag preview of the pressed element and moves it along,
 * unless the dragged item shows itself (`onMove`).
 * The preview and the window listeners are gone after the release; the
 * returned function ends the interaction early (a component's `ngOnDestroy`).
 */
export function trackPointerDrag(
  pressEvent: MouseEvent,
  dragPreview: DragPreviewService,
  handlers: PointerDragHandlers,
): () => void {
  const pressedElement = pressEvent.currentTarget;
  const sourceRectangle =
    pressedElement instanceof HTMLElement ? pressedElement.getBoundingClientRect() : undefined;
  const pressClientX = pressEvent.clientX;
  const pressClientY = pressEvent.clientY;
  let dragged = false;
  let previewShown = false;

  /** True once the pointer travelled far enough from the press; the first time, the drag starts. */
  const isDragging = (event: MouseEvent): boolean => {
    if (dragged) return true;
    if (
      Math.abs(event.clientX - pressClientX) < DRAG_START_DISTANCE_IN_PIXELS &&
      Math.abs(event.clientY - pressClientY) < DRAG_START_DISTANCE_IN_PIXELS
    ) {
      return false;
    }
    dragged = true;
    handlers.onDragStart?.();
    return true;
  };

  /** The preview follows the pointer, unless the dragged item shows itself. */
  const showPreview = (event: MouseEvent, shown: boolean): void => {
    if (!shown) {
      if (previewShown) dragPreview.stopDragPreview();
      previewShown = false;
      return;
    }
    if (!previewShown && sourceRectangle) {
      dragPreview.startDragPreview(sourceRectangle, event.clientX, event.clientY);
      previewShown = true;
    }
    dragPreview.updateDragPreviewPosition(event.clientX, event.clientY);
  };

  const onMouseMove = (event: MouseEvent): void => {
    if (isDragging(event)) showPreview(event, !handlers.onMove?.(event));
  };

  const onMouseUp = (event: MouseEvent): void => {
    try {
      if (event.button === 0) {
        handlers.onRelease(event, dragged);
      } else {
        handlers.onCancel?.();
      }
    } finally {
      stop();
    }
  };

  const stop = (): void => {
    window.removeEventListener("mousemove", onMouseMove, true);
    window.removeEventListener("mouseup", onMouseUp, true);
    dragPreview.stopDragPreview();
  };

  window.addEventListener("mousemove", onMouseMove, true);
  window.addEventListener("mouseup", onMouseUp, true);
  return stop;
}
