import { ActionBase } from "@cogno/core/workbench/bus/message-base";
import { PaneConfig, TabId } from "@cogno/core/workbench/grid-layout";

export type SelectTabAction = ActionBase<"SelectTab", TabId>;
export type RemoveTabAction = ActionBase<"RemoveTab", TabId>;
export type CreateTabAction = ActionBase<
  "CreateTab",
  {
    tabId: TabId;
    systemTitle?: string;
    isActive?: boolean;
    /** What the tab shows; left out, a new shell of the default profile. */
    pane?: PaneConfig;
    /**
     * The user asked to show the shells of `pane` here: they are taken from
     * whoever shows them. Without, a pane whose shell is shown elsewhere says so.
     */
    takeOver?: boolean;
  }
>;
