import type { DestroyRef } from "@angular/core";
import type { ConfigDiagnostic } from "@cogno/core/infrastructure/config/config.mapper";
import type {
  ConfigLoadOptions,
  ConfigService,
} from "@cogno/core/infrastructure/config/config.service";
import type { Config } from "@cogno/core/infrastructure/config/models/config";
import type { ShellConfigurator } from "@cogno/core/session/shells/shell-configurator";
import { ActionNameRegistry } from "@cogno/core/workbench/actions/action-name-registry";
import { AppBus } from "@cogno/core/workbench/bus/app-bus";
import type { FeatureHost } from "@cogno/core/workbench/feature-host/feature-host";
import type { WelcomeService } from "@cogno/core/workbench/welcome/welcome.service";
import { BehaviorSubject, Subject } from "rxjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConfigBootstrapAdapter } from "./config-bootstrap.adapter";

const shellIntegrationStub = { ensure: async () => undefined } as never;

/**
 * The adapter carries the workbench side of the config: actions,
 * notifications and the shell bootstrap. These tests pin that behaviour.
 */
function setup() {
  const bus = new AppBus();
  const loaded = new Subject<Config>();
  const diagnostics = new BehaviorSubject<ReadonlyArray<ConfigDiagnostic>>([]);
  let captured: ConfigLoadOptions | undefined;

  const config = {
    config$: loaded.asObservable(),
    diagnostics$: diagnostics.asObservable(),
    load: vi.fn(async (options: ConfigLoadOptions) => {
      captured = options;
    }),
    reload: vi.fn(async () => {}),
  } as unknown as ConfigService;

  const shells = { apply: vi.fn(async () => {}) } as unknown as ShellConfigurator;
  const wiring = {
    getManifests: vi.fn().mockReturnValue([]),
    getNotificationSources: vi.fn().mockReturnValue([]),
    getShellSupportDefinitions: vi.fn().mockReturnValue([]),
  } as unknown as FeatureHost;
  const destroyRef = { onDestroy: vi.fn() } as unknown as DestroyRef;

  const notifications: unknown[] = [];
  bus.on$("Notification").subscribe((message) => notifications.push(message));
  const configLoadedEvents: unknown[] = [];
  bus.on$("ConfigLoaded").subscribe((message) => configLoadedEvents.push(message));

  const featureActionNames = new ActionNameRegistry();
  featureActionNames.register([
    { name: "open_git", label: "Open Git", description: "Open the Git panel" },
  ]);
  const welcome = { ask: vi.fn(async () => {}) } as unknown as WelcomeService;

  new ConfigBootstrapAdapter(
    bus,
    config,
    shells,
    wiring,
    shellIntegrationStub,
    featureActionNames,
    welcome,
    destroyRef,
  );

  return {
    bus,
    config,
    shells,
    welcome,
    loaded,
    diagnostics,
    notifications,
    configLoadedEvents,
    loadOptions: () => captured,
  };
}

const diagnostic = (message: string): ConfigDiagnostic =>
  ({ level: "error", message }) as ConfigDiagnostic;

describe("ConfigBootstrapAdapter", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("loads the config once the window asks for it", async () => {
    const { bus, config } = setup();

    bus.publish({ type: "InitConfigCommand" });
    await Promise.resolve();

    expect(config.load).toHaveBeenCalledTimes(1);
  });

  it("announces every load on the bus but only toasts the reloads", () => {
    const { loaded, notifications, configLoadedEvents } = setup();

    loaded.next({} as Config);
    expect(configLoadedEvents).toHaveLength(1);
    expect(notifications).toHaveLength(0);

    loaded.next({} as Config);
    expect(configLoadedEvents).toHaveLength(2);
    expect(notifications).toHaveLength(1);
  });

  it("reports diagnostics once and again when they change", () => {
    const { diagnostics, notifications } = setup();

    diagnostics.next([diagnostic("bad key")]);
    expect(notifications).toHaveLength(1);

    diagnostics.next([diagnostic("bad key")]);
    expect(notifications).toHaveLength(1);

    diagnostics.next([diagnostic("another bad key")]);
    expect(notifications).toHaveLength(2);
  });

  describe("a keybind line naming an action nobody declared", () => {
    const load = (keybind: string[]) => {
      const context = setup();
      context.loaded.next({ keybind } as Config);
      context.diagnostics.next([]);
      return context.notifications as Array<{
        payload: { header: string; body: string; type: string };
      }>;
    };

    it("is reported as a config warning with the line and the name", () => {
      const notifications = load(["always:Ctrl+T=new_tab", "Ctrl+Alt+S=splt_right"]);

      expect(notifications).toHaveLength(1);
      expect(notifications[0].payload.header).toBe("Config warnings");
      expect(notifications[0].payload.type).toBe("warning");
      expect(notifications[0].payload.body).toContain('Unknown action "splt_right"');
      expect(notifications[0].payload.body).toContain("Ctrl+Alt+S=splt_right");
    });

    it("is not reported for core actions, feature actions and actions with arguments", () => {
      const notifications = load([
        "Ctrl+T=new_tab",
        "Ctrl+Alt+G=open_git",
        "Ctrl+Shift+1=open_shell_1",
        "Ctrl+K=write_text:hello",
        "workspace:Ctrl+J=send_text:FOO=1 npm test\\r",
      ]);

      // `write_text` is not a declared action, the others are.
      expect(notifications).toHaveLength(1);
      expect(notifications[0].payload.body).toContain('Unknown action "write_text"');
      expect(notifications[0].payload.body).not.toContain("new_tab");
      expect(notifications[0].payload.body).not.toContain("open_git");
    });

    it("joins the mapper's own diagnostics in one notification", () => {
      const context = setup();
      context.loaded.next({ keybind: ["Ctrl+Alt+S=splt_right"] } as Config);
      context.diagnostics.next([diagnostic("bad key")]);

      const [notification] = context.notifications as Array<{
        payload: { header: string; body: string };
      }>;
      expect(context.notifications).toHaveLength(1);
      expect(notification.payload.header).toBe("Config errors");
      expect(notification.payload.body).toContain("bad key");
      expect(notification.payload.body).toContain('Unknown action "splt_right"');
    });

    it("is gone once the line is fixed", () => {
      const context = setup();
      context.loaded.next({ keybind: ["Ctrl+Alt+S=splt_right"] } as Config);
      context.diagnostics.next([]);
      context.loaded.next({ keybind: ["Ctrl+Alt+S=split_right"] } as Config);
      context.diagnostics.next([]);

      // One warning for the typo, one "Config loaded" toast for the reload, no second warning.
      const headers = (context.notifications as Array<{ payload: { header: string } }>).map(
        (notification) => notification.payload.header,
      );
      expect(headers).toEqual(["Config warnings", "System"]);
    });
  });

  it("fills in shell profiles only when the config has none", async () => {
    const { bus, shells, loadOptions } = setup();

    bus.publish({ type: "InitConfigCommand" });
    await Promise.resolve();

    const completeDefaults = loadOptions()?.completeDefaults;
    expect(completeDefaults).toBeDefined();

    const withProfiles = { shell: { profiles: { bash: {} } } } as unknown as Config;
    expect(await completeDefaults?.(withProfiles)).toBe(false);
    expect(shells.apply).not.toHaveBeenCalled();

    const withoutProfiles = { shell: { profiles: {} } } as unknown as Config;
    expect(await completeDefaults?.(withoutProfiles)).toBe(true);
    expect(shells.apply).toHaveBeenCalledTimes(1);
  });

  it("asks the welcome questions when the window starts without a config file", async () => {
    const { bus, welcome, loadOptions } = setup();

    bus.publish({ type: "InitConfigCommand" });
    await Promise.resolve();

    const config = {} as Config;
    await loadOptions()?.firstStart?.(config);
    expect(welcome.ask).toHaveBeenCalledWith(config, []);
  });

  it("does not ask again when the file is deleted while Cogno runs", async () => {
    const { bus, welcome, loaded, loadOptions } = setup();

    bus.publish({ type: "InitConfigCommand" });
    await Promise.resolve();
    loaded.next({} as Config);

    await loadOptions()?.firstStart?.({} as Config);
    expect(welcome.ask).not.toHaveBeenCalled();
  });
});
