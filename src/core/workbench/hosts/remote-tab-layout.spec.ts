import { terminalIdsOf } from "@cogno/core/workbench/grid-layout";
import { describe, expect, it } from "vitest";
import { PlacedShell, panesOf } from "./remote-tab-layout";

type Split = PlacedShell["splits"][number];

function split(direction: Split["direction"], second: boolean, ratio: unknown = 0.5): Split {
  return { direction, second, ratio: ratio as number };
}

function shell(terminalId: string, ...splits: Split[]): PlacedShell {
  return { terminalId, splits };
}

const leaf = (terminalId: string) => ({ terminalId, host: "office" });

describe("panesOf", () => {
  it("is one pane for one shell, however it lies there", () => {
    expect(panesOf("office", [shell("t1", split("vertical", true))])).toEqual(leaf("t1"));
  });

  it("splits as the tab is split there, in whatever order the shells come", () => {
    const panes = panesOf("office", [
      shell("bottom", split("vertical", true, 0.7), split("horizontal", true, 0.2)),
      shell("left", split("vertical", false, 0.7)),
      shell("top", split("vertical", true, 0.7), split("horizontal", false, 0.2)),
    ]);

    expect(panes).toEqual({
      splitDirection: "vertical",
      ratio: 0.7,
      leftChild: leaf("left"),
      rightChild: {
        splitDirection: "horizontal",
        ratio: 0.2,
        leftChild: leaf("top"),
        rightChild: leaf("bottom"),
      },
    });
  });

  it.each([
    ["a direction of a later Cogno", split("unknown", false), split("unknown", true)],
    ["directions that differ", split("vertical", false), split("horizontal", true)],
  ])("puts shells side by side for %s", (_what, first, second) => {
    expect(panesOf("office", [shell("t1", first), shell("t2", second)])).toEqual({
      splitDirection: "vertical",
      ratio: 0.5,
      leftChild: leaf("t1"),
      rightChild: leaf("t2"),
    });
  });

  it("gives every shell one pane, whatever the splits say", () => {
    const same = [split("vertical", false)];
    const shells = [shell("t1", ...same), shell("t2", ...same), shell("t3"), shell("t4", ...same)];

    expect(terminalIdsOf(panesOf("office", shells)).sort()).toEqual(["t1", "t2", "t3", "t4"]);
  });

  it.each([
    [0, 0.05],
    [7, 0.95],
    [Number.NaN, 0.5],
    ["half", 0.5],
  ])("keeps a share of %s within bounds", (said, taken) => {
    const panes = panesOf("office", [
      shell("t1", split("vertical", false, said)),
      shell("t2", split("vertical", true, said)),
    ]);

    expect(panes.ratio).toBe(taken);
  });

  it("is not deep however deep the other machine says it is", () => {
    const deep = Array.from({ length: 100_000 }, () => split("vertical", false));

    const panes = panesOf("office", [
      shell("t1", ...deep, split("vertical", false)),
      shell("t2", ...deep, split("vertical", true)),
    ]);

    expect(terminalIdsOf(panes)).toEqual(["t1", "t2"]);
  });
});
