import type { FeatureModeContract } from "@cogno/shared/domain";
import { describe, expect, it, vi } from "vitest";
import { FakeFeature, fakeFeature } from "./feature.fixture";
import { FeatureContributionRegistrar, FeatureReconciler } from "./feature-reconciler";

/** `failRegister` makes registering that feature throw, as a lifecycle might. */
function harness(
  fakes: ReadonlyArray<FakeFeature>,
  failRegister: (id: string) => boolean = () => false,
  failUnregister: (id: string) => boolean = () => false,
) {
  const features = fakes.map(fakeFeature);
  const desired = new Map<string, FeatureModeContract>(
    features.map((feature) => [feature.manifest.id, feature.manifest.mode]),
  );
  const calls: string[] = [];
  const registrar: FeatureContributionRegistrar = {
    register: (feature) => {
      calls.push(`register:${feature.manifest.id}`);
      if (failRegister(feature.manifest.id)) throw new Error("boom");
    },
    unregister: (feature) => {
      calls.push(`unregister:${feature.manifest.id}`);
      if (failUnregister(feature.manifest.id)) throw new Error("boom on the way out");
    },
  };
  const reconciler = new FeatureReconciler(
    features,
    registrar,
    (feature) => desired.get(feature.manifest.id) ?? "off",
  );
  return { reconciler, desired, calls };
}

describe("FeatureReconciler", () => {
  it("registers a feature's contributions", () => {
    const { reconciler, calls } = harness([{ id: "a" }]);

    reconciler.reconcile();

    expect(calls).toEqual(["register:a"]);
    expect(reconciler.statusOf("a")).toBe("active");
  });

  it("rolls back the contributions and fails when registering throws (rule 1)", () => {
    const { reconciler, calls } = harness([{ id: "a" }], (id) => id === "a");

    reconciler.reconcile();

    expect(calls).toEqual(["register:a", "unregister:a"]);
    expect(reconciler.statusOf("a")).toBe("failed");
  });

  it("fails the feature and starts the others when the rollback throws as well", () => {
    const { reconciler, calls } = harness(
      [{ id: "a" }, { id: "b" }],
      (id) => id === "a",
      (id) => id === "a",
    );

    reconciler.reconcile();

    expect(calls).toEqual(["register:a", "unregister:a", "register:b"]);
    expect(reconciler.statusOf("a")).toBe("failed");
    expect(reconciler.statusOf("b")).toBe("active");
  });

  it("unregisters a feature switched off and ends inactive (rule 2)", () => {
    const { reconciler, desired, calls } = harness([{ id: "a" }]);

    reconciler.reconcile();
    desired.set("a", "off");
    reconciler.reconcile();

    expect(calls).toEqual(["register:a", "unregister:a"]);
    expect(reconciler.statusOf("a")).toBe("inactive");
  });

  it("ends inactive and reports it when the feature's code throws on the way out (rule 2)", () => {
    let desiredMode: FeatureModeContract = "on";
    const reportError = vi.fn();
    const reconciler = new FeatureReconciler(
      [fakeFeature({ id: "a" })],
      {
        register: () => {},
        unregister: () => {
          throw new Error("cleanup failed");
        },
      },
      () => desiredMode,
      reportError,
    );

    reconciler.reconcile();
    desiredMode = "off";
    reconciler.reconcile();

    expect(reconciler.statusOf("a")).toBe("inactive");
    expect(reportError).toHaveBeenCalledWith("a", expect.any(Error));
  });

  it("switches each feature on its own", () => {
    const { reconciler, desired, calls } = harness([{ id: "a" }, { id: "b" }]);

    reconciler.reconcile();
    calls.length = 0;
    desired.set("a", "off");
    reconciler.reconcile();

    expect(calls).toEqual(["unregister:a"]);
    expect(reconciler.statusOf("b")).toBe("active");
  });

  it("stays failed: a later reconcile does not retry it", () => {
    let attempts = 0;
    const { reconciler } = harness([{ id: "a" }], () => {
      attempts += 1;
      return attempts === 1;
    });

    reconciler.reconcile();
    expect(reconciler.statusOf("a")).toBe("failed");

    reconciler.reconcile();
    expect(reconciler.statusOf("a")).toBe("failed");
    expect(attempts).toBe(1);
  });
});
