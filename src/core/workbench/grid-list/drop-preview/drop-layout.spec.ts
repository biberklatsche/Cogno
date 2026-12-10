import type { PaneConfig } from "@cogno/core/workbench/grid-layout";
import { describe, expect, it } from "vitest";
import {
  afterDrop,
  boxesOf,
  edgeOf,
  leafOf,
  withBeside,
  withoutLeaf,
  withSwapped,
} from "./drop-layout";

const leaf = (terminalId: string): PaneConfig => ({ terminalId });
const split = (
  splitDirection: "vertical" | "horizontal",
  leftChild: PaneConfig,
  rightChild: PaneConfig,
  ratio = 0.5,
): PaneConfig => ({ splitDirection, ratio, leftChild, rightChild });

/** t1 | (t2 over t3) */
const grid = split("vertical", leaf("t1"), split("horizontal", leaf("t2"), leaf("t3")));

describe("boxesOf", () => {
  it("lays the panes out by ratio, the gap between them", () => {
    const boxes = boxesOf(
      split("vertical", leaf("t1"), split("horizontal", leaf("t2"), leaf("t3"), 0.25), 0.4),
      { x: 0, y: 0, w: 206, h: 106 },
      6,
    );

    expect(boxes.get("t1")).toEqual({ x: 0, y: 0, w: 80, h: 106 });
    expect(boxes.get("t2")).toEqual({ x: 86, y: 0, w: 120, h: 25 });
    expect(boxes.get("t3")).toEqual({ x: 86, y: 31, w: 120, h: 75 });
  });
});

describe("the layout after a drop", () => {
  it("finds a leaf", () => {
    expect(leafOf(grid, "t3")).toEqual(leaf("t3"));
    expect(leafOf(grid, "t9")).toBeUndefined();
  });

  it("closes the split a leaf leaves", () => {
    expect(withoutLeaf(grid, "t2")).toEqual(split("vertical", leaf("t1"), leaf("t3")));
    expect(withoutLeaf(grid, "t1")).toEqual(split("horizontal", leaf("t2"), leaf("t3")));
  });

  it.each([
    ["left", split("vertical", leaf("t9"), leaf("t2"))],
    ["right", split("vertical", leaf("t2"), leaf("t9"))],
    ["top", split("horizontal", leaf("t9"), leaf("t2"))],
    ["bottom", split("horizontal", leaf("t2"), leaf("t9"))],
  ] as const)("splits a leaf on the %s for what comes in", (side, expected) => {
    expect(withBeside(grid, "t2", side, leaf("t9"))).toEqual(
      split("vertical", leaf("t1"), split("horizontal", expected, leaf("t3"))),
    );
  });

  it("swaps two leaves", () => {
    expect(withSwapped(grid, "t1", "t3")).toEqual(
      split("vertical", leaf("t3"), split("horizontal", leaf("t2"), leaf("t1"))),
    );
  });

  it("grows what comes in from the edge it lands on", () => {
    const box = { x: 10, y: 20, w: 100, h: 50 };

    expect(edgeOf(box, "left")).toEqual({ x: 10, y: 20, w: 0, h: 50 });
    expect(edgeOf(box, "right")).toEqual({ x: 110, y: 20, w: 0, h: 50 });
    expect(edgeOf(box, "top")).toEqual({ x: 10, y: 20, w: 100, h: 0 });
    expect(edgeOf(box, "bottom")).toEqual({ x: 10, y: 70, w: 100, h: 0 });
  });
});

describe("afterDrop", () => {
  it("moves a pane of the grid out of its place and beside the target", () => {
    expect(afterDrop(grid, leaf("t1"), { kind: "pane", terminalId: "t3", side: "right" })).toEqual(
      split("horizontal", leaf("t2"), split("vertical", leaf("t3"), leaf("t1"))),
    );
  });

  it("swaps a pane of the grid with the target", () => {
    expect(afterDrop(grid, leaf("t1"), { kind: "pane", terminalId: "t2", side: "swap" })).toEqual(
      split("vertical", leaf("t2"), split("horizontal", leaf("t1"), leaf("t3"))),
    );
  });

  it("brings a whole tab's grid beside the target", () => {
    const tab = split("vertical", leaf("t8"), leaf("t9"));

    expect(afterDrop(grid, tab, { kind: "pane", terminalId: "t1", side: "top" })).toEqual(
      split(
        "vertical",
        split("horizontal", tab, leaf("t1")),
        split("horizontal", leaf("t2"), leaf("t3")),
      ),
    );
  });
});
