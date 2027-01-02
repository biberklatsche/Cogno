import { Injector, Type } from "@angular/core";
import { ApplicationConfigurationPort } from "@cogno/core/api/application-configuration-port";
import {
  readFeatureConfig,
  SideMenuFeatureHandleContract,
  SideMenuFeatureLifecycleContract,
} from "@cogno/core/api/contributions";
import { ErrorReporter } from "@cogno/core/infrastructure/error/error-reporter";
import { ActionHandlers } from "@cogno/core/workbench/actions/action-handlers";
import { AppBus } from "@cogno/core/workbench/bus/app-bus";
import { KeybindService } from "@cogno/core/workbench/keybindings/keybind.service";
import {
  SideMenuItem,
  SideMenuService,
} from "@cogno/core/workbench/side-menu/+state/side-menu.service";
import { SideMenuFeatureDefinition } from "@cogno/core/workbench/side-menu/+state/side-menu-feature-definitions";
import { Subscription } from "rxjs";

/**
 * One side-menu entry for as long as its feature is on. The feature-host builds
 * it when the feature activates and disposes it when the feature deactivates -
 * one runtime per activation, so nothing (menu item, keybinding, view listeners,
 * the config-order subscription) outlives the feature being off (ARCHITECTURE.md
 * 6.1). It owns the menu item, its lazily loaded panel, the open keybinding, the
 * view lifecycle hooks and the live `feature.<id>.order` override.
 */
export class SideMenuFeatureRuntime implements SideMenuFeatureHandleContract {
  private menuItem: SideMenuItem;
  private readonly lifecycle: SideMenuFeatureLifecycleContract;
  /** Takes the handler of the panel's action away again. */
  private stopHandlingAction?: () => void;
  private readonly subscriptions = new Subscription();
  private disposed = false;

  constructor(
    private readonly config: SideMenuFeatureDefinition,
    injector: Injector,
    private readonly sideMenuService: SideMenuService,
    private readonly bus: AppBus,
    private readonly keybinds: KeybindService,
    private readonly applicationConfigurationPort: ApplicationConfigurationPort,
    private readonly actions: ActionHandlers,
  ) {
    this.menuItem = {
      id: config.id,
      label: config.title,
      icon: config.icon,
      order: config.order,
      component: null,
      actionName: config.actionName,
    };

    void config.component().then(
      (component) => {
        this.menuItem = { ...this.menuItem, component };
        sideMenuService.resolveComponent(config.title, component);
      },
      (error) =>
        ErrorReporter.reportException({
          error,
          handled: true,
          source: "FeatureHost",
          context: { operation: "load panel", featureId: config.id },
        }),
    );

    this.lifecycle = config.createLifecycle?.(injector, this) ?? {};
    this.setupSideMenuListeners();
    this.setupOrderListener();
  }

  /** Show the entry, honour the keybinding, tell the lifecycle the feature is on. */
  activate(): void {
    // The panel's action brings it up the way every panel's action does. First,
    // because it fails for an action that has a handler already, and then
    // nothing of the entry may have started.
    this.stopHandlingAction ??= this.actions.handleWhileActive(this.config.actionName, () =>
      this.sideMenuService.toggle(this.config.title),
    );
    try {
      this.lifecycle.onModeChange?.("on");
    } catch (error) {
      // The feature did not come up: its action has no handler either.
      this.stopHandlingAction();
      this.stopHandlingAction = undefined;
      throw error;
    }
    this.menuItem = { ...this.menuItem, order: this.resolveOrder() };
    this.sideMenuService.addMenuItem(this.menuItem);
  }

  /** Tear the entry down completely: open panel, lifecycle off, keybindings, item, subscriptions. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.sideMenuService.close(this.menuItem.label);
    try {
      this.lifecycle.onModeChange?.("off");
    } finally {
      // The entry goes also when the feature's own code throws on the way out.
      this.stopHandlingAction?.();
      this.stopHandlingAction = undefined;
      this.keybinds.unregisterListener(this.config.id);
      this.sideMenuService.removeMenuItem(this.menuItem.label);
      this.subscriptions.unsubscribe();
    }
  }

  registerKeybindListener(
    keys: string[],
    handler: (evt: KeyboardEvent) => void,
    takes?: (evt: KeyboardEvent) => boolean,
  ): void {
    this.keybinds.registerListener(this.config.id, keys, handler, takes);
  }

  open(): void {
    this.sideMenuService.open(this.config.title);
  }

  dismiss(): void {
    this.sideMenuService.dismiss(this.config.title);
  }

  showBeside(component: Type<unknown> | null): void {
    this.sideMenuService.showBeside(this.config.title, component);
  }

  updateBadgeColor(color?: string): void {
    this.sideMenuService.updateBadgeColor(this.config.title, color);
  }

  private setupSideMenuListeners(): void {
    this.subscriptions.add(
      this.bus.on$("SideMenuViewOpened").subscribe((event) => {
        if (event.payload?.label === this.config.title) this.lifecycle.onOpen?.();
      }),
    );
    this.subscriptions.add(
      this.bus.on$("SideMenuViewClosed").subscribe((event) => {
        if (event.payload?.label === this.config.title) this.lifecycle.onClose?.();
      }),
    );
    // The keys a lifecycle binds in onFocus hold while the panel has focus.
    // Escape dismisses every panel by the side menu's own rule; a lifecycle
    // that binds Escape lies on top of it.
    this.subscriptions.add(
      this.bus.on$("SideMenuViewFocused").subscribe((event) => {
        if (event.payload?.label === this.config.title) this.lifecycle.onFocus?.();
      }),
    );
    this.subscriptions.add(
      this.bus.on$("SideMenuViewBlurred").subscribe((event) => {
        if (event.payload?.label !== this.config.title) return;
        this.lifecycle.onBlur?.();
        this.keybinds.unregisterListener(this.config.id);
      }),
    );
  }

  /** Live order override: follow `feature.<id>.order` while the entry is shown. */
  private setupOrderListener(): void {
    this.subscriptions.add(
      this.applicationConfigurationPort.configuration$.subscribe(() => {
        const order = this.resolveOrder();
        if (order === this.menuItem.order) return;
        this.menuItem = { ...this.menuItem, order };
        this.sideMenuService.addMenuItem(this.menuItem);
      }),
    );
  }

  private resolveOrder(): number {
    const order = readFeatureConfig(
      this.applicationConfigurationPort.getConfiguration(),
      this.config.settingsKey,
    )?.["order"];
    return typeof order === "number" ? order : this.config.order;
  }
}
