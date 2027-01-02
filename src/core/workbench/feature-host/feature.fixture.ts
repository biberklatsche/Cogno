import type { FeatureCodeContract } from "@cogno/core/api/contributions";
import type { FeatureModeContract } from "@cogno/shared/domain";

/** What a test says about a feature; the rest is filled in. */
export interface FakeFeature {
  readonly id: string;
  /** The settings key; the id when the test does not care. */
  readonly key?: string;
  readonly mode?: FeatureModeContract;
  /** The action that opens its panel; a feature without one has no panel. */
  readonly open?: string;
  /** Its own actions, each with a handler that does nothing. */
  readonly actions?: ReadonlyArray<string>;
}

function action(name: string) {
  return { name, label: name, description: name };
}

/** A feature as the host gets it: a manifest and the code that fits it. */
export function fakeFeature(fake: FakeFeature): FeatureCodeContract {
  return {
    manifest: {
      id: fake.id,
      mode: fake.mode ?? "on",
      settings: { key: fake.key ?? fake.id },
      panel: fake.open
        ? { title: fake.id, icon: "mdiCog", order: 1, open: action(fake.open) }
        : undefined,
      actions: fake.actions?.map(action),
    },
    panel: fake.open ? { component: class {} } : undefined,
    actions: Object.fromEntries((fake.actions ?? []).map((name) => [name, () => () => {}])),
  };
}
