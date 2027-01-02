import { FeatureCodeContract, implementFeature } from "@cogno/core/api/contributions";
import { processInfoManifest } from "./process-info.manifest";
import { ProcessInfoSideMenuLifecycle } from "./process-info-side-menu.lifecycle";

export const processInfoFeature: FeatureCodeContract = implementFeature(processInfoManifest, {
  panel: {
    component: () =>
      import("./process-info-side.component").then((module) => module.ProcessInfoSideComponent),
    createLifecycle: (injector) => injector.get(ProcessInfoSideMenuLifecycle).create(),
  },
});
