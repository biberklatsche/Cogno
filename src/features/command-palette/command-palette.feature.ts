import { FeatureCodeContract, implementFeature } from "@cogno/core/api/contributions";
import { commandPaletteManifest } from "./command-palette.manifest";
import { CommandPaletteSideMenuLifecycle } from "./command-palette-side-menu.lifecycle";

export const commandPaletteFeature: FeatureCodeContract = implementFeature(commandPaletteManifest, {
  panel: {
    component: () =>
      import("./command-palette.component").then((module) => module.CommandPaletteComponent),
    createLifecycle: (injector, sideMenuFeatureHandle) =>
      injector.get(CommandPaletteSideMenuLifecycle).create(sideMenuFeatureHandle),
  },
});
