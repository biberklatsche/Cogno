import { signal } from "@angular/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitArrowKeys } from "./git-arrow-keys.service";
import type { GitViewState } from "./git-view-state.service";

describe("GitArrowKeys", () => {
  const diff = signal<object | null>(null);
  const view = { diff, stepSelection: vi.fn(), closeDiff: vi.fn() };
  const files = { stepFile: vi.fn(), hasFiles: vi.fn(() => true) };
  let keys: GitArrowKeys;

  /** A key pressed at `target`, a button of the panel unless said otherwise. */
  const press = (key: string, init: KeyboardEventInit = {}, target = element("button")) => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, ...init });
    target.dispatchEvent(event);
    return event;
  };
  const element = (tag: string): HTMLElement => {
    const created = document.createElement(tag);
    document.body.appendChild(created);
    return created;
  };

  beforeEach(() => {
    diff.set(null);
    vi.clearAllMocks();
    keys = new GitArrowKeys(view as unknown as GitViewState);
    keys.walkFilesWith(files);
  });

  afterEach(() => document.body.replaceChildren());

  it("walks the tree up and down while no diff is open", () => {
    keys.press(press("ArrowDown"));
    keys.press(press("ArrowUp"));

    expect(view.stepSelection.mock.calls).toEqual([[1], [-1]]);
    expect(files.stepFile).not.toHaveBeenCalled();
  });

  it("goes into the files of the selection with the right arrow", () => {
    expect(keys.takes(press("ArrowRight"))).toBe(true);

    keys.press(press("ArrowRight"));

    expect(files.stepFile).toHaveBeenCalledWith(1);
  });

  it("walks the files up and down while a diff is open, and goes back with the left arrow", () => {
    diff.set({});

    keys.press(press("ArrowDown"));
    keys.press(press("ArrowUp"));
    keys.press(press("ArrowLeft"));

    expect(files.stepFile.mock.calls).toEqual([[1], [-1]]);
    expect(view.stepSelection).not.toHaveBeenCalled();
    expect(view.closeDiff).toHaveBeenCalled();
  });

  it("leaves an arrow that leads nowhere to the page", () => {
    expect(keys.takes(press("ArrowLeft"))).toBe(false);

    diff.set({});

    expect(keys.takes(press("ArrowRight"))).toBe(false);
    expect(keys.takes(press("ArrowLeft"))).toBe(true);
  });

  it("leaves the right arrow to the page while the selection has no files to go into", () => {
    files.hasFiles.mockReturnValueOnce(false);
    expect(keys.takes(press("ArrowRight"))).toBe(false);

    keys.walkFilesWith(null);
    expect(keys.takes(press("ArrowRight"))).toBe(false);
  });

  it("leaves the arrows of a field to the field", () => {
    for (const tag of ["input", "textarea", "select"]) {
      expect(keys.takes(press("ArrowDown", {}, element(tag)))).toBe(false);
    }
    const editable = element("div");
    editable.contentEditable = "true";
    expect(keys.takes(press("ArrowDown", {}, editable))).toBe(false);
  });

  it("leaves an arrow with a modifier alone: that is another key", () => {
    for (const modifier of ["altKey", "ctrlKey", "metaKey", "shiftKey"]) {
      expect(keys.takes(press("ArrowDown", { [modifier]: true }))).toBe(false);
    }
  });

  it("does nothing in the files while no panel lists them", () => {
    keys.walkFilesWith(null);
    diff.set({});

    keys.press(press("ArrowDown"));

    expect(view.stepSelection).not.toHaveBeenCalled();
  });
});
