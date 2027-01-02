import { Injectable } from "@angular/core";
import {
  SideMenuFeatureHandleContract,
  SideMenuFeatureLifecycleContract,
} from "@cogno/core/api/contributions";
import { TerminalSearchService } from "./terminal-search.service";

@Injectable({ providedIn: "root" })
export class TerminalSearchSideMenuLifecycle {
  constructor(private readonly terminalSearchService: TerminalSearchService) {}

  create(sideMenuFeatureHandle: SideMenuFeatureHandleContract): SideMenuFeatureLifecycleContract {
    return {
      onModeChange: (mode) => {
        if (mode === "off") {
          this.terminalSearchService.handleSideMenuClose();
        }
      },
      onOpen: () => this.terminalSearchService.handleSideMenuOpen(),
      onClose: () => this.terminalSearchService.handleSideMenuClose(),
      onFocus: () => {
        sideMenuFeatureHandle.registerKeybindListener(
          ["Enter", "ArrowDown", "ArrowUp"],
          (keyboardEvent: KeyboardEvent) => {
            if (keyboardEvent.key !== "Enter") {
              this.terminalSearchService.move(keyboardEvent.key === "ArrowDown" ? 1 : -1);
            } else if (this.terminalSearchService.selectedMatch()) {
              // Enter goes to the next older match, Shift+Enter back to the newer one.
              this.terminalSearchService.move(keyboardEvent.shiftKey ? -1 : 1);
            } else {
              this.terminalSearchService.repeatSearch();
            }
          },
        );
      },
    };
  }
}
