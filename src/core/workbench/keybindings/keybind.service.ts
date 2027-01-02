import { DestroyRef, Injectable } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ConfigService } from "@cogno/core/infrastructure/config/config.service";
import { ActionDefinition } from "@cogno/core/infrastructure/keybindings/keybind-action.interpreter";
import { KeyboardMappingService } from "@cogno/core/infrastructure/keybindings/keyboard/keyboard-layout.loader";
import { ActionHandlers } from "@cogno/core/workbench/actions/action-handlers";
import { ActionName } from "@cogno/core/workbench/bus/action.models";
import { AppBus } from "@cogno/core/workbench/bus/app-bus";
import { Logger } from "@cogno/platform/logger";
import { OsPlatform } from "@cogno/platform/os";
import { ContextMenuOverlayService, DialogService } from "@cogno/shared/ui";
import { KeybindingMatcher } from "./keybind.matcher";
import { TerminalKeybindingContextService } from "./terminal-keybinding-context.service";

type Key = string;

/** With the primary modifier: select all, copy, paste, cut, undo (and redo, with Shift). */
const NATIVE_EDIT_KEYS = ["a", "c", "v", "x", "z"];

interface KeyListener {
  readonly id: string;
  readonly handler: (e: KeyboardEvent) => void;
  /** Whether this key press is the listener's; without it, every one is. */
  readonly takes?: (e: KeyboardEvent) => boolean;
}

type ListenerStack = KeyListener[];

@Injectable({
  providedIn: "root",
})
export class KeybindService {
  private _keybindMatcher: KeybindingMatcher = new KeybindingMatcher();
  // simple registry for component-specific key listeners
  private readonly listeners = new Map<Key, ListenerStack>();

  constructor(
    private readonly os: OsPlatform,
    keyboardMappingService: KeyboardMappingService,
    configService: ConfigService,
    bus: AppBus,
    terminalKeybindingContext: TerminalKeybindingContextService,
    ref: DestroyRef,
    private readonly dialogs: DialogService,
    private readonly menus: ContextMenuOverlayService,
    actions: ActionHandlers,
  ) {
    keyboardMappingService
      .loadLayout()
      .then((s) => this._keybindMatcher.initKeyCodeMapping(s.keymapInfo.mapping));
    configService.config$
      .pipe(takeUntilDestroyed(ref))
      .subscribe((c) => this._keybindMatcher.initBindings(c.keybind || []));
    window.addEventListener(
      "keydown",
      (e) => {
        // A fullscreen app in the terminal has the keys, and so has what lies
        // over the workbench: an open dialog, an open menu. Then no panel
        // gets a key and only the keybindings marked `always` fire.
        const suppressed =
          terminalKeybindingContext.shouldSuppressAppKeybindings() || this.overlayHasTheKeys();

        if (!suppressed) {
          // 1) Check registered listeners first (e.g., side menu overlays)
          const listener = this.listeners.get(e.key)?.at(-1);
          if (listener && (listener.takes?.(e) ?? true)) {
            listener.handler(e);
            e.preventDefault();
            e.stopPropagation();
            return;
          }
        }
        // A text field keeps its own editing keys, also in an open dialog: not
        // even a keybinding marked `always` takes them.
        if (this.shouldUseNativeEditableFieldHandling(e)) return;

        const ActionFiredEvent = this._keybindMatcher.match(e);
        if (!ActionFiredEvent) return;
        if (suppressed && !ActionFiredEvent.event.trigger?.always) return;
        // An action nobody handles - one of a feature that is off - is not
        // bound: its key goes on to the terminal.
        if (!actions.handles(ActionFiredEvent.event.payload)) return;

        Logger.info(`Action fired${ActionFiredEvent.event.payload}`);
        const result = bus.publish(ActionFiredEvent.event);
        if (ActionFiredEvent.event.trigger?.unconsumed) return;
        if (ActionFiredEvent.event.trigger?.performable && !result.performed) return;
        e.preventDefault();
        e.stopPropagation();
      },
      { capture: true },
    );
    // In the terminal only Cogno's keybindings count: a key they left alone
    // must not fall through to the macOS Edit menu and paste or undo there.
    window.addEventListener(
      "keydown",
      (e) => {
        if (this.isEditMenuKeyInTerminal(e)) e.preventDefault();
      },
      { capture: true },
    );
  }

  private getStack(key: Key): ListenerStack {
    let stack = this.listeners.get(key);
    if (!stack) {
      stack = [];
      this.listeners.set(key, stack);
    }
    return stack;
  }

  getKeybinding(actinName: ActionName): string | undefined {
    return this._keybindMatcher.getKeybinding(actinName);
  }

  getActionDefinition(actionName: ActionName): ActionDefinition | undefined {
    return this._keybindMatcher.getAction(actionName);
  }

  getActionNames(): ReadonlyArray<string> {
    return this._keybindMatcher.getActionNames();
  }

  /**
   * Register a temporary key listener by id. Subsequent calls with the same id overwrite keys/handler.
   * A key press `takes` says no to is not the listener's: it goes on as if nothing were registered.
   */
  registerListener(
    id: string,
    keys: readonly Key[],
    handler: (e: KeyboardEvent) => void,
    takes?: (e: KeyboardEvent) => boolean,
  ): void {
    for (const key of keys) {
      const stack = this.getStack(key);
      // remove existing registration
      const index = stack.findIndex((l) => l.id === id);
      if (index !== -1) stack.splice(index, 1);
      stack.push({ id, handler, takes });
    }
  }

  /** Remove a previously registered listener. */
  unregisterListener(id: string): void {
    const deleteKeys: string[] = [];
    for (const key of this.listeners.keys()) {
      const stack = this.listeners.get(key);
      if (!stack) continue;
      const index = stack.findIndex((l) => l.id === id);
      if (index !== -1) stack.splice(index, 1);
      if (stack.length === 0) deleteKeys.push(key);
    }
    for (const key of deleteKeys) {
      this.listeners.delete(key);
    }
  }

  private overlayHasTheKeys(): boolean {
    return this.dialogs.hasOpen() || this.menus.isOpen();
  }

  private isEventOnEditableTarget(event: KeyboardEvent): boolean {
    const eventTarget = event.target;
    if (!(eventTarget instanceof Element)) {
      return false;
    }

    const editableElement = eventTarget.closest(
      'input, textarea, select, [contenteditable=""], [contenteditable="true"]',
    );
    return editableElement !== null;
  }

  /** The keys the macOS Edit menu would otherwise take, pressed in a terminal. */
  private isEditMenuKeyInTerminal(event: KeyboardEvent): boolean {
    if (!event.metaKey || event.ctrlKey || event.altKey) return false;
    if (!NATIVE_EDIT_KEYS.includes(event.key.toLowerCase())) return false;
    if (this.os.platform() !== "macos") return false;
    return this.isEventInsideTerminalEditableSurface(event);
  }

  private isEventInsideTerminalEditableSurface(event: KeyboardEvent): boolean {
    const eventTarget = event.target;
    if (!(eventTarget instanceof Element)) {
      return false;
    }

    const isTerminalHelperTextarea = eventTarget.closest(".xterm-helper-textarea") !== null;
    if (!isTerminalHelperTextarea) {
      return false;
    }

    return eventTarget.closest(".terminal.xterm") !== null;
  }

  private shouldUseNativeEditableFieldHandling(event: KeyboardEvent): boolean {
    if (!this.isEventOnEditableTarget(event)) {
      return false;
    }

    if (this.isEventInsideTerminalEditableSurface(event)) {
      return false;
    }

    return this.isEditableFieldShortcut(event);
  }

  private isEditableFieldShortcut(event: KeyboardEvent): boolean {
    if (event.altKey && event.ctrlKey && !event.metaKey) {
      return false;
    }

    const key = event.key;
    const lowerKey = key.toLowerCase();

    if (!event.ctrlKey && !event.metaKey && !event.altKey) {
      return true;
    }

    if (event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
      return true;
    }

    if (key.startsWith("Arrow") || key === "Home" || key === "End") {
      return true;
    }

    if (key === "Backspace" || key === "Delete" || key === "Enter" || key === "Escape") {
      return true;
    }

    const isMac = this.os.platform() === "macos";
    const primaryModifierPressed = isMac ? event.metaKey : event.ctrlKey;
    if (primaryModifierPressed) {
      if (NATIVE_EDIT_KEYS.includes(lowerKey)) {
        return true;
      }

      if (!isMac && lowerKey === "y") {
        return true;
      }

      if (isMac && lowerKey === "z" && event.shiftKey) {
        return true;
      }

      if (key.startsWith("Arrow") || key === "Home" || key === "End" || key === "Backspace") {
        return true;
      }
    }

    if (event.altKey && (key.startsWith("Arrow") || key === "Backspace" || key === "Delete")) {
      return true;
    }

    return false;
  }
}
