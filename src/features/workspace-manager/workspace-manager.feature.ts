import { FeatureCodeContract, implementFeature } from "@cogno/core/api/contributions";
import { workspaceManagerManifest } from "./workspace-manager.manifest";
import { WorkspaceSideMenuLifecycle } from "./workspace-side-menu.lifecycle";

export const workspaceManagerFeature: FeatureCodeContract = implementFeature(
  workspaceManagerManifest,
  {
    panel: {
      component: () =>
        import("./workspace-side.component").then((module) => module.WorkspaceSideComponent),
      createLifecycle: (injector, sideMenuFeatureHandle) =>
        injector.get(WorkspaceSideMenuLifecycle).create(sideMenuFeatureHandle),
    },
  },
);
