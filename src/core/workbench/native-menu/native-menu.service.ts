import { DestroyRef, Injectable } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ConfigService } from "@cogno/core/infrastructure/config/config.service";
import { ActionHandlers } from "@cogno/core/workbench/actions/action-handlers";
import { actionLabel } from "@cogno/core/workbench/actions/catalog";
import { ActionFired, ActionName } from "@cogno/core/workbench/bus/action.models";
import { AppBus } from "@cogno/core/workbench/bus/app-bus";
import { FeatureHost } from "@cogno/core/workbench/feature-host/feature-host";
import { KeybindService } from "@cogno/core/workbench/keybindings/keybind.service";
import { Logger } from "@cogno/platform/logger";
import { TauriMenu, TauriMenuItemHandle } from "@cogno/platform/native-menu";
import { OsPlatform } from "@cogno/platform/os";
import { AppWindow } from "@cogno/platform/window";
import { fromEvent, merge } from "rxjs";

@Injectable({
  providedIn: "root",
})
export class NativeMenuService {
  private menuBuilds: Promise<void> = Promise.resolve();

  constructor(
    private readonly tauriMenu: TauriMenu,
    private readonly appWindow: AppWindow,
    private readonly os: OsPlatform,
    private bus: AppBus,
    private keybindService: KeybindService,
    private readonly featureHost: FeatureHost,
    private readonly actions: ActionHandlers,
    configService: ConfigService,
    ref: DestroyRef,
  ) {
    if (this.os.platform() === "macos") {
      // The config names the keys, the feature-host says which panels are there now.
      merge(configService.config$, this.featureHost.reconciled$)
        .pipe(takeUntilDestroyed(ref))
        .subscribe(() => this.rebuildMenu());
      this.appWindow.onFocusChanged$.pipe(takeUntilDestroyed(ref)).subscribe((focus) => {
        if (focus) this.rebuildMenu();
      });
      // Edit > Paste clicked while a terminal has the keyboard would paste
      // natively, past the session: it becomes Cogno's paste instead.
      fromEvent(document, "paste", { capture: true })
        .pipe(takeUntilDestroyed(ref))
        .subscribe((event) => {
          if (!(event.target instanceof Element && event.target.closest(".terminal.xterm"))) return;
          event.preventDefault();
          event.stopPropagation();
          this.fire("paste");
        });
    }
  }

  /** One build after another: a build releases what the one before it made. */
  private rebuildMenu(): void {
    this.menuBuilds = this.menuBuilds
      .then(() => this.buildMenu())
      .catch((error) => Logger.warn(`Could not build the app menu: ${error}`));
  }

  private async buildMenu() {
    // Each build makes a whole menu of native objects; the last one's go first.
    await this.tauriMenu.releaseAll();

    const appSubmenu = await this.tauriMenu.newSubmenu({
      id: "cogno",
      text: "Cogno",
      items: [
        await this.buildMenuItem("open_about"),
        await this.tauriMenu.newPredefinedItem({ item: "Separator" }),
        await this.buildMenuItem("open_settings"),
        await this.buildMenuItem("open_config"),
        await this.buildMenuItem("load_config"),
        await this.tauriMenu.newPredefinedItem({ item: "Separator" }),
        await this.buildMenuItem("quit"),
      ],
    });

    const fileSubmenu = await this.tauriMenu.newSubmenu({
      text: "File",
      items: [
        await this.buildMenuItem("new_window"),
        await this.buildMenuItem("new_tab"),
        await this.tauriMenu.newPredefinedItem({ item: "Separator" }),
        await this.buildMenuItem("split_right"),
        await this.buildMenuItem("split_left"),
        await this.buildMenuItem("split_down"),
        await this.buildMenuItem("split_up"),
        await this.tauriMenu.newPredefinedItem({ item: "Separator" }),
        await this.buildMenuItem("close_tab"),
        await this.buildMenuItem("close_other_tabs"),
        await this.buildMenuItem("close_all_tabs"),
      ],
    });

    // The system's own entries: without them macOS routes no Cmd+V, Cmd+C, Cmd+X,
    // Cmd+A or Cmd+Z to a text field, so nothing could be pasted into a dialog.
    // In the terminal these keys never get here: KeybindService keeps them.
    const editSubmenu = await this.tauriMenu.newSubmenu({
      text: "Edit",
      items: await Promise.all(
        (["Undo", "Redo", "Separator", "Cut", "Copy", "Paste", "SelectAll"] as const).map((item) =>
          this.tauriMenu.newPredefinedItem({ item }),
        ),
      ),
    });

    // A panel that is not there - switched off, or it did not come up - is greyed out.
    const viewMenuItems = await Promise.all(
      this.featureHost
        .getSideMenuFeatureDefinitions()
        .map((panel) =>
          this.buildMenuItem(panel.actionName, panel.title, this.actions.handles(panel.actionName)),
        ),
    );

    const viewSubmenu = await this.tauriMenu.newSubmenu({
      text: "View",
      items: viewMenuItems,
    });

    const helpSubmenu = await this.tauriMenu.newSubmenu({
      text: "Help",
      items: [await this.buildMenuItem("open_documentation")],
    });

    const menu = await this.tauriMenu.new({
      items: [appSubmenu, fileSubmenu, editSubmenu, viewSubmenu, helpSubmenu],
    });
    await this.tauriMenu.setAsAppMenu(menu);
  }

  /** A menu entry is named after its action; a feature's entry after the feature. */
  private async buildMenuItem(
    actionName: ActionName,
    text: string = actionLabel(actionName),
    enabled: boolean = true,
  ): Promise<TauriMenuItemHandle> {
    return await this.tauriMenu.newItem({
      id: actionName,
      text,
      enabled,
      accelerator: this.keybindService.getKeybinding(actionName),
      action: () => this.fire(actionName),
    });
  }

  private fire(actionName: ActionName): void {
    const actionDef = this.keybindService.getActionDefinition(actionName);
    this.bus.publish(ActionFired.create(actionName, actionDef?.trigger, actionDef?.args));
  }
}
