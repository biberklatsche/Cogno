import { MessageBase } from "@cogno/core/workbench/bus/message-base";
import { PaneConfig, TabId } from "@cogno/core/workbench/grid-layout";
import { TerminalId } from "@cogno/shared/domain";

export type TabAddedEvent = MessageBase<
  "TabAdded",
  {
    tabId: TabId;
    isActive: boolean;
    shellName?: string;
    workingDir?: string;
    terminalId?: TerminalId;
    host?: string;
    /** See `CreateTabAction`. */
    takeOver?: boolean;
    panes?: PaneConfig;
  }
>;
export type TabRemovedEvent = MessageBase<"TabRemoved", TabId>;
export type TabSelectedEvent = MessageBase<"TabSelected", TabId>;
