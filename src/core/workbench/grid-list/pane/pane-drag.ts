import { DragDropService } from "@cogno/core/workbench/drag-drop/drag-drop.service";
import { TerminalId } from "@cogno/shared/domain";
import { GridListService } from "../+state/grid-list.service";

/**
 * A press drags the pane. The drag belongs to the window, not to what was
 * pressed: it goes on when the pane leaves the screen on the way, as when the
 * pointer rests on another tab and that tab is shown.
 */
export function startPaneDrag(
  event: MouseEvent,
  pane: { readonly terminalId: TerminalId; readonly title: string },
  dragDrop: DragDropService,
  grids: GridListService,
): void {
  if (event.button !== 0) return;
  event.preventDefault();
  event.stopPropagation();
  grids.focusActiveTerminal();
  // The service, not what was pressed: by the release it may be gone.
  dragDrop.start(event, { kind: "pane", ...pane }, () => grids.focusActiveTerminal());
}
