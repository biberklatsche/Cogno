import { FeatureCodeContract, implementFeature } from "@cogno/core/api/contributions";
import { workspaceManifest } from "./workspace.manifest";
import { WorkspaceSideMenuLifecycle } from "./workspace-side-menu.lifecycle";

export const workspaceFeature: FeatureCodeContract = implementFeature(workspaceManifest, {
  panel: {
    component: () =>
      import("./workspace-side.component").then((module) => module.WorkspaceSideComponent),
    createLifecycle: (injector, sideMenuFeatureHandle) =>
      injector.get(WorkspaceSideMenuLifecycle).create(sideMenuFeatureHandle),
  },
});
