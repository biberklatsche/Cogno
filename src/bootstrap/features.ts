import type { FeatureEntryContract } from "@cogno/core/api/contributions/feature-code";
import { codingAgentsManifest } from "@cogno/features/coding-agents/coding-agents.manifest";
import { commandPaletteManifest } from "@cogno/features/command-palette/command-palette.manifest";
import { gitManifest } from "@cogno/features/git/git.manifest";
import { notificationManifest } from "@cogno/features/notification-overview/notification.manifest";
import { processInfoManifest } from "@cogno/features/process-info/process-info.manifest";
import { remoteManifest } from "@cogno/features/remote/remote.manifest";
import { terminalSearchManifest } from "@cogno/features/terminal-search/terminal-search.manifest";
import { workspaceManagerManifest } from "@cogno/features/workspace-manager/workspace-manager.manifest";

/**
 * Every feature of the application: its manifest, and how its code is loaded.
 * Adding a feature means adding its line here, and nothing else outside its
 * folder. The app loads each feature's code at its start; the generators read
 * the manifests from the same list and never load the code.
 */
export const features: ReadonlyArray<FeatureEntryContract> = [
  {
    manifest: workspaceManagerManifest,
    code: () =>
      import("@cogno/features/workspace-manager/workspace-manager.feature").then(
        (m) => m.workspaceManagerFeature,
      ),
  },
  {
    manifest: notificationManifest,
    code: () =>
      import("@cogno/features/notification-overview/notification.feature").then(
        (m) => m.notificationFeature,
      ),
  },
  {
    manifest: commandPaletteManifest,
    code: () =>
      import("@cogno/features/command-palette/command-palette.feature").then(
        (m) => m.commandPaletteFeature,
      ),
  },
  {
    manifest: terminalSearchManifest,
    code: () =>
      import("@cogno/features/terminal-search/terminal-search.feature").then(
        (m) => m.terminalSearchFeature,
      ),
  },
  {
    manifest: gitManifest,
    code: () => import("@cogno/features/git/git.feature").then((m) => m.gitFeature),
  },
  {
    manifest: processInfoManifest,
    code: () =>
      import("@cogno/features/process-info/process-info.feature").then((m) => m.processInfoFeature),
  },
  {
    manifest: remoteManifest,
    code: () => import("@cogno/features/remote/remote.feature").then((m) => m.remoteFeature),
  },
  {
    manifest: codingAgentsManifest,
    code: () =>
      import("@cogno/features/coding-agents/coding-agents.feature").then(
        (m) => m.codingAgentsFeature,
      ),
  },
];

/** The manifests alone, for whoever reads the features without starting them. */
export const featureManifests = features.map((feature) => feature.manifest);
