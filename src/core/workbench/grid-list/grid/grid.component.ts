import { NgStyle } from "@angular/common";
import { Component, Input } from "@angular/core";
import { clampSplitRatio } from "@cogno/core/workbench/grid-layout";
import { BinaryNode } from "@cogno/core/workbench/grid-list/binary-tree";
import { SideMenuService } from "@cogno/core/workbench/side-menu/+state/side-menu.service";
import { Pane, SplitDirection } from "../+model/model";
import { PaneComponent } from "../pane/pane.component";

@Component({
  selector: "app-grid",
  imports: [NgStyle, PaneComponent],
  templateUrl: "./grid.component.html",
  styleUrl: "./grid.component.scss",
})
export class GridComponent {
  @Input({ required: true }) node!: BinaryNode<Pane>;

  /** A pinned side panel is one of the panes: while it has the keyboard, no terminal does. */
  protected readonly keyboardInPinnedPanel = this.sideMenuService.keyboardInPinnedPanel;

  constructor(private readonly sideMenuService: SideMenuService) {}

  styleForSplit(direction: SplitDirection, ratio: number = 0.5) {
    ratio = clampSplitRatio(ratio);
    if (direction === "vertical") {
      // links | divider | rechts
      return {
        gridTemplateColumns: `${ratio}fr var(--pane-gap) ${1 - ratio}fr`,
        gridTemplateRows: "1fr",
      };
    } else {
      // oben / divider / unten
      return {
        gridTemplateRows: `${ratio}fr var(--pane-gap) ${1 - ratio}fr`,
        gridTemplateColumns: "1fr",
      };
    }
  }

  private drag?: {
    node: BinaryNode<Pane>;
    startX: number;
    startY: number;
    startRatio: number;
    rect: DOMRect;
  };

  startDragDivider(node: BinaryNode<Pane>, ev: MouseEvent) {
    const rect = (ev.currentTarget as HTMLElement).parentElement?.getBoundingClientRect();
    if (!rect) return;
    this.drag = {
      node,
      startX: ev.clientX,
      startY: ev.clientY,
      startRatio: node.data?.ratio ?? 0.5,
      rect,
    };
    ev.preventDefault();
  }

  onDragDivider(ev: Event) {
    if (!this.drag) return;
    const mouseEvent = ev as MouseEvent;
    const { node, startX, startY, startRatio, rect } = this.drag;
    let r = startRatio;
    if (node.data?.splitDirection === "vertical")
      r = startRatio + (mouseEvent.clientX - startX) / rect.width;
    else r = startRatio + (mouseEvent.clientY - startY) / rect.height;
    if (!node.data) {
      throw new Error("Split pane node does not contain pane data.");
    }
    node.data.ratio = clampSplitRatio(r); // Mutate in place to preserve the existing tree structure.
  }

  stopDragDivider() {
    this.drag = undefined;
  }
}
