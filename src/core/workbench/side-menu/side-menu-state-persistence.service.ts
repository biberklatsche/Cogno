import { DestroyRef, Injectable } from "@angular/core";
import { takeUntilDestroyed, toObservable } from "@angular/core/rxjs-interop";
import { AppBus } from "@cogno/core/workbench/bus/app-bus";
import { FeatureHost } from "@cogno/core/workbench/feature-host/feature-host";
import { SETTINGS_PANEL } from "@cogno/core/workbench/settings/settings-panel.service";
import { SideMenuService } from "@cogno/core/workbench/side-menu/+state/side-menu.service";
import { UPDATER_PANEL } from "@cogno/core/workbench/updater/updater-panel.service";
import { combineLatest, debounceTime, filter, skip } from "rxjs";
import { SideMenuPanelEntity, SideMenuStateRepository } from "./side-menu-state.repository";

@Injectable({ providedIn: "root" })
export class SideMenuStatePersistenceService {
  private dbInitialized = false;

  constructor(
    private readonly bus: AppBus,
    private readonly sideMenuService: SideMenuService,
    private readonly repository: SideMenuStateRepository,
    private readonly featureHost: FeatureHost,
    destroyRef: DestroyRef,
  ) {
    this.bus.once$("DBInitialized").subscribe(() => {
      void this.restore();
    });

    combineLatest([
      toObservable(this.sideMenuService.idsToBringBack),
      toObservable(this.sideMenuService.pinnedIds),
      toObservable(this.sideMenuService.expandingIds),
      toObservable(this.sideMenuService.panelWidths),
      toObservable(this.sideMenuService.draggedOrder),
    ])
      .pipe(
        skip(1),
        debounceTime(500),
        filter(() => this.dbInitialized),
        takeUntilDestroyed(destroyRef),
      )
      .subscribe(() => {
        void this.repository.savePanels(this.panels());
      });
  }

  private panels(): SideMenuPanelEntity[] {
    const pinned = this.sideMenuService.pinnedIds();
    const expanding = this.sideMenuService.expandingIds();
    const widths = this.sideMenuService.panelWidths();
    const open = this.sideMenuService.idsToBringBack();
    const order = this.sideMenuService.draggedOrder();
    const ids = new Set([...pinned, ...expanding, ...widths.keys(), ...order]);
    return [...ids].map((id) => ({
      panel_id: id,
      is_pinned: pinned.has(id) ? 1 : 0,
      is_expanded: expanding.has(id) ? 1 : 0,
      width_pixels: widths.get(id) ?? null,
      is_open: open.has(id) ? 1 : 0,
      position: order.includes(id) ? order.indexOf(id) : null,
    }));
  }

  private async restore(): Promise<void> {
    await this.carryOverPanelsKeptByTitle();
    const panels = await this.repository.loadPanels();
    const idsOf = (kept: (panel: SideMenuPanelEntity) => unknown) =>
      panels.filter(kept).map((panel) => panel.panel_id);
    this.sideMenuService.restorePinnedIds(idsOf((panel) => panel.is_pinned));
    this.sideMenuService.restoreExpandingIds(idsOf((panel) => panel.is_expanded));
    this.sideMenuService.setPanelWidths(
      new Map(
        panels.flatMap((panel) =>
          panel.width_pixels === null ? [] : [[panel.panel_id, panel.width_pixels]],
        ),
      ),
    );
    this.sideMenuService.restoreOrder(idsOf((panel) => panel.position !== null));
    this.dbInitialized = true;

    this.sideMenuService.reopen(idsOf((panel) => panel.is_open));
  }

  /**
   * Versions up to 0.6.0 kept a panel by its title. Once per installation, at
   * the first start after the update: each such row goes to the id of the
   * panel that has this title, and the titles are forgotten. A title no panel
   * has any more is dropped. After that this finds nothing to do.
   *
   * To remove: delete this method, `loadPanelsByTitle`, `carryOver` and
   * `knownPanels`, and drop `side_menu_panel_by_title` in a migration. Whoever
   * never started a version in between loses pin, width and place of the
   * panels, nothing else.
   */
  private async carryOverPanelsKeptByTitle(): Promise<void> {
    const keptByTitle = await this.repository.loadPanelsByTitle();
    if (keptByTitle.length === 0) return;
    const idByTitle = new Map(this.knownPanels().map((panel) => [panel.label, panel.id]));
    // Nothing is known when the features did not start: try again next time.
    if (idByTitle.size === 0) return;
    await this.repository.carryOver(
      keptByTitle.flatMap(({ label, ...state }) => {
        const id = idByTitle.get(label);
        return id ? [{ panel_id: id, ...state }] : [];
      }),
    );
  }

  /** Every panel there can be, with the title it has: the features' and the workbench's own. */
  private knownPanels(): ReadonlyArray<{ id: string; label: string }> {
    const ofFeatures = this.featureHost
      .getSideMenuFeatureDefinitions()
      .map((panel) => ({ id: panel.id, label: panel.label }));
    return ofFeatures.length === 0 ? [] : [...ofFeatures, SETTINGS_PANEL, UPDATER_PANEL];
  }
}
