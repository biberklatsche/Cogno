import { Injectable } from "@angular/core";
import { DatabaseAccess } from "@cogno/platform";

/** One panel that differs from the default: floating, default width, not expanding. */
export interface SideMenuPanelEntity {
  label: string;
  is_pinned: number;
  /** Set to expand; it is expanded only while it has the keyboard. */
  is_expanded: number;
  width_pixels: number | null;
  /** A pinned panel that was open and comes back after a restart. */
  is_open: number;
  /** Its place among the panels; null until the user dragged one. */
  position: number | null;
}

@Injectable({ providedIn: "root" })
export class SideMenuStateRepository {
  constructor(private readonly databaseAccess: DatabaseAccess) {}

  /** The panels, those with a place among the others in that order. */
  async loadPanels(): Promise<SideMenuPanelEntity[]> {
    return this.databaseAccess.select<SideMenuPanelEntity[]>(
      "SELECT label, is_pinned, is_expanded, width_pixels, is_open, position FROM side_menu_panel ORDER BY position",
    );
  }

  async savePanels(panels: ReadonlyArray<SideMenuPanelEntity>): Promise<void> {
    await this.databaseAccess.batch([
      { sql: "DELETE FROM side_menu_panel" },
      ...panels.map((panel) => ({
        sql: `INSERT INTO side_menu_panel (label, is_pinned, is_expanded, width_pixels, is_open, position)
              VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
        params: [
          panel.label,
          panel.is_pinned,
          panel.is_expanded,
          panel.width_pixels,
          panel.is_open,
          panel.position,
        ],
      })),
    ]);
  }
}
