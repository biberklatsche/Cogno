import { FeatureCodeContract, implementFeature } from "@cogno/core/api/contributions";
import { remoteManifest } from "./remote.manifest";
import { RemoteSideMenuLifecycle } from "./remote-side-menu.lifecycle";

export const remoteFeature: FeatureCodeContract = implementFeature(remoteManifest, {
  panel: {
    component: () => import("./remote-side.component").then((module) => module.RemoteSideComponent),
    createLifecycle: (injector) => injector.get(RemoteSideMenuLifecycle).create(),
  },
});
