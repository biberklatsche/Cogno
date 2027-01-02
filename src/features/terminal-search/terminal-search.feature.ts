import { FeatureCodeContract, implementFeature } from "@cogno/core/api/contributions";
import { terminalSearchManifest } from "./terminal-search.manifest";
import { TerminalSearchService } from "./terminal-search.service";
import { TerminalSearchSideMenuLifecycle } from "./terminal-search-side-menu.lifecycle";

export const terminalSearchFeature: FeatureCodeContract = implementFeature(terminalSearchManifest, {
  panel: {
    component: () =>
      import("./terminal-search-side.component").then(
        (module) => module.TerminalSearchSideComponent,
      ),
    createLifecycle: (injector, sideMenuFeatureHandle) =>
      injector.get(TerminalSearchSideMenuLifecycle).create(sideMenuFeatureHandle),
  },
  actions: {
    search_next_match: (injector) => () => injector.get(TerminalSearchService).move(1),
    search_previous_match: (injector) => () => injector.get(TerminalSearchService).move(-1),
  },
});
