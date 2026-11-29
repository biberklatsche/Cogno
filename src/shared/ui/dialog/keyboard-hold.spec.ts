import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeyboardHold } from "./keyboard-hold";

function element(tag: string, parent: HTMLElement = document.body): HTMLElement {
  const created = document.createElement(tag);
  parent.appendChild(created);
  return created;
}

function surfaceWith(...tags: string[]): { surface: HTMLElement; inside: HTMLElement[] } {
  const surface = element("div");
  surface.tabIndex = -1;
  return { surface, inside: tags.map((tag) => element(tag, surface)) };
}

/** A surface with a hold on it. */
function held(...tags: string[]) {
  const { surface, inside } = surfaceWith(...tags);
  return { surface, inside, hold: new KeyboardHold(surface) };
}

function tab(target: HTMLElement, shiftKey = false): KeyboardEvent {
  const event = new KeyboardEvent("keydown", {
    key: "Tab",
    shiftKey,
    bubbles: true,
    cancelable: true,
  });
  target.dispatchEvent(event);
  return event;
}

describe("KeyboardHold", () => {
  let behind: HTMLElement;

  beforeEach(() => {
    vi.useFakeTimers();
    behind = element("button");
    behind.focus();
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.replaceChildren();
  });

  it("takes the focus from what is behind the surface", () => {
    const { surface } = surfaceWith("button");

    new KeyboardHold(surface);

    expect(document.activeElement).toBe(surface);
  });

  it("leaves the focus where it is when it is inside already", () => {
    const { surface, inside } = surfaceWith("input");
    inside[0].focus();

    new KeyboardHold(surface);

    expect(document.activeElement).toBe(inside[0]);
  });

  it("takes the focus back when it leaves for what is behind", () => {
    const { surface } = held("button");

    behind.focus();
    vi.runAllTimers();

    expect(document.activeElement).toBe(surface);
  });

  it("takes the focus back when a press beside the surface leaves it with nothing", () => {
    const { surface, inside } = held("button");
    inside[0].focus();

    inside[0].blur();
    vi.runAllTimers();

    expect(document.activeElement).toBe(surface);
  });

  it("leaves the focus with a surface that was opened from it", () => {
    const first = surfaceWith("button");
    new KeyboardHold(first.surface);
    const second = surfaceWith("button");
    new KeyboardHold(second.surface);

    vi.runAllTimers();

    expect(document.activeElement).toBe(second.surface);
  });

  it("walks from the last stop to the first with Tab, and back with Shift+Tab", () => {
    const { inside } = held("button", "input", "button");
    const [first, , last] = inside;

    last.focus();
    expect(tab(last).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(first);

    expect(tab(first, true).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(last);
  });

  it("goes from the surface itself to the last stop with Shift+Tab", () => {
    const { surface, inside } = held("button", "button");

    tab(surface, true);

    expect(document.activeElement).toBe(inside[1]);
  });

  it("leaves Tab between two stops to the browser", () => {
    const { inside } = held("button", "button");
    inside[0].focus();

    expect(tab(inside[0]).defaultPrevented).toBe(false);
  });

  it("keeps Tab from leaving a surface without a stop", () => {
    const { surface } = held();

    expect(tab(surface).defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(surface);
  });

  it("gives the focus back on release", () => {
    const { hold } = held("button");

    hold.release();

    expect(document.activeElement).toBe(behind);
  });

  it("gives the focus back when the surface is gone already", () => {
    const { surface, hold } = held("button");

    surface.remove();
    hold.release();

    expect(document.activeElement).toBe(behind);
  });

  it("does not take the focus from where it moved on to by itself", () => {
    const { hold } = held("button");
    const elsewhere = element("input");
    elsewhere.focus();

    hold.release();

    expect(document.activeElement).toBe(elsewhere);
  });

  it("leaves the focus with the page when what had it is gone", () => {
    const { hold } = held("button");

    behind.remove();
    hold.release();

    expect(document.activeElement).not.toBe(behind);
  });

  it("does not take the focus back once released", () => {
    const { surface, hold } = held("button");
    surface.blur();

    hold.release();
    vi.runAllTimers();

    expect(document.activeElement).not.toBe(surface);
  });
});
