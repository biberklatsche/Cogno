import { EffectRef, effect, Injectable, Injector } from "@angular/core";
import {
  SideMenuFeatureHandleContract,
  SideMenuFeatureLifecycleContract,
} from "@cogno/core/api/contributions";
import { NotificationCenterPort } from "@cogno/core/api/notification-center-port";
import { Subscription } from "rxjs";
import { NotificationCenterStateService } from "./notification-center-state.service";

@Injectable({ providedIn: "root" })
export class NotificationSideMenuLifecycle {
  constructor(
    private readonly notificationCenterStateService: NotificationCenterStateService,
    private readonly notificationCenter: NotificationCenterPort,
  ) {}

  create(
    injector: Injector,
    sideMenuFeatureHandle: SideMenuFeatureHandleContract,
  ): SideMenuFeatureLifecycleContract {
    let badgeEffect: EffectRef | undefined;
    let overviewRequests: Subscription | undefined;

    return {
      onModeChange: (mode) => {
        badgeEffect?.destroy();
        badgeEffect = undefined;
        overviewRequests?.unsubscribe();
        overviewRequests = undefined;
        if (mode !== "on") {
          this.notificationCenterStateService.stop();
          sideMenuFeatureHandle.updateBadgeColor(undefined);
          return;
        }
        this.notificationCenterStateService.start();
        // The bell of a terminal asks for the notifications: the panel comes up.
        overviewRequests = this.notificationCenter.overviewRequested$.subscribe(() =>
          sideMenuFeatureHandle.open(),
        );
        // The dot says something arrived, even while the panel is closed.
        badgeEffect = effect(
          () => {
            sideMenuFeatureHandle.updateBadgeColor(
              this.notificationCenterStateService.unread() ? "var(--highlight-color)" : undefined,
            );
          },
          { injector },
        );
      },
      onOpen: () => {
        this.notificationCenterStateService.markRead();
      },
    };
  }
}
