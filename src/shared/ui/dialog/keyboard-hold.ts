/** What Tab stops at. */
const TAB_STOPS =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** Marks the surface a hold is on, so that one hold leaves the next one alone. */
const HOLD_ATTRIBUTE = "data-keyboard-hold";

/**
 * A modal surface holds the focus while it is open. The focus goes into the
 * surface when it opens, Tab walks inside it, a press beside it does not take
 * the focus away, and what had the focus before has it again once the surface
 * is gone. So what is typed lands in the surface and not in a field or a
 * terminal behind it. That is the focus only: who listens for keys on the
 * whole page is not kept from them here, and asks whether a dialog is open
 * (`DialogService.hasOpen`).
 *
 * `surface` must be focusable itself (`tabindex="-1"`): it has the focus
 * while nothing inside has.
 */
export class KeyboardHold {
  private readonly before = document.activeElement;
  private released = false;
  private readonly onKeydown = (event: KeyboardEvent) => this.keepTabInside(event);
  private readonly onFocusOut = () => {
    // Where the focus goes is only known once the browser has moved it.
    setTimeout(() => this.takeBack());
  };

  constructor(private readonly surface: HTMLElement) {
    surface.setAttribute(HOLD_ATTRIBUTE, "");
    surface.addEventListener("keydown", this.onKeydown);
    surface.addEventListener("focusout", this.onFocusOut);
    if (!surface.contains(document.activeElement)) surface.focus();
  }

  /**
   * Gives the keyboard back to what had it. Not when it has moved on by
   * itself in the meantime, and not to something that is gone: then it stays
   * with the page.
   */
  release(): void {
    if (this.released) return;
    this.released = true;
    this.surface.removeAttribute(HOLD_ATTRIBUTE);
    this.surface.removeEventListener("keydown", this.onKeydown);
    this.surface.removeEventListener("focusout", this.onFocusOut);
    const active = document.activeElement;
    const stillHere = active === null || active === document.body || this.surface.contains(active);
    if (stillHere && this.before instanceof HTMLElement && this.before.isConnected) {
      this.before.focus();
    }
  }

  /** The focus left without the surface closing: a press beside it, or the window's own Tab order. */
  private takeBack(): void {
    if (this.released) return;
    const active = document.activeElement;
    if (this.surface.contains(active)) return;
    // A surface opened from this one holds the keyboard now.
    if (active instanceof Element && active.closest(`[${HOLD_ATTRIBUTE}]`) !== null) return;
    this.surface.focus();
  }

  private keepTabInside(event: KeyboardEvent): void {
    if (event.key !== "Tab") return;
    const stops = [...this.surface.querySelectorAll<HTMLElement>(TAB_STOPS)];
    const first = stops[0];
    const last = stops[stops.length - 1];
    if (!first || !last) {
      event.preventDefault();
      return;
    }
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === this.surface)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  }
}
