import { describe, expect, it } from "vitest";
import { landingSide, paneLanding, paneZone } from "./drop-target";

/** A 200 x 100 pane at (100, 50). */
const pane = { left: 100, top: 50, width: 200, height: 100 };
const at = (x: number, y: number, canSwap = true) =>
  paneZone(pane, pane.left + x * pane.width, pane.top + y * pane.height, canSwap);

describe("paneZone", () => {
  it("swaps over the middle half in both directions", () => {
    expect(at(0.5, 0.5)).toBe("swap");
    expect(at(0.3, 0.3)).toBe("swap");
    expect(at(0.7, 0.7)).toBe("swap");
  });

  it.each([
    [0.1, 0.5, "left"],
    [0.9, 0.5, "right"],
    [0.5, 0.1, "top"],
    [0.5, 0.9, "bottom"],
    [0.2, 0.1, "top"],
    [0.1, 0.2, "left"],
    [0.95, 0.9, "right"],
  ] as const)("splits on the nearest edge outside it: (%s, %s) is %s", (x, y, side) => {
    expect(at(x, y)).toBe(side);
  });

  it("splits on the nearest edge everywhere when nothing may swap", () => {
    expect(at(0.45, 0.5, false)).toBe("left");
    expect(at(0.5, 0.4, false)).toBe("top");
  });
});

describe("paneLanding", () => {
  const tabOf = (terminalId: string) => ({ a1: "A", a2: "A", b1: "B" })[terminalId];

  it("lets a pane land on another pane, swapping only within its grid", () => {
    expect(paneLanding({ kind: "pane", terminalId: "a1" }, "a2", tabOf)).toEqual({ canSwap: true });
    expect(paneLanding({ kind: "pane", terminalId: "a1" }, "b1", tabOf)).toEqual({
      canSwap: false,
    });
  });

  it("lets a tab land on the panes of another tab, never swapping", () => {
    expect(paneLanding({ kind: "tab", tabId: "B" }, "a1", tabOf)).toEqual({ canSwap: false });
  });

  it("lands nothing on itself, a tab on its own grid, or a stack anywhere", () => {
    expect(paneLanding({ kind: "pane", terminalId: "a1" }, "a1", tabOf)).toBeUndefined();
    expect(paneLanding({ kind: "tab", tabId: "A" }, "a1", tabOf)).toBeUndefined();
    expect(paneLanding({ kind: "stack", stackId: "S" }, "a1", tabOf)).toBeUndefined();
  });
});

describe("landingSide", () => {
  it("is the side for the pane the target names, nothing for others", () => {
    const target = { kind: "pane", terminalId: "a1", side: "top" } as const;

    expect(landingSide(target, "a1")).toBe("top");
    expect(landingSide(target, "a2")).toBeUndefined();
    expect(landingSide({ kind: "gap" }, "a1")).toBeUndefined();
    expect(landingSide(undefined, "a1")).toBeUndefined();
  });
});
