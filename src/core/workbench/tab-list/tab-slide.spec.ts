import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drawnPlaces, LiftedTab, slideFrom, TAB_SLIDE_MS } from "./tab-slide";

/** A bar 40px high at the window's left edge, from y 0 to 40, holding `items`. */
function bar(...items: HTMLElement[]): HTMLElement {
  const nav = document.createElement("nav");
  nav.className = "tab-list";
  vi.spyOn(nav, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 800, 40));
  nav.append(...items);
  for (const each of items) stand(each, nav, offsetOf.get(each) ?? 0);
  document.body.append(nav);
  return nav;
}

const offsetOf = new WeakMap<HTMLElement, number>();

/** An item of the bar, standing and drawn at `left`, `width` wide. */
function item(className: string, id: string, left: number, width = 100): HTMLElement {
  const element = document.createElement(className.startsWith("stack") ? "div" : "button");
  element.className = className;
  element.setAttribute(className.startsWith("stack") ? "data-stack-id" : "data-tab-id", id);
  Object.defineProperty(element, "offsetWidth", { value: width });
  offsetOf.set(element, left);
  draw(element, left);
  element.animate = vi.fn(() => ({ cancel: vi.fn() }) as unknown as Animation);
  return element;
}

/** `element` stands at `left` within `parent`, its offset parent. */
function stand(element: HTMLElement, parent: HTMLElement, left: number): void {
  Object.defineProperty(element, "offsetLeft", { value: left, configurable: true });
  Object.defineProperty(element, "offsetParent", { value: parent, configurable: true });
}

/** `element` is drawn at `left`, wherever it stands. */
function draw(element: HTMLElement, left: number): void {
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue(new DOMRect(left, 10, 100, 26));
}

function moveTo(clientX: number, clientY: number): MouseEvent {
  return { clientX, clientY } as MouseEvent;
}

describe("tab slide", () => {
  let reducedMotion: boolean;

  beforeEach(() => {
    reducedMotion = false;
    vi.stubGlobal("matchMedia", () => ({ matches: reducedMotion }));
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
      stand(first, nav, 106);
      stand(second, nav, 0);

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
      stand(lifted, nav, 106);

      slideFrom(before, nav);

      expect(lifted.animate).not.toHaveBeenCalled();
      expect(still.animate).not.toHaveBeenCalled();
    });

    it("moves a member only by what its stack does not", () => {
      const stack = item("stack", "s1", 0, 200);
      const member = item("tab", "t3", 50);
      const nav = bar(stack);
      stack.append(member);
      stand(member, stack, 50);
      const before = drawnPlaces(nav);
      stand(stack, nav, 100);

      slideFrom(before, nav);

      expect(stack.animate).toHaveBeenCalled();
      expect(member.animate).not.toHaveBeenCalled();
    });

    it("slides nothing when less motion is asked for", () => {
      reducedMotion = true;
      const first = item("tab", "t1", 0);
      const nav = bar(first);
      const before = drawnPlaces(nav);
      stand(first, nav, 106);

      slideFrom(before, nav);

      expect(first.animate).not.toHaveBeenCalled();
    });
  });

  describe("LiftedTab", () => {
    /** `t1 | t2 | t3`, 100px each with 6px between; `t2` pressed 30px from its left edge. */
    function liftSecond() {
      const tabs = [item("tab", "t1", 0), item("tab", "t2", 106), item("tab", "t3", 212)];
      const nav = bar(...tabs);
      const lifted = new LiftedTab(nav, '.tab[data-tab-id="t2"]', tabs[1], 136);
      return { nav, tabs, lifted };
    }

    it("rides along with the pointer over the bar, held where it was pressed", () => {
      const { tabs, lifted } = liftSecond();

      expect(lifted.follow(moveTo(186, 20))).toBe(true);

      expect(tabs[1].classList.contains("is-lifted")).toBe(true);
      expect(tabs[1].style.transform).toBe("translateX(50px)");
    });

    it("stays within the row of tabs", () => {
      const { tabs, lifted } = liftSecond();

      lifted.follow(moveTo(600, 20));
      expect(tabs[1].style.transform).toBe("translateX(106px)");

      lifted.follow(moveTo(0, 20));
      expect(tabs[1].style.transform).toBe("translateX(-106px)");
    });

    it("slides back onto its place off the bar, so the preview takes over", () => {
      const { tabs, lifted } = liftSecond();
      lifted.follow(moveTo(186, 20));

      expect(lifted.follow(moveTo(186, 200))).toBe(false);

      expect(tabs[1].classList.contains("is-lifted")).toBe(false);
      expect(tabs[1].style.transform).toBe("");
      expect(tabs[1].animate).toHaveBeenCalledWith(
        [{ transform: "translateX(50px)" }, { transform: "translateX(0)" }],
        expect.anything(),
      );
    });

    it("keeps under the pointer when the order changed beneath it", () => {
      const { nav, tabs, lifted } = liftSecond();
      lifted.follow(moveTo(230, 20));
      expect(tabs[1].style.transform).toBe("translateX(94px)");
      stand(tabs[1], nav, 212);

      lifted.relayout();

      expect(tabs[1].style.transform).toBe("translateX(-12px)");
    });

    it("rides on the tab that stays when its old one fades out", () => {
      const { nav, tabs, lifted } = liftSecond();
      lifted.follow(moveTo(186, 20));
      tabs[1].classList.add("animate-tab-leave");
      const anew = item("tab", "t2", 106);
      nav.append(anew);
      stand(anew, nav, 106);

      lifted.relayout();

      expect(anew.classList.contains("is-lifted")).toBe(true);
      expect(anew.style.transform).toBe("translateX(50px)");
      expect(tabs[1].classList.contains("is-lifted")).toBe(false);
    });

    it("leaves it to the preview when the tab is gone", () => {
      const { tabs, lifted } = liftSecond();
      tabs[1].remove();

      expect(lifted.follow(moveTo(186, 20))).toBe(false);
    });

    it("follows the pointer at once when it comes back while still sliding home", () => {
      const { tabs, lifted } = liftSecond();
      lifted.follow(moveTo(186, 20));
      lifted.follow(moveTo(186, 200));
      const slidingHome = vi.mocked(tabs[1].animate).mock.results[0].value as Animation;

      lifted.follow(moveTo(196, 20));

      expect(slidingHome.cancel).toHaveBeenCalled();
      expect(tabs[1].style.transform).toBe("translateX(60px)");
    });
  });
});
