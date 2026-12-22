import { InputSignal, provideZonelessChangeDetection, signal } from "@angular/core";
import { SIGNAL } from "@angular/core/primitives/signals";
import { TestBed } from "@angular/core/testing";
import { BrowserTestingModule, platformBrowserTesting } from "@angular/platform-browser/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GitCommitMessageComponent } from "./git-commit-message.component";

TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());

/** The specs run JIT without the compiler, so a signal input is fed through its node. */
function setInput<T>(input: InputSignal<T>, value: T): void {
  const node = input[SIGNAL];
  node.applyValueToInputSignal(node, value);
}

describe("GitCommitMessageComponent", () => {
  const rewording = signal<{
    key: string;
    sha: string;
    summary: string;
    description: string;
  } | null>(null);
  const reword = vi.fn(() => Promise.resolve(true));
  let component: GitCommitMessageComponent;

  beforeEach(() => {
    reword.mockClear();
    rewording.set(null);
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    component = TestBed.runInInjectionContext(
      () =>
        new GitCommitMessageComponent(
          {
            key: () => "/repo",
            operation: () => null,
            head: () => ({ sha: "a1" }),
            commits: () => [{ sha: "a1", parents: [] }],
          } as never,
          { reword } as never,
          {
            rewording,
            openRewording: rewording,
            startRewording: rewording.set,
            updatingMessage: signal(false),
          } as never,
        ),
    );
    setInput(component.sha, "a1");
    setInput(component.message, "Fix bug\n\nDetails\n");
    setInput(component.isStash, false);
  });

  it("gives the commit the message typed", async () => {
    component.editMessage();
    rewording.update((edit) => edit && { ...edit, summary: "Better" });
    await component.updateMessage();

    expect(reword).toHaveBeenCalledWith("a1", "Better", "Details");
    expect(rewording()).toBeNull();
  });

  it("writes no commit anew when nothing was changed", async () => {
    component.editMessage();
    await component.updateMessage();

    expect(reword).not.toHaveBeenCalled();
    expect(rewording()).toBeNull();
  });

  it("takes the keyboard when it is opened, not when it comes back by itself", () => {
    const focus = vi.fn();
    const field = signal<unknown>(undefined);
    TestBed.runInInjectionContext(() => {
      Object.assign(component, { summaryField: field });
    });
    const appear = () => {
      field.set({ nativeElement: { focus } });
      TestBed.tick();
      field.set(undefined);
      TestBed.tick();
    };

    component.editMessage();
    appear();
    expect(focus).toHaveBeenCalledTimes(1);
    appear();
    expect(focus).toHaveBeenCalledTimes(1);
  });

  it("is not submitted by the Enter that opened it, still held", () => {
    const enter = (repeat: boolean) =>
      new KeyboardEvent("keydown", { key: "Enter", repeat, cancelable: true });
    const held = enter(true);
    const pressed = enter(false);
    component.ignoreHeldEnter(held);
    component.ignoreHeldEnter(pressed);

    expect([held.defaultPrevented, pressed.defaultPrevented]).toEqual([true, false]);
  });
});
