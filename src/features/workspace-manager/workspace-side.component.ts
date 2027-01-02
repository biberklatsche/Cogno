import { Component, DestroyRef, ElementRef, OnDestroy, Signal, viewChildren } from "@angular/core";
import { WorkspacesPort } from "@cogno/core/api/workspaces-port";
import {
  DeleteButtonComponent,
  DragPreviewService,
  IconComponent,
  LetterBadgeComponent,
  TooltipDirective,
  trackPointerDrag,
} from "@cogno/shared/ui";
import { WorkspaceEntryViewModel, WorkspaceManagerService } from "./workspace-manager.service";

type DraggableWorkspace = Pick<WorkspaceEntryViewModel, "id" | "isFixed">;

@Component({
  selector: "app-workspace-side",
  standalone: true,
  imports: [DeleteButtonComponent, IconComponent, LetterBadgeComponent, TooltipDirective],
  template: `
    <section class="workspace-side">
      <header class="panel-header">
        <button class="button icon-button" type="button" [appTooltip]="'New workspace'" (click)="openCreateWorkspaceDialog()">
          <app-icon name="mdiPlus"></app-icon>
        </button>
      </header>
      <ul class="workspace-grid">
        @for (workspaceEntry of workspaceEntries(); track workspaceEntry.id) {
          <li
            #workspaceTileElement
            class="workspace-tile center"
            [attr.data-navigation-id]="workspaceEntry.id"
            [class.selected]="workspaceEntry.isSelected"
            [class.active]="workspaceEntry.isActive"
            [class.open]="workspaceEntry.isOpen"
            [class.is-fixed]="workspaceEntry.isFixed"
            [class.is-dragging]="isDraggingWorkspace && draggedWorkspaceIdentifier === workspaceEntry.id"
            [style.background-color]="workspaceEntry.isActive && workspaceEntry.color ? 'color-mix(in srgb, var(--color-' + workspaceEntry.color + ') var(--menu-opacity-ct2), transparent)' : undefined"
            [style.border-color]="workspaceEntry.isOpen && workspaceEntry.color ? 'var(--color-' + workspaceEntry.color + ')' : undefined"
            [appTooltip]="workspaceEntry.name"
            [appTooltipSecondary]="workspaceEntry.shortcutLabel"
            (click)="onWorkspaceClick(workspaceEntry.id, $event)"
            (mousedown)="startWorkspaceReorderInteraction($event, workspaceEntry)"
            (mouseenter)="reorderWhileDragging(workspaceEntry, $event)"
          >
            <div class="workspace-tile__content">
              <app-letter-badge
                class="workspace-badge"
                [badge]="workspaceEntry.badge"
              ></app-letter-badge>
              <div class="workspace-text">
                <div class="workspace-name">{{ workspaceEntry.name }}</div>
              </div>

              @if (!workspaceEntry.isFixed) {
                @if (workspaceEntry.isOpen) {
                  <button
                    class="button icon-button workspace-close-button"
                    [class.visible]="workspaceEntry.isOpen || workspaceEntry.isActive"
                    type="button"
                    [appTooltip]="'Close workspace'"
                    (click)="closeWorkspace(workspaceEntry.id, $event)"
                  >
                    <app-icon name="mdiClose"></app-icon>
                  </button>
                }
                <div class="space"></div>
                <div class="workspace-actions">
                  @if (workspaceEntry.canSave) {
                    <button
                      class="button icon-button workspace-save-button visible"
                      type="button"
                      [appTooltip]="'Save workspace'"
                      (click)="saveWorkspace(workspaceEntry.id, $event)"
                    >
                      <app-icon name="mdiContentSaveOutline"></app-icon>
                    </button>
                  }
                  <button
                    class="button icon-button"
                    type="button"
                    appTooltip="Edit"
                    (click)="$event.stopPropagation(); editWorkspace(workspaceEntry.id)"
                  >
                    <app-icon name="mdiSquareEditOutline"></app-icon>
                  </button>
                  <app-delete-button ask="Delete?" tooltip="Delete" [work]="deleter(workspaceEntry.id)"></app-delete-button>
                </div>
              }
            </div>
          </li>
        }
      </ul>
    </section>
  `,
  styles: [
    `
      :host,
      .workspace-side {
        display: block;
      }

      :host {

        font-size: var(--panel-font-size);
        container-type: inline-size;
      }

      .workspace-grid {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 6px;
        list-style: none;
        margin: 0;
        padding: 0;
        width: 100%;
      }

      @container (max-width: 360px) {
        .workspace-grid {
          grid-template-columns: minmax(0, 1fr);
        }
      }

      .workspace-tile {
        position: relative;
        border-radius: var(--button-border-radius);
        border: 1px solid color-mix(in srgb, color-mix(in srgb, var(--theme-lighten-color) calc(var(--background-mix-unit) * var(--mix-step-2)), var(--background-color)) var(--menu-opacity-ct), transparent);
        background-color: color-mix(in srgb, color-mix(in srgb, var(--theme-lighten-color) calc(var(--background-mix-unit) * var(--mix-step-2)), var(--background-color)) var(--menu-opacity-ct), transparent);
        opacity: 0.7;
        cursor: default;
        height: 3.5rem;
        transition:
          opacity 120ms ease-out,
          transform 120ms ease-out,
          border-color 120ms ease-out,
          background-color 120ms ease-out;
      }

      .workspace-tile:hover .workspace-actions {
        opacity: 1;
      }

      .workspace-tile:hover .workspace-close-button {
        opacity: 1;
      }

      .workspace-tile.selected {
        background: var(--selected-background);
        border: 1px solid var(--selected-border-color);
        outline: none;
        opacity: 1;
      }

      .workspace-tile.active {
        opacity: 1;
      }

      .workspace-tile.open:not(.selected) {
        opacity: 1;
      }

      .workspace-tile.is-fixed {
        cursor: default;
      }

      .workspace-tile.is-fixed:active {
        cursor: default;
      }

      .workspace-tile.is-dragging {
        border-style: dashed;
      }

      .center {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        justify-content: center;
      }

      .workspace-tile__content {
        display: flex;
        align-items: center;
        padding: 0.5rem 0.8rem;
        box-sizing: border-box;
        width: 100%;
      }

      .workspace-badge {
        margin-right: 0.5rem;
      }

      .workspace-text {
        display: flex;
        flex-direction: column;
        align-items: flex-start;
        justify-content: center;
        overflow: hidden;
        min-width: 0;
      }

      .workspace-name {
        font-size: 1rem;
        color: var(--color-text, inherit);
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
        width: 100%;
      }

      .space {
        flex: 1;
      }

      .panel-header {
        display: flex;
        align-items: center;
        justify-content: flex-end;
        padding: 0.25rem 0;
      }

      .workspace-actions {
        display: flex;
        align-items: center;
        gap: 0.2rem;
        flex: 0 0 auto;
        opacity: 0;
        transition: opacity 120ms ease-out;
        transform: translateX(-25px);
      }

      .workspace-save-button {
        opacity: 0;
        transition: opacity 120ms ease-out;
      }

      .workspace-save-button.visible {
        opacity: 1;
      }

      .workspace-close-button {
        position: absolute;
        top: 2px;
        right: 2px;
        opacity: 0;
        transition: opacity 120ms ease-out;
      }

      .workspace-close-button.visible {
        opacity: 1;
      }
    `,
  ],
})
export class WorkspaceSideComponent implements OnDestroy {
  readonly workspaceEntries: Signal<WorkspaceEntryViewModel[]>;
  isDraggingWorkspace = false;
  draggedWorkspaceIdentifier: string | undefined;

  private stopPointerDrag: (() => void) | undefined;
  private suppressNextWorkspaceClick = false;
  private suppressNextWorkspaceClickTimeoutId: number | undefined;
  private readonly workspaceTileElements =
    viewChildren<ElementRef<HTMLElement>>("workspaceTileElement");
  /** Tiles per row, read off the layout: every tile that shares the first tile's top edge. */
  private readonly columnCount = () => {
    const tiles = this.workspaceTileElements().map((tile) => tile.nativeElement);
    const firstTop = tiles[0]?.offsetTop;
    return Math.max(1, tiles.filter((tile) => tile.offsetTop === firstTop).length);
  };

  constructor(
    private readonly workspaceService: WorkspaceManagerService,
    private readonly workspaces: WorkspacesPort,
    private readonly dragPreviewService: DragPreviewService,
    destroyRef: DestroyRef,
  ) {
    this.workspaceEntries = this.workspaceService.workspaceEntries;
    this.workspaceService.registerColumnCount(this.columnCount);
    destroyRef.onDestroy(() => {
      this.workspaceService.unregisterColumnCount(this.columnCount);
    });
  }

  ngOnDestroy(): void {
    this.stopPointerDrag?.();
    this.clearSuppressedWorkspaceClick();
    this.dragPreviewService.stopDragPreview();
  }

  async restoreWorkspace(workspaceId: string): Promise<void> {
    await this.workspaces.show(workspaceId);
  }

  onWorkspaceClick(workspaceId: string, event: MouseEvent): void {
    if (this.suppressNextWorkspaceClick) {
      this.suppressNextWorkspaceClick = false;
      if (this.suppressNextWorkspaceClickTimeoutId !== undefined) {
        window.clearTimeout(this.suppressNextWorkspaceClickTimeoutId);
        this.suppressNextWorkspaceClickTimeoutId = undefined;
      }
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    void this.restoreWorkspace(workspaceId);
  }

  async closeWorkspace(workspaceId: string, event: MouseEvent): Promise<void> {
    event.stopPropagation();
    await this.workspaces.close(workspaceId);
  }

  async saveWorkspace(workspaceId: string, event: MouseEvent): Promise<void> {
    event.stopPropagation();
    await this.workspaces.save(workspaceId);
  }

  /** A fixed workspace stays where it is: it is not dragged and nothing is dropped on it. */
  startWorkspaceReorderInteraction(event: MouseEvent, workspace: DraggableWorkspace): void {
    if (event.button !== 0 || workspace.isFixed) {
      return;
    }
    if (this.isInsideNonDraggableWorkspaceControl(event.target)) {
      return;
    }

    event.preventDefault();
    this.clearSuppressedWorkspaceClick();
    this.endWorkspaceDrag();
    this.stopPointerDrag?.();
    this.stopPointerDrag = trackPointerDrag(event, this.dragPreviewService, {
      onDragStart: () => {
        this.isDraggingWorkspace = true;
        this.draggedWorkspaceIdentifier = workspace.id;
      },
      onRelease: (_event, dragged) => {
        this.endWorkspaceDrag();
        if (!dragged) return;
        // The browser still fires a click on the tile the drag ended over.
        this.suppressWorkspaceClickOnce();
        void this.workspaces.keepOrder();
      },
      onCancel: () => this.endWorkspaceDrag(),
    });
  }

  private endWorkspaceDrag(): void {
    this.isDraggingWorkspace = false;
    this.draggedWorkspaceIdentifier = undefined;
  }

  openCreateWorkspaceDialog(): void {
    this.workspaceService.openCreateWorkspaceDialog();
  }

  editWorkspace(workspaceId: string): void {
    this.workspaceService.openEditWorkspaceDialog(workspaceId);
  }

  /** What the Delete button runs once it is confirmed; false when the user keeps the workspace after all. */
  deleter(workspaceId: string): () => Promise<boolean> {
    return () => this.workspaces.delete(workspaceId);
  }

  reorderWhileDragging(target: DraggableWorkspace, event: MouseEvent): void {
    if (!this.isDraggingWorkspace || event.buttons === 0 || !this.draggedWorkspaceIdentifier) {
      return;
    }
    if (this.draggedWorkspaceIdentifier === target.id || target.isFixed) {
      return;
    }

    void this.workspaces.reorder(this.draggedWorkspaceIdentifier, target.id);
  }

  private suppressWorkspaceClickOnce(): void {
    this.suppressNextWorkspaceClick = true;
    if (this.suppressNextWorkspaceClickTimeoutId !== undefined) {
      window.clearTimeout(this.suppressNextWorkspaceClickTimeoutId);
    }
    this.suppressNextWorkspaceClickTimeoutId = window.setTimeout(() => {
      this.clearSuppressedWorkspaceClick();
    }, 0);
  }

  private clearSuppressedWorkspaceClick(): void {
    this.suppressNextWorkspaceClick = false;
    if (this.suppressNextWorkspaceClickTimeoutId !== undefined) {
      window.clearTimeout(this.suppressNextWorkspaceClickTimeoutId);
      this.suppressNextWorkspaceClickTimeoutId = undefined;
    }
  }

  private isInsideNonDraggableWorkspaceControl(eventTarget: EventTarget | null): boolean {
    if (!(eventTarget instanceof HTMLElement)) {
      return false;
    }
    return !!eventTarget.closest(".workspace-close-button, .workspace-actions, button");
  }
}
