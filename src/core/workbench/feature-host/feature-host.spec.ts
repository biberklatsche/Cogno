import type { DestroyRef } from "@angular/core";
import type { ApplicationConfigurationPort } from "@cogno/core/api/application-configuration-port";
import { ErrorReporter } from "@cogno/core/infrastructure/error/error-reporter";
import { ActionNameRegistry } from "@cogno/core/workbench/actions/action-name-registry";
import { BehaviorSubject } from "rxjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionFeatureRegistrar } from "./action-feature-registrar";
import { FakeFeature, fakeFeature } from "./feature.fixture";
import { FeatureHost } from "./feature-host";
import type { SideMenuFeatureRegistrar } from "./side-menu-feature-registrar";

function makeHost(features: ReadonlyArray<FakeFeature>): {
  host: FeatureHost;
  actionNameRegistry: ActionNameRegistry;
} {
  const actionNameRegistry = new ActionNameRegistry();
  const sideMenuRegistrar = {
    register: vi.fn(),
    unregister: vi.fn(),
  } as unknown as SideMenuFeatureRegistrar;
  const applicationConfigurationPort = {
    configuration$: new BehaviorSubject<Record<string, unknown>>({}),
    getConfiguration: () => ({}),
  } as unknown as ApplicationConfigurationPort;
  const destroyRef = { onDestroy: vi.fn(() => () => {}) } as unknown as DestroyRef;
  const actionRegistrar = {
    register: vi.fn(),
    unregister: vi.fn(),
  } as unknown as ActionFeatureRegistrar;
  const host = new FeatureHost(
    features.map(fakeFeature),
    actionNameRegistry,
    sideMenuRegistrar,
    actionRegistrar,
    applicationConfigurationPort,
    destroyRef,
  );
  return { host, actionNameRegistry };
}

describe("FeatureHost declaration phase", () => {
  beforeEach(() => {
    vi.spyOn(ErrorReporter, "reportWarning").mockImplementation(() => {});
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  const warn = () => vi.mocked(ErrorReporter.reportWarning);

  /** The conflicts the start-up message named, one per line after its heading. */
  function reportedConflicts(): string[] {
    return warn().mock.calls.flatMap(([report]) => report.message.split("\n").slice(1));
  }

  it("registers the features' actions for the catalogue, with their labels", () => {
    const { actionNameRegistry } = makeHost([
      { id: "a", open: "open_a" },
      { id: "b", actions: ["run_b"] },
    ]);

    expect(actionNameRegistry.getActionNames()).toEqual(
      expect.arrayContaining(["open_a", "open_b", "run_b"]),
    );
    expect(actionNameRegistry.labelOf("run_b")).toBe("run_b");
  });

  it("aborts on a duplicate feature id and registers nothing", () => {
    const { actionNameRegistry } = makeHost([{ id: "dup", actions: ["run_dup"] }, { id: "dup" }]);

    expect(reportedConflicts()).toContain("Feature declared twice: dup");
    expect(actionNameRegistry.has("run_dup")).toBe(false);
  });

  it("aborts when two features name the same settings key", () => {
    makeHost([
      { id: "a", key: "same" },
      { id: "b", key: "same" },
    ]);

    expect(reportedConflicts()).toContain("Settings key declared by two features: same");
  });

  it("aborts on a duplicate action, also between a panel and an action", () => {
    makeHost([
      { id: "a", open: "open_x" },
      { id: "b", actions: ["open_x"] },
    ]);

    expect(reportedConflicts()).toContain("Action declared by two features: open_x");
  });

  it("offers no feature panels in the menu when the set did not start", () => {
    const { host } = makeHost([{ id: "a", open: "open_a" }, { id: "a" }]);

    expect(host.getSideMenuFeatureDefinitions()).toEqual([]);
  });

  it("refuses a feature action that is already one of Cogno's", () => {
    const { host } = makeHost([{ id: "a", actions: ["new_tab"] }]);

    expect(reportedConflicts()).toEqual(["Action of a feature is already one of Cogno's: new_tab"]);
    expect(host.getSideMenuFeatureDefinitions()).toEqual([]);
  });

  it("composes a side-menu entry from the manifest and the code", () => {
    const { host } = makeHost([{ id: "a", key: "a_key", open: "open_a" }]);

    expect(host.getSideMenuFeatureDefinitions()).toEqual([
      expect.objectContaining({ id: "a", actionName: "open_a", settingsKey: "a_key" }),
    ]);
  });
});
