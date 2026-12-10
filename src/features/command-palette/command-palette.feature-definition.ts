import {
  FeatureDefinition,
  SideMenuFeatureDefinitionContract,
} from "@cogno/core/api/contributions";
import { CommandPaletteSideMenuLifecycle } from "./command-palette-side-menu.lifecycle";

const commandPaletteFeatureId = "command-palette";

const commandPaletteSideMenuFeatureDefinition = {
  id: commandPaletteFeatureId,
  title: "Command Palette",
  description: "Do anything by typing its name.",
  icon: "mdiPaletteSwatch",
  order: 60,
  actionName: "open_command_palette",
  configPath: "feature.command_palette",
  targetComponent: () =>
    import("./command-palette.component").then((m) => m.CommandPaletteComponent),
  createLifecycle: (injector, sideMenuFeatureHandle) =>
    injector.get(CommandPaletteSideMenuLifecycle).create(sideMenuFeatureHandle),
} as const satisfies SideMenuFeatureDefinitionContract;

export const commandPaletteFeature: FeatureDefinition = {
  mode: "on",
  target: "workbench",
  id: commandPaletteSideMenuFeatureDefinition.id,
  sideMenu: [commandPaletteSideMenuFeatureDefinition],
};
