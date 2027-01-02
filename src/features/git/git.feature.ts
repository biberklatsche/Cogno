import { FeatureCodeContract, implementFeature } from "@cogno/core/api/contributions";
import { gitManifest } from "./git.manifest";
import { GitSideMenuLifecycle } from "./git-side-menu.lifecycle";
import { GitSignInSettingsComponent } from "./ui/git-sign-in-settings.component";

export const gitFeature: FeatureCodeContract = implementFeature(gitManifest, {
  panel: {
    component: () => import("./git-side.component").then((module) => module.GitSideComponent),
    createLifecycle: (injector, sideMenuFeatureHandle) =>
      injector.get(GitSideMenuLifecycle).create(sideMenuFeatureHandle),
  },
  settingsBlocks: [GitSignInSettingsComponent],
});
