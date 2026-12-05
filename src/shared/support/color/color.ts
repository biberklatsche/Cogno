import { TinyColor } from "@ctrl/tinycolor";

const COLOR_NAMES = ["red", "green", "yellow", "blue", "magenta", "cyan", "grey"] as const;

export type ColorName = (typeof COLOR_NAMES)[number];

/** The colour something from outside names - another Cogno - if this one knows it. */
export function knownColorName(said: string | null | undefined): ColorName | undefined {
  return COLOR_NAMES.find((name) => name === said);
}

export const Color = {
  getHexOpacity(opacity: number | undefined | null): string {
    let result = "";
    if (opacity || opacity === 0) {
      if (opacity > 100) {
        opacity = 100;
      }
      if (opacity < 0) {
        opacity = 0;
      }
      const decimalValue = Math.round((opacity * 255) / 100);
      if (opacity < 7) {
        result = `0${decimalValue.toString(16).toUpperCase()}`;
      } else {
        result = decimalValue.toString(16).toUpperCase();
      }
    }
    return result;
  },

  getBrightness(col: string): number {
    const c = new TinyColor(col);
    return c.getBrightness() / 255;
  },

  isLight(col: string): boolean {
    const c = new TinyColor(col);
    return c.isLight();
  },

  fromText(text: string): ColorName {
    const stringToIndex = (str: string, maxExclusive: number = 6): number => {
      let hash = 0;
      for (let i = 0; i < str.length; i++) {
        hash = (hash << 5) - hash + str.charCodeAt(i);
        hash |= 0; // in 32-bit integer verwandeln
      }
      const positiveHash = hash >>> 0; // unsigned machen
      return positiveHash % maxExclusive;
    };
    return COLOR_NAMES[stringToIndex(text)];
  },
};
