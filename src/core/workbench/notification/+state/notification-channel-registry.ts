import { Injectable } from "@angular/core";
import { NotificationChannelContract } from "@cogno/shared/domain";
import { AppNotificationChannelService } from "./app-notification-channel.service";
import { BadgeNotificationChannelService } from "./badge-notification-channel.service";
import { OsNotificationChannelService } from "./os-notification-channel.service";

/** The notification channels the workbench dispatches to and offers in the menu: app, OS and badge. */
@Injectable({ providedIn: "root" })
export class NotificationChannelRegistry {
  private readonly channels: ReadonlyArray<NotificationChannelContract>;

  constructor(
    appNotificationChannelService: AppNotificationChannelService,
    osNotificationChannelService: OsNotificationChannelService,
    badgeNotificationChannelService: BadgeNotificationChannelService,
  ) {
    this.channels = [
      appNotificationChannelService,
      osNotificationChannelService,
      badgeNotificationChannelService,
    ];
  }

  getChannels(): ReadonlyArray<NotificationChannelContract> {
    return this.channels;
  }
}
