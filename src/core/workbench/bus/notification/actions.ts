import { ActionBase } from "@cogno/core/workbench/bus/message-base";
import { NotificationTargetContract } from "@cogno/shared/domain";

/** The user wants to see the notifications: whoever lists them shows itself. */
export type NotificationOverviewRequestedAction = ActionBase<"NotificationOverviewRequested">;

export type OpenNotificationTargetAction = ActionBase<
  "OpenNotificationTarget",
  NotificationTargetContract
>;
