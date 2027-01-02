import { FeatureCodeContract, implementFeature } from "@cogno/core/api/contributions";
import { notificationManifest } from "./notification.manifest";
import { NotificationSideMenuLifecycle } from "./notification-side-menu.lifecycle";

export const notificationFeature: FeatureCodeContract = implementFeature(notificationManifest, {
  panel: {
    component: () =>
      import("./notification-side.component").then((module) => module.NotificationSideComponent),
    createLifecycle: (injector, sideMenuFeatureHandle) =>
      injector.get(NotificationSideMenuLifecycle).create(injector, sideMenuFeatureHandle),
  },
});
