import { Injector, runInInjectionContext } from "@angular/core";
import { describe, expect, it, vi } from "vitest";
import { ColorSelectComponent } from "./color-select.component";

function create(): ColorSelectComponent {
  return runInInjectionContext(
    Injector.create({ providers: [] }),
    () => new ColorSelectComponent(),
  );
}

describe("ColorSelectComponent", () => {
  it("offers the six colours of the theme by name", () => {
    expect(create().colors).toEqual(["red", "green", "yellow", "blue", "magenta", "cyan"]);
  });

  it("emits undefined for the default option and the colour name otherwise", () => {
    const component = create();
    const emitSpy = vi.spyOn(component.colorSelected, "emit");

    component.onPick("default");
    component.onPick("blue");

    expect(emitSpy).toHaveBeenNthCalledWith(1, undefined);
    expect(emitSpy).toHaveBeenNthCalledWith(2, "blue");
  });
});
