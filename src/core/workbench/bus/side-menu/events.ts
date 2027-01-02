import { MessageBase } from "@cogno/core/workbench/bus/message-base";

type SideMenuViewOpenedEvent = MessageBase<"SideMenuViewOpened", { id: string }>;
type SideMenuViewClosedEvent = MessageBase<"SideMenuViewClosed", { id: string }>;
type SideMenuViewFocusedEvent = MessageBase<"SideMenuViewFocused", { id: string }>;
type SideMenuViewBlurredEvent = MessageBase<"SideMenuViewBlurred", { id: string }>;

export type SideMenuEvent =
  | SideMenuViewOpenedEvent
  | SideMenuViewClosedEvent
  | SideMenuViewFocusedEvent
  | SideMenuViewBlurredEvent;
