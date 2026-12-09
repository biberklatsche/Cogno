import { DestroyRef, Injectable } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { AppBus } from "@cogno/core/workbench/bus/app-bus";
import { SideMenuService } from "@cogno/core/workbench/side-menu/+state/side-menu.service";
import { Observable } from "rxjs";
import { TerminalSessionRegistry } from "./terminal-session.registry";

/**
 * Routes the terminal bus messages addressed to a session onto its host,
 * resolving `terminalId -> host` through the registry. One root service for
 * all sessions: most messages carry a terminal id and hit one host; a couple
 * are broadcasts that fan out to all of them. (The keybind action triggers stay per-session - they
 * need the session's autocomplete/history and depend on focus.)
 */
@Injectable({ providedIn: "root" })
export class TerminalInputDispatcher {
  constructor(
    private readonly bus: AppBus,
    private readonly registry: TerminalSessionRegistry,
    private readonly sideMenuService: SideMenuService,
    destroyRef: DestroyRef,
  ) {
    const until = <T>(source: Observable<T>) => source.pipe(takeUntilDestroyed(destroyRef));

    until(this.bus.on$("FocusTerminal")).subscribe((event) => {
      // Shown for a side panel that goes on working with it: the panel keeps the keyboard.
      if (this.sideMenuService.keepsKeyboardInPanel()) return;
      for (const entry of this.registry.entries) {
        if (entry.terminalId === event.payload) entry.host.focus();
        else entry.host.blur();
      }
    });
    until(this.bus.on$("BlurTerminal")).subscribe((event) => {
      this.registry.get(event.payload)?.host.blur();
    });
    until(this.bus.on$("VisibleTerminalsChanged")).subscribe((event) => {
      for (const entry of this.registry.entries) {
        entry.host.setVisible(event.payload?.terminalIds.includes(entry.terminalId) ?? true);
      }
    });
    until(this.bus.on$("TerminalSearchRequested")).subscribe((event) => {
      const payload = event.payload;
      if (!payload) return;
      if (payload.terminalId) {
        this.registry.get(payload.terminalId)?.host.search(payload);
        return;
      }
      // No terminal id: every session searches, as before.
      for (const entry of this.registry.entries) entry.host.search(payload);
    });
    until(this.bus.on$("TerminalSearchRevealRequested")).subscribe((event) => {
      const payload = event.payload;
      if (!payload) return;
      this.registry.get(payload.terminalId)?.host.reveal(payload);
    });
  }
}
