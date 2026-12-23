import { InputSignal, provideZonelessChangeDetection } from "@angular/core";
import { SIGNAL } from "@angular/core/primitives/signals";
import { TestBed } from "@angular/core/testing";
import { BrowserTestingModule, platformBrowserTesting } from "@angular/platform-browser/testing";
import { ActionComponent } from "@cogno/shared/ui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GitAmend, GitCommitMessageComponent } from "./git-commit-message.component";

TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());

/** The specs run JIT without the compiler, so a signal input is fed through its node. */
function setInput<T>(input: InputSignal<T>, value: T): void {
  const node = input[SIGNAL];
  node.applyValueToInputSignal(node, value);
}

describe("GitCommitMessageComponent", () => {
  let message: GitCommitMessageComponent;
  let button: ActionComponent;
  const amended = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    message = TestBed.runInInjectionContext(() => new GitCommitMessageComponent());
    button = TestBed.runInInjectionContext(() => new ActionComponent());
    message.amended.subscribe(amended);
    setInput(message.message, "Old\n\nBody");
  });

  afterEach(() => {
    button.ngOnDestroy();
    vi.useRealTimers();
  });

  const amendWith = (amend: GitAmend) => {
    setInput(message.amend, amend);
    message.start();
    message.summary.set("New");
    button.run(message.saver(button));
  };

  it("keeps what was typed while the button says it amended, then tells the panel", async () => {
    amendWith(async () => {
      // As the panel does once HEAD moved: the commit is no longer the last.
      setInput(message.amend, null);
      message.editing.set(false);
      return true;
    });
    await vi.advanceTimersByTimeAsync(0);
    TestBed.tick();

    expect(button.status()).toBe("done");
    expect([message.saying(), message.summary(), message.description()]).toEqual([
      button,
      "New",
      "Body",
    ]);
    expect(amended).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(2000);
    TestBed.tick();
    expect(message.saying()).toBeNull();
    expect(amended).toHaveBeenCalledOnce();
  });

  it("stays in the fields when the amend failed", async () => {
    amendWith(async () => false);
    await vi.advanceTimersByTimeAsync(2000);
    TestBed.tick();

    expect([message.editing(), message.saying(), message.summary()]).toEqual([true, null, "New"]);
    expect(amended).not.toHaveBeenCalled();
  });
});
