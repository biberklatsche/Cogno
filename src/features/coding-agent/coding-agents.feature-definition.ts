import {
  FeatureDefinition,
  SideMenuFeatureDefinitionContract,
} from "@cogno/core/api/contributions";
import { AgentMcpSettingsComponent } from "./agent-mcp-settings.component";
import { CODING_AGENT_NOTIFICATION_SOURCE } from "./coding-agent-notification-source";
import { CodingAgentsSideMenuLifecycle } from "./coding-agents-side-menu.lifecycle";

const codingAgentsFeatureId = "coding-agents";

const codingAgentsSideMenuFeatureDefinition = {
  id: codingAgentsFeatureId,
  title: "Coding Agents",
  description: "See what your coding agents are doing.",
  icon: "mdiRobot",
  order: 20,
  actionName: "open_coding_agents",
  configPath: "feature.coding_agents",
  targetComponent: () =>
    import("./coding-agents-side.component").then((m) => m.CodingAgentsSideComponent),
  createLifecycle: (injector, sideMenuFeatureHandle) =>
    injector.get(CodingAgentsSideMenuLifecycle).create(injector, sideMenuFeatureHandle),
} as const satisfies SideMenuFeatureDefinitionContract;

export const codingAgentsFeature: FeatureDefinition = {
  mode: "on",
  target: "session",
  id: codingAgentsSideMenuFeatureDefinition.id,
  sideMenu: [codingAgentsSideMenuFeatureDefinition],
  settingsBlocks: [AgentMcpSettingsComponent],
  notificationSources: [CODING_AGENT_NOTIFICATION_SOURCE],
};
