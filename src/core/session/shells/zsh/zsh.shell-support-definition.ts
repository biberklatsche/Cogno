import { integrationFilesIn } from "@cogno/core/session/shells/shell-integration.manifest";
import { ShellSupportDefinitionContract } from "@cogno/core/session/shells/shell-support";
import zshBootstrapScript from "./bootstrap.zsh.txt?raw";
import zshIntegrationScript from "./integration.zsh.txt?raw";
import zshProfileWrapperScript from "./zprofile.zsh.txt?raw";
import zshEnvWrapperScript from "./zshenv.zsh.txt?raw";

export const zshShellSupportDefinition: ShellSupportDefinitionContract = {
  shellType: "ZSH",
  profileName: "zsh",
  defaultArgumentsByOs: {
    windows: ["-l", "-i"],
    linux: ["-l", "-i"],
    macos: ["-l", "-i"],
  },
  sortWeightByOs: {
    windows: 4,
    linux: 2,
    macos: 2,
  },
  integrationFiles: integrationFilesIn("zsh", {
    "zsh/bootstrap.zsh.txt": zshBootstrapScript,
    "zsh/zshenv.zsh.txt": zshEnvWrapperScript,
    "zsh/zprofile.zsh.txt": zshProfileWrapperScript,
    "zsh/integration.zsh.txt": zshIntegrationScript,
  }),
};
