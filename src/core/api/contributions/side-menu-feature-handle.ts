import { Type } from "@angular/core";

export interface SideMenuFeatureHandleContract {
  /**
   * Bind keys while the panel has focus; the host drops them on blur. Escape
   * dismisses the panel by default, binding it here replaces that.
   *
   * A bound key is the panel's wherever the focus is in it, a text field
   * included, and nothing else sees it. With `takes`, the panel says per key
   * press whether it is its own: one it does not take goes on as if nothing
   * were bound - to the field it was typed in, to the app's keybindings.
   */
  registerKeybindListener(
    keys: string[],
    handler: (keyboardEvent: KeyboardEvent) => void,
    takes?: (keyboardEvent: KeyboardEvent) => boolean,
  ): void;
  /** Done with the panel for now; the host decides whether it closes or only gives the keyboard back. */
  dismiss(): void;
  /**
   * Span the whole area until the panel loses the keyboard, as a panel set to
   * expand does; it takes the keyboard for that.
   */
  expand(): void;
  /**
   * Show a component beside the panel, over the terminals, or take it away
   * with `null`. The panel stays as it is and takes the keyboard; it goes
   * with the keyboard. What lies beside the panel belongs to it: a press or a
   * key there is the panel's. A feature that keeps what it shows there lets
   * go of it in `onBlur`.
   */
  showBeside(component: Type<unknown> | null): void;
  /** Colour the dot on the menu entry, or clear it with `undefined`. */
  updateBadgeColor(color?: string): void;
}
