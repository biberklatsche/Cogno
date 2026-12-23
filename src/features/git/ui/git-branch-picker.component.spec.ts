import { ElementRef, provideZonelessChangeDetection, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { BrowserTestingModule, platformBrowserTesting } from "@angular/platform-browser/testing";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GitOperation } from "../model/git-model";
import type { GitBranchChosen } from "./git-branch-list.component";
import { GitBranchPickerComponent } from "./git-branch-picker.component";

TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());

describe("GitBranchPickerComponent", () => {
  const branchesOpen = signal(false);
  const operation = signal<GitOperation | null>(null);
  const busy = signal<object | null>(null);
  const actions = { newBranch: vi.fn(), goToBranch: vi.fn(), goToRemoteBranch: vi.fn() };
  let picker: GitBranchPickerComponent;

  beforeEach(() => {
    vi.clearAllMocks();
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    operation.set(null);
    busy.set(null);
    picker = TestBed.runInInjectionContext(
      () =>
        new GitBranchPickerComponent(
          {
            operation,
            head: () => ({ sha: "a1", branch: "main" }),
          } as never,
          { busy } as never,
          actions as never,
          { branchesOpen } as never,
          new ElementRef(document.createElement("div")),
        ),
    );
    branchesOpen.set(true);
  });

  const fix = { kind: "local", branch: { name: "fix" } } as GitBranchChosen;

  it("does what was chosen, and closes", async () => {
    await picker.choose(fix);
    expect(actions.goToBranch).toHaveBeenCalledWith({ name: "fix" });
    expect(branchesOpen()).toBe(false);

    await picker.choose({ kind: "new", name: "idea" });
    expect(actions.newBranch).toHaveBeenCalledWith("idea");
  });

  it("switches once at a time, and not during an operation or a pull", async () => {
    let finish = () => {};
    actions.goToBranch.mockReturnValueOnce(new Promise<void>((resolve) => (finish = resolve)));
    const first = picker.choose(fix);
    await picker.choose(fix);
    expect(actions.goToBranch).toHaveBeenCalledTimes(1);
    finish();
    await first;
    expect(picker.canSwitch()).toBe(true);

    operation.set("merge");
    expect(picker.canSwitch()).toBe(false);
    operation.set(null);
    busy.set({});
    expect(picker.canSwitch()).toBe(false);
  });
});
