import { InputSignal } from "@angular/core";
import { SIGNAL } from "@angular/core/primitives/signals";
import { TestBed } from "@angular/core/testing";
import { BrowserTestingModule, platformBrowserTesting } from "@angular/platform-browser/testing";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACTION_DONE_SHOWN_FOR_MS, ActionComponent } from "./action.component";
import { ActionIconComponent } from "./action-icon.component";

TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());

/** Signal inputs are made in an injection context. */
function create<T>(make: () => T): T {
  return TestBed.runInInjectionContext(make);
}

/** The specs run JIT without the compiler, so a signal input is fed through its node. */
function setInput<T>(input: InputSignal<T>, value: T): void {
  const node = input[SIGNAL];
  node.applyValueToInputSignal(node, value);
}

describe("ActionComponent", () => {
  let action: ActionComponent;

  beforeEach(() => {
    vi.useFakeTimers();
    action = create(() => new ActionComponent());
  });

  afterEach(() => {
    action.ngOnDestroy();
    vi.useRealTimers();
  });

  it("is busy while the work runs, then says it is done for a moment", async () => {
    let finish!: () => void;
    action.run(() => new Promise<void>((resolve) => (finish = resolve)));
    expect(action.status()).toBe("busy");
    expect(action.says("Push", "Pushed")).toBe("Push");

    finish();
    await vi.waitFor(() => expect(action.status()).toBe("done"));
    expect(action.says("Push", "Pushed")).toBe("Pushed");

    vi.advanceTimersByTime(ACTION_DONE_SHOWN_FOR_MS);
    expect(action.status()).toBe("idle");
  });

  it("confirms nothing when the work fails or says false", async () => {
    action.run(() => Promise.reject(new Error("git failed")));
    await vi.waitFor(() => expect(action.status()).toBe("idle"));

    action.run(async () => false);
    await vi.waitFor(() => expect(action.status()).toBe("idle"));
  });

  it("does not run twice while it is busy", () => {
    const work = vi.fn(() => new Promise<void>(() => {}));
    action.run(work);
    action.run(work);

    expect(work).toHaveBeenCalledTimes(1);
  });

  describe("with a question", () => {
    beforeEach(() => setInput(action.ask, "Delete?"));

    it("asks first and runs only on ✓", async () => {
      const work = vi.fn(async () => {});
      action.run(work);
      expect(action.status()).toBe("asking");
      expect(work).not.toHaveBeenCalled();

      action.confirm();
      expect(work).toHaveBeenCalledTimes(1);
      await vi.waitFor(() => expect(action.status()).toBe("done"));
    });

    it("runs nothing on ✕", () => {
      const work = vi.fn(async () => {});
      action.run(work);
      action.cancel();
      action.confirm();

      expect(action.status()).toBe("idle");
      expect(work).not.toHaveBeenCalled();
    });
  });
});

describe("ActionIconComponent", () => {
  let action: ActionComponent;

  beforeEach(() => {
    action = create(() => new ActionComponent());
  });

  function iconFor(name?: "mdiCloudUploadOutline", busy = false): ActionIconComponent {
    const icon = create(() => new ActionIconComponent());
    setInput(icon.action, action);
    setInput(icon.name, name);
    setInput(icon.busy, busy);
    return icon;
  }

  it("shows the control's icon, a spinner while busy, a check mark when done", () => {
    const icon = iconFor("mdiCloudUploadOutline");
    expect(icon.shows()).toBe("icon");

    action.status.set("busy");
    expect(icon.shows()).toBe("spinner");

    action.status.set("done");
    expect(icon.shows()).toBe("done");
  });

  it("shows nothing for a control without an icon until it works", () => {
    expect(iconFor().shows()).toBe("nothing");
  });

  it("spins for work the action did not start", () => {
    expect(iconFor("mdiCloudUploadOutline", true).shows()).toBe("spinner");
  });
});
