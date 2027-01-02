import { FeatureCodeContract, implementFeature } from "@cogno/core/api/contributions";
import { AgentMcpSettingsComponent } from "./agent-mcp-settings.component";
import { codingAgentsManifest } from "./coding-agents.manifest";
import { CodingAgentsSideMenuLifecycle } from "./coding-agents-side-menu.lifecycle";

export const codingAgentsFeature: FeatureCodeContract = implementFeature(codingAgentsManifest, {
  panel: {
    component: () =>
      import("./coding-agents-side.component").then((module) => module.CodingAgentsSideComponent),
    createLifecycle: (injector, sideMenuFeatureHandle) =>
      injector.get(CodingAgentsSideMenuLifecycle).create(injector, sideMenuFeatureHandle),
  },
  settingsBlocks: [AgentMcpSettingsComponent],
});
