import { HostShells, RemoteHost, RemoteShell } from "@cogno/core/api/remote-shells-port";

/**
 * A line of the panel's tree: a host, under it its workspaces, their tabs
 * and the shells - or a line that says why there is nothing to show yet.
 */
export type RemoteTreeNode = {
  readonly key: string;
  readonly children: readonly RemoteTreeNode[];
} & (
  | { readonly kind: "host"; readonly host: RemoteHost }
  | { readonly kind: "workspace" | "tab"; readonly name: string }
  | {
      readonly kind: "shell";
      /** The id of the machine the shell runs on. */
      readonly host: string;
      readonly shell: RemoteShell;
      /** What the shell is called in the tree. */
      readonly name: string;
    }
  | { readonly kind: "status"; readonly text: string; readonly failure: boolean }
);

/** What a workspace is called that a shell's Cogno did not name. */
const UNNAMED_WORKSPACE = "No workspace";

/** What a shell is called in the tree: its title, else where it is, else its id. */
export function shellName(shell: RemoteShell): string {
  return shell.title || lastSegment(shell.directory) || shell.tab?.title || shell.terminalId;
}

function lastSegment(directory: string | undefined): string | undefined {
  const segments = directory?.split(/[\\/]/).filter((segment) => segment !== "");
  return segments?.at(-1) ?? directory;
}

/** The panel's tree: every remote, with what is known of its shells. */
export function hostNodes(
  hosts: readonly RemoteHost[],
  shells: ReadonlyMap<string, HostShells>,
): RemoteTreeNode[] {
  return hosts.map((host) => ({
    kind: "host",
    key: keyOf("host", host.id),
    host,
    children: underHost(host, shells.get(host.id)),
  }));
}

/** What stands under a host: its shells, or how far getting them is. */
function underHost(host: RemoteHost, shells: HostShells | undefined): RemoteTreeNode[] {
  switch (host.connection) {
    case "disconnected":
      return [];
    case "connecting":
      return [statusNode(host.id, `Connecting to ${host.name}...`)];
    case "failed":
      return [failureNode(host.id, host.failure?.message ?? "Could not connect.")];
  }
  return underConnectedHost(host.id, shells);
}

/** What stands under a host that is reached: its shells, or why there are none. */
function underConnectedHost(host: string, shells: HostShells | undefined): RemoteTreeNode[] {
  if (!shells || shells.status === "loading") {
    return [statusNode(host, "Looking for shells...")];
  }
  if (shells.status === "failed") {
    return [failureNode(host, shells.reason)];
  }
  if (shells.shells.length === 0) {
    return [statusNode(host, "No shells are running.")];
  }
  return workspaceNodes(host, shells.shells);
}

/**
 * A host's shells under workspace and tab, in the order they come: the one
 * of the Cogno they belong to. A shell that said no tab stands under its
 * workspace directly. A shell that nothing shows right now stays where it
 * was: its Cogno let it go.
 */
function workspaceNodes(host: string, shells: readonly RemoteShell[]): RemoteTreeNode[] {
  return grouped(shells, (shell) => shell.workspace?.id).map(([workspaceId, inWorkspace]) => ({
    kind: "workspace",
    key: keyOf("workspace", host, workspaceId),
    name: inWorkspace[0]?.workspace?.name ?? UNNAMED_WORKSPACE,
    children: grouped(inWorkspace, (shell) => shell.tab?.id).flatMap(
      ([tabId, inTab]): RemoteTreeNode[] =>
        tabId === undefined
          ? shellNodes(host, inTab)
          : [
              {
                kind: "tab",
                key: keyOf("tab", host, workspaceId, tabId),
                name: inTab[0]?.tab?.title || inTab.map(shellName).join(", "),
                children: shellNodes(host, inTab),
              },
            ],
    ),
  }));
}

function shellNodes(host: string, shells: readonly RemoteShell[]): RemoteTreeNode[] {
  return shells.map((shell) => ({
    kind: "shell",
    key: keyOf("shell", host, shell.terminalId),
    host,
    shell,
    name: shellName(shell),
    children: [],
  }));
}

/** A line that says how far getting the host's shells is. */
function statusNode(host: string, text: string): RemoteTreeNode {
  return { kind: "status", key: keyOf("status", host), text, failure: false, children: [] };
}

/** A line that says why the host's shells cannot be shown. */
function failureNode(host: string, text: string): RemoteTreeNode {
  return { kind: "status", key: keyOf("status", host), text, failure: true, children: [] };
}

/** A path of names; one that is not given stays apart from every name. */
function keyOf(...path: (string | undefined)[]): string {
  return JSON.stringify(path.map((segment) => segment ?? null));
}

/** By what `idOf` says, in the order each comes first. */
function grouped(
  shells: readonly RemoteShell[],
  idOf: (shell: RemoteShell) => string | undefined,
): [string | undefined, RemoteShell[]][] {
  const groups = new Map<string | undefined, RemoteShell[]>();
  for (const shell of shells) {
    const id = idOf(shell);
    groups.set(id, [...(groups.get(id) ?? []), shell]);
  }
  return [...groups];
}
