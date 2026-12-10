import {
  FeatureDefinition,
  SideMenuFeatureDefinitionContract,
} from "@cogno/core/api/contributions";
import { NotificationSideMenuLifecycle } from "./notification-side-menu.lifecycle";

const notificationFeatureId = "notification";

const notificationSideMenuFeatureDefinition = {
  id: notificationFeatureId,
  title: "Notification",
  description: "Read the notifications you missed.",
  icon: "mdiBell",
  order: 70,
  actionName: "open_notification",
  configPath: "feature.notification_overview",
  targetComponent: () =>
    import("./notification-side.component").then((m) => m.NotificationSideComponent),
  createLifecycle: (injector, sideMenuFeatureHandle) =>
    injector.get(NotificationSideMenuLifecycle).create(injector, sideMenuFeatureHandle),
} as const satisfies SideMenuFeatureDefinitionContract;

export const notificationFeature: FeatureDefinition = {
  mode: "on",
  target: "workbench",
  id: notificationSideMenuFeatureDefinition.id,
  sideMenu: [notificationSideMenuFeatureDefinition],
};
