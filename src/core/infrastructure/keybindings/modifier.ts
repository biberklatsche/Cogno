import { OsType } from "@cogno/platform/os";

/** The order modifiers are shown in, the same on every platform. */
const MODIFIER_ORDER: Record<string, number> = { Ctrl: 1, Alt: 2, Shift: 3, Meta: 4 };

export const Modifier = {
  normalize: (modifier: string): string => {
    switch (modifier.toLowerCase()) {
      case "alt":
      case "opt":
      case "option":
        return "Alt";
      case "meta":
      case "super":
      case "win":
      case "windows":
      case "cmd":
      case "command":
        return "Meta";
      case "ctrl":
      case "control":
        return "Ctrl";
      case "shift":
        return "Shift";
    }
    return modifier;
  },

  normalizeView: (modifiers: string[], os: OsType): string[] => {
    const normalized = Modifier.normalizeAll(modifiers);
    normalized.sort((a, b) => {
      const orderA = MODIFIER_ORDER[a] || 999;
      const orderB = MODIFIER_ORDER[b] || 999;
      return orderA - orderB;
    });
    return normalized.map((modifier) => {
      switch (os) {
        case "macos":
          return modifier
            .replace("Meta", "⌘")
            .replace("Ctrl", "⌃")
            .replace("Shift", "⇧")
            .replace("Alt", "⌥");
        case "windows":
          return modifier.replace("Meta", "Win");
        case "linux":
          return modifier.replace("Meta", "Super");
        default:
          return modifier;
      }
    });
  },

  normalizeAll: (modifiers: string[]): string[] => {
    return modifiers.map((m) => Modifier.normalize(m)).sort();
  },

  transform: (keyEvent: KeyboardEvent): string[] => {
    // AltGr types a character (µ, @, ń) and reports Ctrl and Alt with it on
    // Windows: that is no Ctrl+Alt shortcut, or the character never arrives.
    const altGraph = keyEvent.getModifierState?.("AltGraph") === true;
    const held: Record<string, boolean> = {
      Alt: keyEvent.altKey,
      Meta: keyEvent.metaKey,
      Ctrl: keyEvent.ctrlKey,
      Shift: keyEvent.shiftKey,
    };
    if (altGraph && held["Ctrl"] && held["Alt"]) {
      held["Ctrl"] = held["Alt"] = false;
    }
    return Object.keys(held)
      .filter((name) => held[name])
      .sort();
  },
};
