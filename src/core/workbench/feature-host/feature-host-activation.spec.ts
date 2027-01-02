import type { DestroyRef } from "@angular/core";
import type { ApplicationConfigurationPort } from "@cogno/core/api/application-configuration-port";
import type { ActionNameRegistry } from "@cogno/core/workbench/actions/action-name-registry";
import type { ActionName } from "@cogno/core/workbench/bus/action.models";
import { BehaviorSubject } from "rxjs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ActionFeatureRegistrar } from "./action-feature-registrar";
import { fakeFeature } from "./feature.fixture";
import { FeatureHost } from "./feature-host";
import type { SideMenuFeatureRegistrar } from "./side-menu-feature-registrar";

/** Matches the feature with this id, as the registrars are handed it. */
function featureWithId(id: string) {
  return expect.objectContaining({ manifest: expect.objectContaining({ id }) });
}

describe("FeatureHost activation", () => {
  let configSubject: BehaviorSubject<Record<string, unknown>>;
  let register: ReturnType<typeof vi.fn>;
  let unregister: ReturnType<typeof vi.fn>;
  let registerActions: ReturnType<typeof vi.fn>;
  let unregisterActions: ReturnType<typeof vi.fn>;

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function makeHost(config: Record<string, unknown>): FeatureHost {
    configSubject = new BehaviorSubject<Record<string, unknown>>(config);
    register = vi.fn();
    unregister = vi.fn();
    registerActions = vi.fn();
    unregisterActions = vi.fn();
    const actionNameRegistry = {
      register: vi.fn(),
      getActionNames: () => [],
    } as unknown as ActionNameRegistry;
    const sideMenuRegistrar = { register, unregister } as unknown as SideMenuFeatureRegistrar;
    const actionRegistrar = {
      register: registerActions,
      unregister: unregisterActions,
    } as unknown as ActionFeatureRegistrar;
    const applicationConfigurationPort = {
      configuration$: configSubject.asObservable(),
      getConfiguration: () => configSubject.value,
    } as unknown as ApplicationConfigurationPort;
    const destroyRef = { onDestroy: vi.fn(() => () => {}) } as unknown as DestroyRef;
    return new FeatureHost(
      [
        fakeFeature({ id: "coding-agents", key: "coding_agents", open: "open_coding-agents" }),
        fakeFeature({ id: "git", open: "open_git", actions: ["git_fetch"] }),
      ],
      actionNameRegistry,
      sideMenuRegistrar,
      actionRegistrar,
      applicationConfigurationPort,
      destroyRef,
    );
  }

  it("reads the mode at the feature's settings key, not its id", () => {
    const host = makeHost({
      feature: { coding_agents: { mode: "on" }, git: { mode: "off" } },
    });

    expect(register).toHaveBeenCalledWith(featureWithId("coding-agents"));
    expect(register).not.toHaveBeenCalledWith(featureWithId("git"));
    expect(host.isActionActive("open_coding-agents" as ActionName)).toBe(true);
  });

  it("activates and deactivates on config changes (hot-reload)", () => {
    const host = makeHost({
      feature: { coding_agents: { mode: "on" }, git: { mode: "off" } },
    });
    register.mockClear();

    configSubject.next({ feature: { coding_agents: { mode: "off" }, git: { mode: "on" } } });

    expect(register).toHaveBeenCalledWith(featureWithId("git"));
    expect(unregister).toHaveBeenCalledWith(featureWithId("coding-agents"));
    expect(host.isActionActive("open_git" as ActionName)).toBe(true);
    expect(host.isActionActive("open_coding-agents" as ActionName)).toBe(false);
  });

  it("gives a feature's own actions to the action registrar with the feature", () => {
    const host = makeHost({
      feature: { coding_agents: { mode: "on" }, git: { mode: "off" } },
    });
    expect(registerActions).not.toHaveBeenCalledWith(featureWithId("git"));
    expect(host.isActionActive("git_fetch")).toBe(false);

    configSubject.next({ feature: { coding_agents: { mode: "on" }, git: { mode: "on" } } });

    expect(registerActions).toHaveBeenCalledWith(featureWithId("git"));
    expect(host.isActionActive("git_fetch")).toBe(true);

    configSubject.next({ feature: { coding_agents: { mode: "on" }, git: { mode: "off" } } });

    expect(unregisterActions).toHaveBeenCalledWith(featureWithId("git"));
  });

  it("announces a reconciliation only once the feature states are current", () => {
    const host = makeHost({
      feature: { coding_agents: { mode: "on" }, git: { mode: "off" } },
    });
    const gitActiveWhenAnnounced: boolean[] = [];
    host.reconciled$.subscribe(() =>
      gitActiveWhenAnnounced.push(host.isActionActive("open_git" as ActionName)),
    );

    configSubject.next({ feature: { coding_agents: { mode: "on" }, git: { mode: "on" } } });

    expect(gitActiveWhenAnnounced).toEqual([false, true]);
  });
});
