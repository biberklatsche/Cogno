import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drawnPlaces, LiftedTab, slideFrom, TAB_SLIDE_MS } from "./tab-slide";

/** An item of the bar, drawn at `left` with `width`, whose place the test can move. */
function item(className: string, id: string, left: number, width = 100): HTMLElement {
  const element = document.createElement(className === "stack" ? "div" : "button");
  element.className = className;
  element.setAttribute(className === "stack" ? "data-stack-id" : "data-tab-id", id);
  place(element, left, width);
  element.animate = vi.fn(() => ({}) as Animation);
  element.getAnimations = vi.fn(() => []);
  return element;
}

function place(element: Element, left: number, width = 100): void {
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue(new DOMRect(left, 10, width, 26));
}

/** A bar 40px high, from y 0 to 40, holding `items` in the given order. */
function bar(...items: HTMLElement[]): HTMLElement {
  const nav = document.createElement("nav");
  nav.className = "tab-list";
  vi.spyOn(nav, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 40));
  nav.append(...items);
  document.body.append(nav);
  return nav;
}

describe("tab slide", () => {
  let reducedMotion: boolean;

  beforeEach(() => {
    reducedMotion = false;
    vi.stubGlobal("matchMedia", () => ({
      get matches() {
        return reducedMotion;
      },
    }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  describe("slideFrom", () => {
    it("slides every moved tab from where it was drawn onto its new place", () => {
      const first = item("tab", "t1", 0);
      const second = item("tab", "t2", 106);
      const nav = bar(first, second);
      const before = drawnPlaces(nav);
      place(first, 106);
      place(second, 0);

      slideFrom(before, nav);

      expect(first.animate).toHaveBeenCalledWith(
        [{ transform: "translateX(-106px)" }, { transform: "translateX(0)" }],
        { duration: TAB_SLIDE_MS, easing: "ease-out" },
      );
      expect(second.animate).toHaveBeenCalledWith(
        [{ transform: "translateX(106px)" }, { transform: "translateX(0)" }],
        expect.anything(),
      );
    });

    it("leaves the lifted tab to the pointer, and tabs that did not move in place", () => {
      const lifted = item("tab is-lifted", "t1", 0);
      const still = item("tab", "t2", 300);
      const nav = bar(lifted, still);
      const before = drawnPlaces(nav);
      place(lifted, 106);

      slideFrom(before, nav);

      expect(lifted.animate).not.toHaveBeenCalled();
      expect(still.animate).not.toHaveBeenCalled();
    });

    it("moves a member only by what its stack does not", () => {
      const stack = item("stack", "s1", 0, 200);
      const member = item("tab", "t3", 50);
      stack.append(member);
      const nav = bar(stack);
      const before = drawnPlaces(nav);
      place(stack, 100, 200);
      place(member, 150);

      slideFrom(before, nav);

      expect(stack.animate).toHaveBeenCalled();
      expect(member.animate).not.toHaveBeenCalled();
    });

    it("slides nothing when less motion is asked for", () => {
      reducedMotion = true;
      const first = item("tab", "t1", 0);
      const nav = bar(first);
      const before = drawnPlaces(nav);
      place(first, 106);

      slideFrom(before, nav);

      expect(first.animate).not.toHaveBeenCalled();
    });
  });

  describe("LiftedTab", () => {
    let showPreview: ReturnType<typeof vi.fn<(shown: boolean) => void>>;

    beforeEach(() => {
      showPreview = vi.fn();
    });

    /** `t1 | t2 | t3`, 100px each with 6px between; `t2` pressed 30px from its left edge. */
    function liftSecond() {
      const tabs = [item("tab", "t1", 0), item("tab", "t2", 106), item("tab", "t3", 212)];
      const lifted = new LiftedTab(bar(...tabs), '.tab[data-tab-id="t2"]', 136, showPreview);
      return { tabs, lifted };
    }

    it("rides along with the pointer over the bar, held where it was pressed", () => {
      const { tabs, lifted } = liftSecond();

      lifted.move(186, 20);

      expect(tabs[1].classList.contains("is-lifted")).toBe(true);
      expect(tabs[1].style.transform).toBe("translateX(50px)");
      expect(showPreview).toHaveBeenLastCalledWith(false);
    });

    it("stays within the row of tabs", () => {
      const { tabs, lifted } = liftSecond();

      lifted.move(600, 20);
      expect(tabs[1].style.transform).toBe("translateX(106px)");

      lifted.move(0, 20);
      expect(tabs[1].style.transform).toBe("translateX(-106px)");
    });

    it("slides back onto its place off the bar, and the preview takes over", () => {
      const { tabs, lifted } = liftSecond();
      lifted.move(186, 20);
      vi.spyOn(window, "getComputedStyle").mockReturnValue({
        transform: "matrix(1, 0, 0, 1, 50, 0)",
      } as CSSStyleDeclaration);

      lifted.move(186, 200);

      expect(tabs[1].classList.contains("is-lifted")).toBe(false);
      expect(tabs[1].style.transform).toBe("");
      expect(tabs[1].animate).toHaveBeenCalledWith(
        [{ transform: "translateX(50px)" }, { transform: "translateX(0)" }],
        expect.anything(),
      );
      expect(showPreview).toHaveBeenLastCalledWith(true);
    });

    it("keeps under the pointer when the order changed beneath it", () => {
      const { tabs, lifted } = liftSecond();
      lifted.move(230, 20);
      expect(tabs[1].style.transform).toBe("translateX(94px)");
      place(tabs[1], 212);

      lifted.relayout();

      expect(tabs[1].style.transform).toBe("translateX(-12px)");
    });
  });
});
