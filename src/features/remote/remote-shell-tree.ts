import { OpenedHere } from "@cogno/core/api/opened-here-port";
import { HostShells, RemoteHost, RemoteShell } from "@cogno/core/api/remote-shells-port";
import type { PanelFailure } from "./remote-panel.service";

/**
 * A line of the panel's tree: a host, under it its workspaces, under each
 * its tabs - with their shells under them, where there are several - or a
 * line that says why there is nothing to show yet.
 */
export type RemoteTreeNode = {
  readonly key: string;
  readonly children: readonly RemoteTreeNode[];
} & (
  | { readonly kind: "host"; readonly host: RemoteHost }
  | { readonly kind: "workspace"; readonly name: string; readonly color?: string }
  | { readonly kind: "heading"; readonly name: string }
  | {
      /** One shell, or all of a tab. */
      readonly kind: "shells";
      /** The id of the machine they run on; none for this one. */
      readonly host?: string;
      readonly shells: readonly RemoteShell[];
      readonly name: string;
    }
  | { readonly kind: "status"; readonly text: string; readonly failure: boolean }
);

/** What a workspace is called that a shell's Cogno did not name. */
const UNNAMED_WORKSPACE = "No workspace";
/** What stands over shells that belong to no Cogno there. */
const OPENED_HEADINGS = [
  ["here", "Opened from here"],
  ["elsewhere", "Opened from another machine"],
] as const;

/** What a shell is called in the tree: its title, else where it is, else its id. */
export function shellName(shell: RemoteShell): string {
  return shell.title || lastSegment(shell.directory) || shell.tab?.title || shell.terminalId;
}

function lastSegment(directory: string | undefined): string | undefined {
  const segments = directory?.split(/[\\/]/).filter((segment) => segment !== "");
  return segments?.at(-1) ?? directory;
}

/**
 * The panel's tree: every remote, with what is known of its shells. What the
 * user asked of a remote and did not work (`failure`) stands first under it.
 */
export function hostNodes(
  hosts: readonly RemoteHost[],
  shells: ReadonlyMap<string, HostShells>,
  failure?: PanelFailure,
): RemoteTreeNode[] {
  return hosts.map((host) => ({
    kind: "host",
    key: keyOf("host", host.id),
    host,
    children: [
      ...(failure?.host === host.id ? askedInVain(host, failure.message) : []),
      ...underHost(host, shells.get(host.id)),
    ],
  }));
}

/**
 * Why what was asked of `host` did not work, unless its connection says the
 * same. Of a machine that is offline it is said quietly: its dot says it is
 * not reached, and being offline is nothing that went wrong.
 */
function askedInVain(host: RemoteHost, message: string): RemoteTreeNode[] {
  if (host.failure?.message === message) return [];
  const failure = host.connection !== "disconnected";
  return [{ kind: "status", key: keyOf("asked", host.id), text: message, failure, children: [] }];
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
 * A host's shells by workspace and tab, in the order they come: the one of
 * the Cogno they belong to. A shell that said no tab has a line of its own.
 * A shell that nothing shows right now stays where it was: its Cogno let it
 * go. Those another machine opened there belong to no tab there: they come
 * last.
 */
function workspaceNodes(host: string, shells: readonly RemoteShell[]): RemoteTreeNode[] {
  const own = shells.filter(({ openedFrom }) => openedFrom === undefined);
  return [
    ...grouped(own, (shell) => shell.workspace?.id).map(([workspaceId, inWorkspace]) =>
      workspaceNode(
        keyOf("workspace", host, workspaceId),
        inWorkspace[0]?.workspace,
        grouped(inWorkspace, (shell) => shell.tab?.id).flatMap(([tabId, inTab]) =>
          tabId === undefined
            ? inTab.map((shell) => shellNode(host, shell))
            : [tabNode(host, keyOf("tab", host, workspaceId, tabId), inTab)],
        ),
      ),
    ),
    ...OPENED_HEADINGS.flatMap(([from, name]) => {
      const opened = shells.filter(({ openedFrom }) => openedFrom === from);
      if (opened.length === 0) return [];
      return [
        heading(
          keyOf("opened", host, from),
          name,
          opened.map((shell) => shellNode(host, shell)),
        ),
      ];
    }),
  ];
}

/** The line of a workspace, or of the shells whose Cogno named none, with what belongs to it. */
function workspaceNode(
  key: string,
  workspace: RemoteShell["workspace"],
  children: readonly RemoteTreeNode[],
): RemoteTreeNode {
  if (!workspace) return heading(key, UNNAMED_WORKSPACE, children);
  return { kind: "workspace", key, name: workspace.name, color: workspace.color, children };
}

function heading(key: string, name: string, children: readonly RemoteTreeNode[]): RemoteTreeNode {
  return { kind: "heading", key, name, children };
}

/** What paired machines opened on this one, by machine. */
export function openedHereNodes(opened: readonly OpenedHere[]): RemoteTreeNode[] {
  return opened.map(({ machine, shells }, index) =>
    heading(
      keyOf("opened-by", machine, `${index}`),
      `Opened by ${machine}`,
      shells.map((shell) => shellNode(undefined, shell)),
    ),
  );
}

/** A tab: one line, whose shells stand under it where there are several. */
function tabNode(host: string, key: string, shells: readonly RemoteShell[]): RemoteTreeNode {
  return {
    kind: "shells",
    key,
    host,
    shells,
    name: shells[0]?.tab?.title || shells.map(shellName).join(", "),
    children: shells.length > 1 ? shells.map((shell) => shellNode(host, shell)) : [],
  };
}

function shellNode(host: string | undefined, shell: RemoteShell): RemoteTreeNode {
  return {
    kind: "shells",
    key: keyOf("shell", host, shell.terminalId),
    host,
    shells: [shell],
    name: shellName(shell),
    children: [],
  };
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
