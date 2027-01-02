import { NotificationEventPayloadContract, NotificationTargetContract } from "@cogno/shared/domain";
import { Observable } from "rxjs";

export abstract class NotificationCenterPort {
  abstract readonly notificationEvents$: Observable<NotificationEventPayloadContract>;
  /** The user asked to see the notifications, as with the bell of a terminal. */
  abstract readonly overviewRequested$: Observable<void>;
  abstract openTarget(target: NotificationTargetContract): void;
  abstract dispatch(payload: NotificationEventPayloadContract): void;
}
