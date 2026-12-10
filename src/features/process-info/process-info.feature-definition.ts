import {
  FeatureDefinition,
  SideMenuFeatureDefinitionContract,
} from "@cogno/core/api/contributions";
import { ProcessInfoSideMenuLifecycle } from "./process-info-side-menu.lifecycle";

const processInfoFeatureId = "process-info";

const processInfoSideMenuFeatureDefinition = {
  id: processInfoFeatureId,
  title: "Process Info",
  description: "See what runs in each terminal.",
  icon: "mdiListBox",
  order: 50,
  actionName: "open_process_info",
  configPath: "feature.process_info",
  targetComponent: () =>
    import("./process-info-side.component").then((m) => m.ProcessInfoSideComponent),
  createLifecycle: (injector) => injector.get(ProcessInfoSideMenuLifecycle).create(),
} as const satisfies SideMenuFeatureDefinitionContract;

export const processInfoFeature: FeatureDefinition = {
  mode: "on",
  target: "session",
  id: processInfoSideMenuFeatureDefinition.id,
  sideMenu: [processInfoSideMenuFeatureDefinition],
};
