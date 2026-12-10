import { DestroyRef, Injectable } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { STATUS_BEATS, StatusBeatName, statusBeatClass, statusBeatsOf } from "@cogno/shared/ui";
import { BusyIndicatorRegistration, BusyIndicatorService } from "./busy-indicator.service";

const BEAT_NAMES = Object.keys(STATUS_BEATS) as StatusBeatName[];

/**
 * Keeps the beats the status indicators move to (`STATUS_BEATS`), for the whole
 * window: sets a beat's class on the document's root and takes it off again, in
 * its rhythm. A beat is kept only while an indicator that moves to it is
 * shown on its terminal, and none while nobody sees the window or the user wants less
 * motion - so nothing ticks while nothing can move.
 */
@Injectable({ providedIn: "root" })
export class StatusBeatService {
  private readonly lessMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  private readonly timers = new Map<StatusBeatName, ReturnType<typeof setTimeout>>();
  private wanted: ReadonlySet<StatusBeatName> = new Set();

  constructor(busyIndicators: BusyIndicatorService, destroyRef: DestroyRef) {
    const keep = () => this.keep();
    busyIndicators.all$.pipe(takeUntilDestroyed(destroyRef)).subscribe((registrations) => {
      // Of several on one terminal only the one with the highest priority is shown.
      const shown = new Map<string, BusyIndicatorRegistration>();
      for (const registration of registrations) {
        const top = shown.get(registration.terminalId);
        if (!top || registration.priority > top.priority) {
          shown.set(registration.terminalId, registration);
        }
      }
      this.wanted = new Set(
        [...shown.values()].flatMap(({ indicator }) => statusBeatsOf(indicator)),
      );
      this.keep();
    });
    document.addEventListener("visibilitychange", keep);
    this.lessMotion.addEventListener("change", keep);
    destroyRef.onDestroy(() => {
      document.removeEventListener("visibilitychange", keep);
      this.lessMotion.removeEventListener("change", keep);
      this.wanted = new Set();
      this.keep();
    });
  }

  /** Starts the beats that are wanted and can be seen, and ends the others. */
  private keep(): void {
    const resting = document.hidden || this.lessMotion.matches;
    for (const name of BEAT_NAMES) {
      const kept = this.timers.has(name);
      if (this.wanted.has(name) && !resting) {
        if (!kept) this.hold(name, false);
      } else if (kept) {
        clearTimeout(this.timers.get(name));
        this.timers.delete(name);
        document.documentElement.classList.remove(statusBeatClass(name));
      }
    }
  }

  /** Holds the beat on or off for its time, then the other way round. */
  private hold(name: StatusBeatName, on: boolean): void {
    const beat = STATUS_BEATS[name];
    document.documentElement.classList.toggle(statusBeatClass(name), on);
    this.timers.set(
      name,
      setTimeout(() => this.hold(name, !on), on ? beat.on : beat.off),
    );
  }
}
