import { integrationFilesIn } from "@cogno/core/session/shells/shell-integration.manifest";
import { ShellSupportDefinitionContract } from "@cogno/core/session/shells/shell-support";
import bashBootstrapScript from "./bootstrap.bash.txt?raw";
import bashIntegrationScript from "./integration.bash.txt?raw";

export const bashShellSupportDefinition: ShellSupportDefinitionContract = {
  shellType: "Bash",
  profileName: "bash",
  defaultArgumentsByOs: {
    windows: [],
    linux: [],
    macos: [],
  },
  sortWeightByOs: {
    windows: 3,
    linux: 3,
    macos: 3,
  },
  integrationFiles: integrationFilesIn("bash", {
    "bash/bootstrap.bash.txt": bashBootstrapScript,
    "bash/integration.bash.txt": bashIntegrationScript,
  }),
};
