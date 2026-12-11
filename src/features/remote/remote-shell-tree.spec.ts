import { HostShells, RemoteHost, RemoteShell } from "@cogno/core/api/remote-shells-port";
import { describe, expect, it } from "vitest";
import { hostNodes, openedHereNodes, RemoteTreeNode, shellName } from "./remote-shell-tree";

function shell(terminalId: string, overrides: Partial<RemoteShell> = {}): RemoteShell {
  return { terminalId, shown: "otherCogno", ...overrides };
}

/** A workspace and a tab whose ids are their names. */
const named = (name: string, id = name) => ({ id, name });
const titled = (title: string, id = title) => ({ id, title });

function host(name: string, connection: RemoteHost["connection"], failure?: string): RemoteHost {
  return {
    id: name,
    name,
    connection,
    profiles: [],
    failure: failure === undefined ? undefined : { message: failure, worthRetrying: true },
  };
}

/** The tree as nested names, to read a test by. */
function outline(nodes: readonly RemoteTreeNode[]): unknown[] {
  return nodes.map((node) => {
    const name =
      node.kind === "host"
        ? node.host.name
        : node.kind === "shells" && node.children.length === 0
          ? node.shells[0]?.terminalId
          : node.kind === "status"
            ? `(${node.text})`
            : node.name;
    return node.children.length > 0 ? [name, outline(node.children)] : name;
  });
}

/** The tree of one connected host with these shells. */
function treeOf(...shells: RemoteShell[]): RemoteTreeNode[] {
  return hostNodes(
    [host("office", "connected")],
    new Map<string, HostShells>([["office", { status: "loaded", shells }]]),
  );
}

describe("shellName", () => {
  it("is the title, else the last folder, else the tab, else the id", () => {
    expect(shellName(shell("t1", { title: "vim", directory: "/home/lars" }))).toBe("vim");
    expect(shellName(shell("t1", { directory: "C:\\dev\\cogno\\" }))).toBe("cogno");
    expect(shellName(shell("t1", { directory: "/" }))).toBe("/");
    expect(shellName(shell("t1", { tab: titled("build") }))).toBe("build");
    expect(shellName(shell("t1"))).toBe("t1");
  });
});

describe("hostNodes", () => {
  it("says how far each host is before its shells are known", () => {
    const nodes = hostNodes(
      [
        host("off", "disconnected"),
        host("dialing", "connecting"),
        host("refused", "failed", "Permission denied"),
        host("asking", "connected"),
        host("empty", "connected"),
        host("silent", "connected"),
      ],
      new Map<string, HostShells>([
        ["asking", { status: "loading" }],
        ["empty", { status: "loaded", shells: [] }],
        ["silent", { status: "failed", reason: "The connection was lost" }],
      ]),
    );

    expect(outline(nodes)).toEqual([
      "off",
      ["dialing", ["(Connecting to dialing...)"]],
      ["refused", ["(Permission denied)"]],
      ["asking", ["(Looking for shells...)"]],
      ["empty", ["(No shells are running.)"]],
      ["silent", ["(The connection was lost)"]],
    ]);
    expect(nodes[2]?.children[0]).toMatchObject({ kind: "status", failure: true });
    expect(nodes[3]?.children[0]).toMatchObject({ kind: "status", failure: false });
  });

  it("puts first under a host what was asked of it in vain, unless its connection says so", () => {
    const hosts = [host("office", "connected"), host("refused", "failed", "Permission denied")];
    const under = (failure: { host?: string; message: string }) =>
      outline(hostNodes(hosts, new Map(), failure));

    expect(under({ host: "office", message: "The shell is gone" })).toEqual([
      ["office", ["(The shell is gone)", "(Looking for shells...)"]],
      ["refused", ["(Permission denied)"]],
    ]);
    expect(under({ host: "refused", message: "Permission denied" })[1]).toEqual([
      "refused",
      ["(Permission denied)"],
    ]);
    expect(under({ message: "About no host" })[0]).toEqual(["office", ["(Looking for shells...)"]]);
  });

  it("says quietly what was asked in vain of a machine that is offline: its dot says why", () => {
    const failure = { message: "The connection to the host is lost" };
    const asked = (connection: RemoteHost["connection"]) =>
      hostNodes([host("office", connection)], new Map(), { host: "office", ...failure })[0]
        ?.children[0];

    expect(asked("disconnected")).toMatchObject({ kind: "status", failure: false });
    expect(asked("connected")).toMatchObject({ kind: "status", failure: true });
  });

  it("puts shells under workspace and tab in the order they come; a tab is one line", () => {
    const nodes = treeOf(
      shell("t3", { workspace: named("Site"), tab: titled("dev") }),
      shell("t1", { workspace: named("Cogno"), tab: titled("build") }),
      shell("t4", { workspace: named("Cogno"), tab: titled("agent") }),
      shell("t2", { workspace: named("Cogno"), tab: titled("build") }),
    );

    expect(outline(nodes)).toEqual([
      [
        "office",
        [
          ["Site", ["t3"]],
          ["Cogno", [["build", ["t1", "t2"]], "t4"]],
        ],
      ],
    ]);
    // A click on the tab shows all of it.
    expect(nodes[0]?.children[1]?.children[0]).toMatchObject({
      kind: "shells",
      host: "office",
      shells: [{ terminalId: "t1" }, { terminalId: "t2" }],
    });
  });

  it("gives a workspace its line with its colour, and shells without one a plain heading", () => {
    const nodes = treeOf(
      shell("t1", { workspace: { ...named("Cogno"), color: "blue" } }),
      shell("t2"),
    );

    expect(nodes[0]?.children).toMatchObject([
      { kind: "workspace", name: "Cogno", color: "blue" },
      { kind: "heading", name: "No workspace" },
    ]);
  });

  it("tells workspaces and tabs of the same name apart", () => {
    const nodes = treeOf(
      shell("t1", { workspace: named("Cogno", "a"), tab: titled("zsh", "x") }),
      shell("t2", { workspace: named("Cogno", "a"), tab: titled("zsh", "y") }),
      shell("t3", { workspace: named("Cogno", "b"), tab: titled("zsh", "z") }),
    );

    expect(outline(nodes)).toEqual([
      [
        "office",
        [
          ["Cogno", ["t1", "t2"]],
          ["Cogno", ["t3"]],
        ],
      ],
    ]);
  });

  it("calls a tab by its title, and a shell without a tab by its own", () => {
    const [officeNode] = treeOf(
      shell("t1", { workspace: named("Cogno"), tab: titled("editor"), title: "vim" }),
      shell("t2", { workspace: named("Cogno"), title: "htop" }),
      shell("t3"),
    );

    const names = (nodes: readonly RemoteTreeNode[]): unknown[] =>
      nodes.map((node) => [
        "name" in node ? node.name : node.kind,
        ...(node.children.length > 0 ? [names(node.children)] : []),
      ]);
    expect(names(officeNode?.children ?? [])).toEqual([
      ["Cogno", [["editor"], ["htop"]]],
      ["No workspace", [["t3"]]],
    ]);
  });

  it("puts what was opened from other machines last, whatever its place", () => {
    const nodes = treeOf(
      shell("t1", { openedFrom: "elsewhere" }),
      shell("t2", { openedFrom: "here", workspace: named("Cogno") }),
      shell("t3", { workspace: named("Cogno") }),
    );

    expect(outline(nodes)).toEqual([
      [
        "office",
        [
          ["Cogno", ["t3"]],
          ["Opened from here", ["t2"]],
          ["Opened from another machine", ["t1"]],
        ],
      ],
    ]);
  });

  it("shows what paired machines opened on this one", () => {
    const nodes = openedHereNodes([{ machine: "laptop", shells: [shell("t1")] }]);

    expect(outline(nodes)).toEqual([["Opened by laptop", ["t1"]]]);
    expect(nodes[0]?.children[0]).toMatchObject({ kind: "shells", host: undefined });
  });

  it("tells every line from every other, also the same names on two hosts", () => {
    const shells: HostShells = {
      status: "loaded",
      shells: [shell("t1", { workspace: named("Cogno"), tab: titled("Cogno") })],
    };
    const nodes = hostNodes(
      [host("office", "connected"), host("Cogno", "connected")],
      new Map([
        ["office", shells],
        ["Cogno", shells],
      ]),
    );

    const keys: string[] = [];
    const collect = (level: readonly RemoteTreeNode[]) => {
      for (const node of level) {
        keys.push(node.key);
        collect(node.children);
      }
    };
    collect(nodes);

    expect(new Set(keys).size).toBe(keys.length);
    expect(keys).toHaveLength(6);
  });
});
