import { Injectable } from "@angular/core";
import { DatabaseAccess } from "@cogno/platform";

/** What is kept about a panel that differs from the default: floating, default width, not expanding. */
interface SideMenuPanelState {
  is_pinned: number;
  /** Set to expand; it is expanded only while it has the keyboard. */
  is_expanded: number;
  width_pixels: number | null;
  /** A pinned panel that was open and comes back after a restart. */
  is_open: number;
  /** Its place among the panels; null until the user dragged one. */
  position: number | null;
}

export interface SideMenuPanelEntity extends SideMenuPanelState {
  panel_id: string;
}

/** A panel as versions up to 0.6.0 kept it: by the title it had then. */
export interface SideMenuPanelByTitleEntity extends SideMenuPanelState {
  label: string;
}

const STATE_COLUMNS = "is_pinned, is_expanded, width_pixels, is_open, position";

@Injectable({ providedIn: "root" })
export class SideMenuStateRepository {
  constructor(private readonly databaseAccess: DatabaseAccess) {}

  /** The panels, those with a place among the others in that order. */
  async loadPanels(): Promise<SideMenuPanelEntity[]> {
    return this.databaseAccess.select<SideMenuPanelEntity[]>(
      `SELECT panel_id, ${STATE_COLUMNS} FROM side_menu_panel ORDER BY position`,
    );
  }

  async savePanels(panels: ReadonlyArray<SideMenuPanelEntity>): Promise<void> {
    await this.databaseAccess.batch([{ sql: "DELETE FROM side_menu_panel" }, ...inserts(panels)]);
  }

  /** What an older version kept by title and nobody carried over yet. */
  async loadPanelsByTitle(): Promise<SideMenuPanelByTitleEntity[]> {
    return this.databaseAccess.select<SideMenuPanelByTitleEntity[]>(
      `SELECT label, ${STATE_COLUMNS} FROM side_menu_panel_by_title ORDER BY position`,
    );
  }

  /** Keeps the carried-over panels by id and forgets the titles, in one step. */
  async carryOver(panels: ReadonlyArray<SideMenuPanelEntity>): Promise<void> {
    await this.databaseAccess.batch([
      ...inserts(panels),
      { sql: "DELETE FROM side_menu_panel_by_title" },
    ]);
  }
}

function inserts(panels: ReadonlyArray<SideMenuPanelEntity>) {
  return panels.map((panel) => ({
    sql: `INSERT OR REPLACE INTO side_menu_panel (panel_id, ${STATE_COLUMNS})
          VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
    params: [
      panel.panel_id,
      panel.is_pinned,
      panel.is_expanded,
      panel.width_pixels,
      panel.is_open,
      panel.position,
    ],
  }));
}
