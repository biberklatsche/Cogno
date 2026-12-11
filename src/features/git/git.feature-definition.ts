import {
  FeatureDefinition,
  SideMenuFeatureDefinitionContract,
} from "@cogno/core/api/contributions";
import { GitSideMenuLifecycle } from "./git-side-menu.lifecycle";
import { GitSignInSettingsComponent } from "./ui/git-sign-in-settings.component";

const gitFeatureId = "git";

const gitSideMenuFeatureDefinition = {
  id: gitFeatureId,
  title: "Git",
  description: "Your changes, history and branches.",
  icon: "mdiGit",
  order: 30,
  actionName: "open_git",
  configPath: "feature.git",
  targetComponent: () => import("./git-side.component").then((m) => m.GitSideComponent),
  createLifecycle: (injector, sideMenuFeatureHandle) =>
    injector.get(GitSideMenuLifecycle).create(sideMenuFeatureHandle),
} as const satisfies SideMenuFeatureDefinitionContract;

export const gitFeature: FeatureDefinition = {
  mode: "on",
  target: "session",
  id: gitSideMenuFeatureDefinition.id,
  sideMenu: [gitSideMenuFeatureDefinition],
  settingsBlocks: [GitSignInSettingsComponent],
};
