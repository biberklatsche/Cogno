import { Injectable } from "@angular/core";
import {
  SideMenuFeatureHandleContract,
  SideMenuFeatureLifecycleContract,
} from "@cogno/core/api/contributions";
import { TerminalSearchApi } from "@cogno/core/api/terminal-search-api";
import { Subscription } from "rxjs";
import { TerminalSearchService } from "./terminal-search.service";

@Injectable({ providedIn: "root" })
export class TerminalSearchSideMenuLifecycle {
  constructor(
    private readonly terminalSearchService: TerminalSearchService,
    private readonly terminalSearchApi: TerminalSearchApi,
  ) {}

  create(sideMenuFeatureHandle: SideMenuFeatureHandleContract): SideMenuFeatureLifecycleContract {
    let panelRequests: Subscription | undefined;

    return {
      onModeChange: (mode) => {
        panelRequests?.unsubscribe();
        panelRequests = undefined;
        if (mode === "off") {
          this.terminalSearchService.handleSideMenuClose();
          return;
        }
        // A terminal asks for the search, with a block to search in: the panel comes up.
        panelRequests = this.terminalSearchApi.terminalSearchPanelRequest$.subscribe((request) => {
          this.terminalSearchService.searchWithin(request);
          sideMenuFeatureHandle.open();
        });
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
              this.terminalSearchService.showSelectedMatch();
            } else {
              this.terminalSearchService.repeatSearch();
            }
          },
        );
      },
    };
  }
}
