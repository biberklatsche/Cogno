import { Injectable, signal } from "@angular/core";
import { DragPreviewService } from "./drag-preview.service";
import { DropService } from "./drop.service";
import { Dragged, DropTarget, sameDropTarget } from "./drop-target";
import { DragFollower, trackPointerDrag } from "./pointer-drag";

/**
 * The one drag of the window, from the press until the release: what is
 * dragged and where it would land. The tab bar and the panes read both to show
 * what a drop will do and set the target as the pointer moves over them. The
 * drag outlives the element it started on - a pane dragged onto another tab
 * leaves the screen while the pointer is still down.
 */
@Injectable({ providedIn: "root" })
export class DragDropService {
  private readonly draggedSignal = signal<Dragged | undefined>(undefined);
  private readonly targetSignal = signal<DropTarget | undefined>(undefined);
  private stopTracking: (() => void) | undefined;
  private follower: DragFollower | undefined;

  /** Set once the press turned into a drag, until the release. */
  readonly dragged = this.draggedSignal.asReadonly();
  readonly target = this.targetSignal.asReadonly();

  constructor(
    private readonly dragPreview: DragPreviewService,
    private readonly drops: DropService,
  ) {}

  /**
   * Follows a press on `dragged`. Released over a target, the drop is done
   * (`DropService`); then `onRelease` hears whether the press became a drag or
   * stayed a click. Another button released abandons the drag. A `follower`
   * shows the dragged item itself where it can, and is settled when it ends.
   */
  start(
    pressEvent: MouseEvent,
    dragged: Dragged,
    onRelease: (wasDragged: boolean) => void,
    follower?: DragFollower,
  ): void {
    this.end();
    this.follower = follower;
    this.stopTracking = trackPointerDrag(pressEvent, this.dragPreview, {
      onDragStart: () => this.draggedSignal.set(dragged),
      onMove: (event) => follower?.follow(event) ?? false,
      onRelease: (_event, wasDragged) => {
        const target = this.targetSignal();
        this.end();
        if (wasDragged && target) this.drops.drop(dragged, target);
        onRelease(wasDragged);
      },
      onCancel: () => this.end(),
    });
  }

  /** The pointer is over `target`, or over none; ignored while nothing is dragged. */
  aim(target: DropTarget | undefined): boolean {
    if (!this.draggedSignal() || sameDropTarget(this.targetSignal(), target)) return false;
    this.targetSignal.set(target);
    return true;
  }

  /** Ends the drag without a drop. */
  end(): void {
    this.stopTracking?.();
    this.stopTracking = undefined;
    this.follower?.settle();
    this.follower = undefined;
    this.draggedSignal.set(undefined);
    this.targetSignal.set(undefined);
  }
}
