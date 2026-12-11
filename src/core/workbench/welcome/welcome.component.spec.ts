import { InputSignal, provideZonelessChangeDetection, Signal } from "@angular/core";
import { SIGNAL } from "@angular/core/primitives/signals";
import { TestBed } from "@angular/core/testing";
import { BrowserTestingModule, platformBrowserTesting } from "@angular/platform-browser/testing";
import { Theme, themes } from "@cogno/core/infrastructure/config/themes";
import { Opener } from "@cogno/platform/opener";
import { Shell } from "@cogno/platform/shells";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WelcomeComponent } from "./welcome.component";
import { WelcomeAnswers, WelcomeRequest } from "./welcome.service";

TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());

/** The specs run JIT without the compiler, so a signal input is fed through its node. */
function setInput<T>(input: InputSignal<T>, value: T): void {
  const node = input[SIGNAL];
  node.applyValueToInputSignal(node, value);
}

/** What the template calls; protected in the component. */
interface Screen {
  step: Signal<number> & { set(step: number): void };
  defaultShell: Signal<Shell | undefined>;
  chooseDefaultShell(shell: Shell): void;
  updateCheck: { set(value: boolean): void };
  terminalShortcuts: { set(value: boolean): void };
  steps: Signal<ReadonlyArray<string>>;
  isLastStep: Signal<boolean>;
  ngOnInit(): void;
  chooseTheme(theme: Theme): void;
  toggleShell(shell: Shell, event: Event): void;
  toggleFeature(configPath: string, event: Event): void;
  openPrivacy(): void;
  next(): void;
}

const zsh: Shell = { name: "zsh", path: "/bin/zsh", shell_type: "ZSH" };
const bash: Shell = { name: "bash", path: "/bin/bash", shell_type: "Bash" };
const pwsh: Shell = { name: "powershell", path: "/usr/local/bin/pwsh", shell_type: "PowerShell" };

const checkbox = (checked: boolean) => ({ target: { checked } }) as unknown as Event;

describe("WelcomeComponent", () => {
  let screen: Screen;
  let finish: ReturnType<typeof vi.fn<WelcomeRequest["finish"]>>;
  let tryTheme: ReturnType<typeof vi.fn<WelcomeRequest["tryTheme"]>>;
  let openUrl: ReturnType<typeof vi.fn>;

  function finishAll(): WelcomeAnswers {
    while (!screen.isLastStep()) screen.next();
    screen.next();
    return finish.mock.calls[0][0];
  }

  beforeEach(() => {
    finish = vi.fn();
    tryTheme = vi.fn();
    openUrl = vi.fn().mockResolvedValue(undefined);
    const request: WelcomeRequest = {
      shells: [zsh, bash, pwsh],
      features: [
        { title: "Git", description: "Your changes.", configPath: "feature.git" },
        { title: "Remote Machines", description: "Other computers.", configPath: "feature.remote" },
      ],
      asksShortcuts: true,
      tryTheme,
      finish,
    };
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    screen = TestBed.runInInjectionContext(() => {
      const component = new WelcomeComponent({ openUrl } as unknown as Opener);
      setInput(component.request, request);
      return component as unknown as Screen;
    });
    screen.ngOnInit();
  });

  afterEach(() => TestBed.resetTestingModule());

  it("gives the answers that change the least when the user only clicks Next", () => {
    expect(finishAll()).toEqual({
      theme: themes[0],
      shells: [zsh, bash, pwsh],
      featuresOff: [],
      terminalShortcuts: false,
      updateCheck: false,
    });
  });

  it("gives the terminal keys when the user chooses them", () => {
    screen.terminalShortcuts.set(true);
    expect(finishAll().terminalShortcuts).toBe(true);
  });

  it("finishes only after the last step", () => {
    screen.next();
    screen.next();
    screen.next();
    screen.next();
    expect(finish).not.toHaveBeenCalled();
    screen.next();
    expect(finish).toHaveBeenCalledOnce();
  });

  it("shows the window in Cogno's look first, then in each theme the user clicks", () => {
    expect(tryTheme).toHaveBeenCalledWith(themes[0]);

    screen.chooseTheme(themes[4]);

    expect(tryTheme).toHaveBeenLastCalledWith(themes[4]);
    expect(finishAll().theme).toBe(themes[4]);
  });

  it("puts the default shell first and leaves out the unchecked ones", () => {
    screen.chooseDefaultShell(pwsh);
    screen.toggleShell(bash, checkbox(false));

    expect(finishAll().shells).toEqual([pwsh, zsh]);
  });

  it("moves the default on when its shell is unchecked", () => {
    screen.toggleShell(zsh, checkbox(false));

    expect(screen.defaultShell()).toBe(bash);
    expect(finishAll().shells).toEqual([bash, pwsh]);
  });

  it("keeps the last shell checked", () => {
    screen.toggleShell(zsh, checkbox(false));
    screen.toggleShell(bash, checkbox(false));
    const last = { target: { checked: false } };
    screen.toggleShell(pwsh, last as unknown as Event);

    expect(last.target.checked).toBe(true);
    expect(finishAll().shells).toEqual([pwsh]);
  });

  it("turns off the features the user unchecks", () => {
    screen.toggleFeature("feature.remote", checkbox(false));

    expect(finishAll().featuresOff).toEqual(["feature.remote"]);
  });

  it("looks for updates only after a yes", () => {
    screen.updateCheck.set(true);

    expect(finishAll().updateCheck).toBe(true);
  });

  it("opens the privacy page in the browser", () => {
    screen.openPrivacy();

    expect(openUrl).toHaveBeenCalledWith("https://cogno.rocks/privacy/");
  });
});
