import { ElementRef } from "@angular/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CONFIRM_SHOWN_FOR_MS, ConfirmDirective } from "./confirm.directive";

describe("ConfirmDirective", () => {
  let button: HTMLButtonElement;
  let directive: ConfirmDirective;

  beforeEach(() => {
    vi.useFakeTimers();
    button = document.createElement("button");
    button.style.fontSize = "13px";
    document.body.append(button);
    directive = new ConfirmDirective(new ElementRef(button));
  });

  afterEach(() => {
    directive.ngOnDestroy();
    button.remove();
    vi.useRealTimers();
  });

  it("confirms once the action is done, in the control's own size, and only for a moment", async () => {
    await directive.after(Promise.resolve());

    expect(button.classList.contains("confirmed")).toBe(true);
    expect(button.style.getPropertyValue("--confirm-font-size")).toBe("13px");

    vi.advanceTimersByTime(CONFIRM_SHOWN_FOR_MS);
    expect(button.classList.contains("confirmed")).toBe(false);
  });

  it("confirms nothing when the action failed", async () => {
    await directive.after(Promise.reject(new Error("clipboard refused")));

    expect(button.classList.contains("confirmed")).toBe(false);
  });

  it("starts over on a second click, and keeps the size it measured before going to size 0", async () => {
    await directive.after(Promise.resolve());
    vi.advanceTimersByTime(CONFIRM_SHOWN_FOR_MS - 100);
    button.style.fontSize = "0px";

    await directive.after(Promise.resolve());
    vi.advanceTimersByTime(CONFIRM_SHOWN_FOR_MS - 100);

    expect(button.classList.contains("confirmed")).toBe(true);
    expect(button.style.getPropertyValue("--confirm-font-size")).toBe("13px");
    vi.advanceTimersByTime(100);
    expect(button.classList.contains("confirmed")).toBe(false);
  });
});
