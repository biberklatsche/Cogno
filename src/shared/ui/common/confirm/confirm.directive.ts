import { Directive, ElementRef, OnDestroy } from "@angular/core";

/** How long the control says it is done. */
export const CONFIRM_SHOWN_FOR_MS = 1500;

/**
 * A control that confirms on itself what it just did, instead of a toast:
 * `#copy="appConfirm" (click)="copy.after(clipboard.writeText(text))"`. Once
 * the action is done, the control reads "Copied ✓" for a moment, then what
 * it read before. A failed action shows nothing. The look is in theme.css
 * (`.confirmed`).
 */
@Directive({
  selector: "[appConfirm]",
  standalone: true,
  exportAs: "appConfirm",
})
export class ConfirmDirective implements OnDestroy {
  private hideTimer?: ReturnType<typeof setTimeout>;

  constructor(private readonly host: ElementRef<HTMLElement>) {}

  /** Confirms once `done` is resolved; a click during the confirmation starts it over. */
  async after(done: Promise<unknown>): Promise<void> {
    try {
      await done;
    } catch {
      return;
    }
    const element = this.host.nativeElement;
    // The confirmation is written in the control's own size: its content goes
    // to font size 0 while it is shown.
    if (!element.classList.contains("confirmed")) {
      element.style.setProperty("--confirm-font-size", getComputedStyle(element).fontSize);
    }
    element.classList.add("confirmed");
    clearTimeout(this.hideTimer);
    this.hideTimer = setTimeout(() => element.classList.remove("confirmed"), CONFIRM_SHOWN_FOR_MS);
  }

  ngOnDestroy(): void {
    clearTimeout(this.hideTimer);
  }
}
