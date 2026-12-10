import { defaultSettings } from "./models/default-config-values";

const ansiColorNames = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
] as const;

type AnsiColorName = (typeof ansiColorNames)[number];

export const themeIds = ["cogno", "graphite", "moss", "ember", "paper", "fog"] as const;

/**
 * A look Cogno offers, chosen with `color.theme`: the terminal colours and the
 * accent, as hex without `#`. A theme is a set of defaults - what the user sets
 * himself stands above it.
 */
export interface Theme {
  readonly id: (typeof themeIds)[number];
  readonly name: string;
  readonly colors: Readonly<
    Record<"background" | "foreground" | "highlight" | AnsiColorName, string>
  >;
}

/**
 * The first one is Cogno's own look. Its colours are the default settings
 * themselves, so they are written down once, there.
 */
export const themes: ReadonlyArray<Theme> = [
  { id: "cogno", name: "Cogno", colors: defaultSettings.color },
  {
    id: "graphite",
    name: "Graphite",
    colors: {
      background: "16171a",
      foreground: "e4e4e7",
      highlight: "f2b84b",
      black: "3a3d44",
      red: "f0616d",
      green: "8fd17a",
      yellow: "f2b84b",
      blue: "6fa8f5",
      magenta: "c792ea",
      cyan: "5cc8c2",
      white: "d9d9de",
    },
  },
  {
    id: "moss",
    name: "Moss",
    colors: {
      background: "0f1a15",
      foreground: "e6efe6",
      highlight: "7ed69a",
      black: "2f463a",
      red: "f2716b",
      green: "7ed69a",
      yellow: "e6cf6a",
      blue: "6cb6e8",
      magenta: "d58ad0",
      cyan: "5ad1b8",
      white: "dfe8df",
    },
  },
  {
    id: "ember",
    name: "Ember",
    colors: {
      background: "1d1412",
      foreground: "f5e9e2",
      highlight: "ff8f52",
      black: "4a342e",
      red: "ff5d62",
      green: "a3cf6b",
      yellow: "ffc857",
      blue: "6fb3e0",
      magenta: "e58ab8",
      cyan: "6fcfc0",
      white: "eadfd8",
    },
  },
  {
    id: "paper",
    name: "Paper",
    colors: {
      background: "f5f1e8",
      foreground: "2b2a27",
      highlight: "1d63c9",
      black: "3b3a36",
      red: "c4283c",
      green: "2f7d3b",
      yellow: "a86a00",
      blue: "1d63c9",
      magenta: "a03b9a",
      cyan: "0f7f86",
      white: "6f6b62",
    },
  },
  {
    id: "fog",
    name: "Fog",
    colors: {
      background: "eef1f5",
      foreground: "1a2430",
      highlight: "0a79b8",
      black: "2c3947",
      red: "c62f4a",
      green: "1f8457",
      yellow: "9c6b00",
      blue: "0a79b8",
      magenta: "9a3fb0",
      cyan: "0b8090",
      white: "66727f",
    },
  },
];

export const defaultTheme = themes[0];

/** The theme of that id; Cogno's own look for an id there is none for. */
export function themeById(id: unknown): Theme {
  return themes.find((theme) => theme.id === id) ?? defaultTheme;
}

/**
 * The defaults a theme sets, keyed by dotted path: the colours, and the cursor,
 * selection and scrollbar colours, which match the accent and the background
 * only by their default values. The bright colours are the normal ones, as in
 * Cogno's own look.
 */
export function themeSettings(theme: Theme): Readonly<Record<string, string>> {
  const { background, foreground, highlight, black } = theme.colors;
  const settings: Record<string, string> = {
    "color.background": background,
    "color.foreground": foreground,
    "color.highlight": highlight,
    "cursor.color": `${highlight}cc`,
    "cursor.accent_color": `${highlight}66`,
    "selection.background_color": `${highlight}cc`,
    "selection.inactive_background_color": `${highlight}66`,
    "scrollbar.overview_ruler_border_color": `${background}00`,
    "scrollbar.slider_color": `${black}66`,
    "scrollbar.slider_hover_color": black,
    "scrollbar.slider_active_color": black,
  };
  for (const name of ansiColorNames) {
    settings[`color.${name}`] = theme.colors[name];
    settings[`color.bright_${name}`] = theme.colors[name];
  }
  return settings;
}
