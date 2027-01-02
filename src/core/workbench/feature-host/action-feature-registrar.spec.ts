import type { Injector } from "@angular/core";
import { ActionHandlers } from "@cogno/core/workbench/actions/action-handlers";
import { AppBus } from "@cogno/core/workbench/bus/app-bus";
import { describe, expect, it, vi } from "vitest";
import { getDestroyRef } from "../../../__test__/destroy-ref";
import { ActionFeatureRegistrar } from "./action-feature-registrar";
import { fakeFeature } from "./feature.fixture";

describe("ActionFeatureRegistrar", () => {
  function setup() {
    const bus = new AppBus();
    const actions = new ActionHandlers(bus, getDestroyRef());
    const registrar = new ActionFeatureRegistrar({} as Injector, actions);
    const handler = vi.fn();
    const feature = {
      ...fakeFeature({ id: "search", actions: ["search_next_match"] }),
      actions: { search_next_match: () => handler },
    };
    const fire = () => bus.publish({ type: "ActionFired", payload: "search_next_match" });
    return { actions, registrar, handler, feature, fire };
  }

  it("gives a feature's action its handler while the feature is on", () => {
    const { actions, registrar, handler, feature, fire } = setup();

    registrar.register(feature);
    fire();

    expect(actions.handles("search_next_match")).toBe(true);
    expect(handler).toHaveBeenCalledOnce();
  });

  it("takes the handler away when the feature goes off", () => {
    const { actions, registrar, handler, feature, fire } = setup();

    registrar.register(feature);
    registrar.unregister(feature);
    fire();

    expect(actions.handles("search_next_match")).toBe(false);
    expect(handler).not.toHaveBeenCalled();
  });

  it("can switch the feature on again", () => {
    const { registrar, handler, feature, fire } = setup();

    registrar.register(feature);
    registrar.unregister(feature);
    registrar.register(feature);
    fire();

    expect(handler).toHaveBeenCalledOnce();
  });
});
