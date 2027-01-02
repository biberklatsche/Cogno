import { integrationFilesIn } from "@cogno/core/session/shells/shell-integration.manifest";
import { ShellSupportDefinitionContract } from "@cogno/core/session/shells/shell-support";
import powerShellBootstrapScript from "./bootstrap.ps1.txt?raw";
import powerShellLineEditorScript from "./line-editor.ps1.txt?raw";

export const powerShellShellSupportDefinition: ShellSupportDefinitionContract = {
  shellType: "PowerShell",
  profileName: "powershell",
  defaultArgumentsByOs: {
    windows: ["-NoLogo"],
    linux: ["-NoLogo"],
    macos: ["-NoLogo"],
  },
  sortWeightByOs: {
    windows: 1,
    linux: 4,
    macos: 4,
  },
  integrationFiles: integrationFilesIn("pwsh", {
    "powershell/bootstrap.ps1.txt": powerShellBootstrapScript,
    "powershell/line-editor.ps1.txt": powerShellLineEditorScript,
  }),
};
