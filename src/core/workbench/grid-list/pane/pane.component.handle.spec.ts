import { ElementRef, InputSignal, provideZonelessChangeDetection } from "@angular/core";
import { SIGNAL } from "@angular/core/primitives/signals";
import { TestBed } from "@angular/core/testing";
import { BrowserTestingModule, platformBrowserTesting } from "@angular/platform-browser/testing";
import type { DragDropService } from "@cogno/core/workbench/drag-drop/drag-drop.service";
import type { GridListService } from "@cogno/core/workbench/grid-list/+state/grid-list.service";
import type { PaneSessionManager } from "@cogno/core/workbench/grid-list/+state/pane-session-manager";
import { of } from "rxjs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Pane } from "../+model/model";
import { PaneComponent } from "./pane.component";

TestBed.initTestEnvironment(BrowserTestingModule, platformBrowserTesting());

function setInput<T>(input: InputSignal<T>, value: T): void {
  const node = input[SIGNAL];
  node.applyValueToInputSignal(node, value);
}

/** A left press on `target`. */
function pressOn(target: Element): MouseEvent {
  const event = new MouseEvent("mousedown", { button: 0 });
  Object.defineProperty(event, "target", { value: target });
  return event;
}

/** What the pane shows can offer a handle that drags the pane, as a terminal read along does. */
describe("PaneComponent handle of what it shows", () => {
  let component: PaneComponent;
  let start: ReturnType<typeof vi.fn>;
  let handle: HTMLElement;
  let button: HTMLButtonElement;
  let text: HTMLElement;

  beforeEach(() => {
    start = vi.fn();
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    component = TestBed.runInInjectionContext(() => {
      const created = new PaneComponent(
        { mount: vi.fn() } as unknown as PaneSessionManager,
        {
          maximizedTerminalId$: of(undefined),
          programTitle$: () => of("zsh"),
          focusActiveTerminal: vi.fn(),
        } as unknown as GridListService,
        { start, dragged: () => undefined } as unknown as DragDropService,
        new ElementRef(document.createElement("app-pane")),
      );
      setInput(created.pane, { terminalId: "p1", workingDir: "/repo" } as Pane);
      return created;
    });
    // The program's title follows the pane's terminal once effects ran.
    TestBed.tick();
    handle = document.createElement("div");
    handle.setAttribute("data-drags-pane", "");
    const label = document.createElement("span");
    button = document.createElement("button");
    handle.append(label, button);
    text = label;
  });

  it("drags the pane from a press on the handle", () => {
    component.dragFromHandle(pressOn(text));

    expect(start).toHaveBeenCalledWith(
      expect.any(MouseEvent),
      { kind: "pane", terminalId: "p1", title: "zsh" },
      expect.any(Function),
    );
  });

  it("leaves a press on a button of the handle to the button", () => {
    component.dragFromHandle(pressOn(button));

    expect(start).not.toHaveBeenCalled();
  });

  it("leaves a press elsewhere to what is pressed", () => {
    component.dragFromHandle(pressOn(document.createElement("div")));

    expect(start).not.toHaveBeenCalled();
  });
});
