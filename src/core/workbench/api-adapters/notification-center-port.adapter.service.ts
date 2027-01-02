import { Injectable } from "@angular/core";
import { NotificationCenterPort } from "@cogno/core/api/notification-center-port";
import { AppBus } from "@cogno/core/workbench/bus/app-bus";
import { NotificationDispatchService } from "@cogno/core/workbench/notification/+state/notification-dispatch.service";
import { NotificationEventPayloadContract, NotificationTargetContract } from "@cogno/shared/domain";
import { map, Observable } from "rxjs";

@Injectable({ providedIn: "root" })
export class NotificationCenterPortAdapterService implements NotificationCenterPort {
  readonly notificationEvents$: Observable<NotificationEventPayloadContract>;
  readonly overviewRequested$: Observable<void>;

  constructor(
    private readonly appBus: AppBus,
    dispatch: NotificationDispatchService,
  ) {
    // What passed the gate, not the bus: a switched-off event never shows up.
    this.notificationEvents$ = dispatch.delivered$;
    this.overviewRequested$ = appBus
      .on$("NotificationOverviewRequested")
      .pipe(map(() => undefined));
  }

  openTarget(target: NotificationTargetContract): void {
    this.appBus.publish({
      type: "OpenNotificationTarget",
      payload: target,
    });
  }

  dispatch(payload: NotificationEventPayloadContract): void {
    this.appBus.publish({
      type: "Notification",
      payload,
    });
  }
}
