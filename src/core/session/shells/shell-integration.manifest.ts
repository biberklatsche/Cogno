import manifest from "./integration.json";
import { ShellIntegrationFileContract } from "./shell-support";

/**
 * The version of the scripts. A host keeps each version apart, and a shell
 * sources the version it was started with. It stands, with where each script
 * goes, in `integration.json`: the app reads that file here, and
 * `cogno-server` reads it when it is built (ARCHITECTURE.md 2.7.4).
 */
export const INTEGRATION_VERSION: string = manifest.version;

/**
 * The files `integration.json` puts into `directory` of the integration root.
 * `scripts` has the content of each by the file it comes from.
 */
export function integrationFilesIn(
  directory: string,
  scripts: Readonly<Record<string, string>>,
): ShellIntegrationFileContract[] {
  return manifest.files
    .filter((file) => file.path.startsWith(`${directory}/`))
    .map((file) => {
      const content = scripts[file.source];
      if (content === undefined) throw new Error(`No script for ${file.source}`);
      return { relativePath: file.path, content };
    });
}
