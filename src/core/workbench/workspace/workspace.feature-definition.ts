import {
  FeatureDefinition,
  SideMenuFeatureDefinitionContract,
} from "@cogno/core/api/contributions";
import { workspaceDatabaseMigrations } from "./workspace.migrations";
import { WorkspaceSideMenuLifecycle } from "./workspace-side-menu.lifecycle";

const workspaceFeatureId = "workspace";

const workspaceSideMenuFeatureDefinition = {
  id: workspaceFeatureId,
  title: "Workspace",
  description: "Keep your tabs for each project.",
  icon: "mdiViewDashboard",
  order: 10,
  actionName: "open_workspace",
  configPath: "feature.workspace",
  targetComponent: () => import("./workspace-side.component").then((m) => m.WorkspaceSideComponent),
  createLifecycle: (injector, sideMenuFeatureHandle) =>
    injector.get(WorkspaceSideMenuLifecycle).create(sideMenuFeatureHandle),
} as const satisfies SideMenuFeatureDefinitionContract;

export const workspaceFeature: FeatureDefinition = {
  mode: "on",
  target: "workbench",
  id: workspaceSideMenuFeatureDefinition.id,
  migrations: workspaceDatabaseMigrations,
  sideMenu: [workspaceSideMenuFeatureDefinition],
};
