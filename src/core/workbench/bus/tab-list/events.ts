import { MessageBase } from "@cogno/core/workbench/bus/message-base";
import { PaneConfig, TabId } from "@cogno/core/workbench/grid-layout";

export type TabAddedEvent = MessageBase<
  "TabAdded",
  {
    tabId: TabId;
    isActive: boolean;
    pane?: PaneConfig;
    /** See `CreateTabAction`. */
    takeOver?: boolean;
  }
>;
export type TabRemovedEvent = MessageBase<"TabRemoved", TabId>;
export type TabSelectedEvent = MessageBase<"TabSelected", TabId>;
