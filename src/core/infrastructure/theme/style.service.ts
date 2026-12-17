import { DestroyRef, Injectable } from "@angular/core";
import { takeUntilDestroyed } from "@angular/core/rxjs-interop";
import { ConfigService } from "@cogno/core/infrastructure/config/config.service";
import { semanticColorNames } from "@cogno/core/infrastructure/config/models/color-config";
import { Config, hasBackgroundImage } from "@cogno/core/infrastructure/config/models/config";
import {
  terminalColorConfigKey,
  terminalColorCssVariable,
  terminalColorNames,
  themeColorCssValue,
} from "@cogno/core/infrastructure/config/models/shared";
import { Fs } from "@cogno/platform/fs";
import { Logger } from "@cogno/platform/logger";
import { Paths } from "@cogno/platform/path";
import { Color } from "@cogno/shared/support";

/**
 * How much of `terminal.inactive_overlay_opacity` a pane without the keyboard
 * takes. Black over a light background shows far more than over a dark one,
 * so the share falls with the background's brightness: all of it up to 30 %,
 * an eighth from 90 % on, and no step in between.
 */
function paneDimmingShare(brightness: number): number {
  const lightness = Math.min(1, Math.max(0, (brightness - 0.3) / 0.6));
  return 1 - 0.875 * lightness;
}
/** What lies behind the panes is dimmed this many times as much, so such a pane still stands out from it. */
const BACKGROUND_DIMMING = 2;
/**
 * The most a background image is dimmed between the panes. A pane takes the
 * dimming off the image again by brightening it, and beyond this the image
 * would come back in steps of colour, or not at all.
 */
const MAX_IMAGE_DIMMING = 0.6;

@Injectable({
  providedIn: "root",
})
export class StyleService {
  constructor(
    configService: ConfigService,
    destroyRef: DestroyRef,
    private readonly paths: Paths,
    private readonly fs: Fs,
  ) {
    Logger.info("StyleService constructor");
    configService.config$
      .pipe(takeUntilDestroyed(destroyRef))
      .subscribe((config) => void this.apply(config));
  }

  /**
   * Sets the theme's CSS variables from a config. Every load does it; the
   * welcome screen of the first start does it for the theme the user tries,
   * before any config is loaded.
   */
  async apply(config: Config): Promise<void> {
    Logger.info("Set Css-Variables...");
    const isLightTheme = Color.isLight(`#${config.color?.background}`);
    const backgroundFactor = this.getBackgroundFactor(config, isLightTheme);
    const shadowFactor = this.getShadowFactor(isLightTheme);
    // Both are present after every load: ConfigMapper merges the defaults under
    // the user file and replaces invalid values with them.
    const menuOpacity = config.menu?.opacity as number;
    const menuOpacity2 = menuOpacity === 100 ? 100 : menuOpacity / 2;
    const dimming = (config.terminal?.inactive_overlay_opacity as number) / 100;
    const inactiveOpacity =
      dimming * paneDimmingShare(Color.getBrightness(`#${config.color?.background}`));
    const appBackgroundDimming = Math.min(
      hasBackgroundImage(config) ? MAX_IMAGE_DIMMING : 1,
      inactiveOpacity * BACKGROUND_DIMMING,
    );

    document.documentElement.style.setProperty(
      "--theme-lighten-color",
      isLightTheme ? "black" : "white",
    );
    document.documentElement.style.setProperty(
      "--theme-darken-color",
      isLightTheme ? "white" : "black",
    );
    document.documentElement.style.setProperty(
      "--background-mix-unit",
      `${(Math.abs(backgroundFactor) / 255) * 100}%`,
    );
    document.documentElement.style.setProperty(
      "--shadow-mix-unit",
      `${(shadowFactor / 255) * 100}%`,
    );
    document.documentElement.style.setProperty("--menu-opacity-ct", `${menuOpacity}%`);
    document.documentElement.style.setProperty("--menu-opacity-ct2", `${menuOpacity2}%`);

    document.documentElement.style.setProperty(
      "--background-color",
      `#${config.color?.background}`,
    );
    document.documentElement.style.setProperty(
      "--foreground-color",
      `#${config.color?.foreground}`,
    );
    document.documentElement.style.setProperty("--highlight-color", `#${config.color?.highlight}`);
    // The background as a color to write in: without the alpha it may carry, so the text shows.
    document.documentElement.style.setProperty(
      "--color-background",
      "rgb(from var(--background-color) r g b / 1)",
    );
    // What a state means: `--color-error`, `--color-warning`, ... Each follows the
    // terminal color it names, or is one of its own.
    for (const meaning of semanticColorNames) {
      document.documentElement.style.setProperty(
        `--color-${meaning}`,
        themeColorCssValue(config.color?.[meaning] as string),
      );
    }
    // One variable per ANSI color (`--color-red`, `--color-bright-red`, ...); the
    // prompt segments reference them by name.
    const colors: Record<string, string | undefined> = config.color ?? {};
    for (const name of terminalColorNames) {
      document.documentElement.style.setProperty(
        terminalColorCssVariable(name),
        `#${colors[terminalColorConfigKey(name)]}`,
      );
    }
    // Grey sits between the theme's own colors, so the background-colored letter
    // of a grey workspace badge reads in light and dark themes alike.
    document.documentElement.style.setProperty(
      "--color-grey",
      "color-mix(in srgb, var(--foreground-color) 65%, var(--background-color))",
    );
    document.documentElement.style.setProperty("--cursor-color", `#${config.cursor?.color}`);
    const shadow1 =
      "color-mix(in srgb, var(--theme-darken-color) calc(var(--shadow-mix-unit) * var(--mix-step-1)), var(--background-color))";
    const shadow2 =
      "color-mix(in srgb, var(--theme-darken-color) calc(var(--shadow-mix-unit) * var(--mix-step-2)), var(--background-color))";
    const shadow3 =
      "color-mix(in srgb, var(--theme-darken-color) calc(var(--shadow-mix-unit) * var(--mix-step-3)), var(--background-color))";
    document.documentElement.style.setProperty(
      "--shadow1",
      `0 1px 1px 0 ${shadow3}, 0 2px 1px -1px ${shadow1}, 0 1px 3px 0 ${shadow2}`,
    );
    document.documentElement.style.setProperty(
      "--shadow2",
      `0 2px 2px 0 ${shadow3}, 0 3px 1px -2px ${shadow1}, 0 1px 5px 0 ${shadow2}`,
    );
    document.documentElement.style.setProperty(
      "--shadow3",
      `0 3px 4px 0 ${shadow3}, 0 3px 3px -2px ${shadow1}, 0 1px 8px 0 ${shadow2}`,
    );
    document.documentElement.style.setProperty("--font-size", `${config.font?.size}px`);
    document.documentElement.style.setProperty("--font-weight", `${config.font?.weight}`);
    document.documentElement.style.setProperty("--font-family", `${config.font?.family}`);
    document.documentElement.style.setProperty("--app-font-family", `${config.font?.app?.family}`);
    document.documentElement.style.setProperty("--app-font-size", `${config.font?.app?.size}px`);
    document.documentElement.style.setProperty(
      "--padding-xterm",
      `${config.padding?.top}rem ${config.padding?.right}rem ${config.padding?.bottom}rem ${config.padding?.left}rem`,
    );
    document.documentElement.style.setProperty("--inactive-overlay-opacity", `${inactiveOpacity}`);
    document.documentElement.style.setProperty(
      "--app-background-dimming",
      `${appBackgroundDimming}`,
    );
    const image = config.background_image;
    if (image?.path) {
      const resolvedBackgroundImagePath = await this.resolveBackgroundImagePath(image.path);
      const url = this.fs.convertFileSrc(resolvedBackgroundImagePath);
      const color = `#${config.color?.background}${Color.getHexOpacity(image.opacity)}`;

      // separate variables, no shorthand "fixed" tokens in the CSS variable
      document.body.style.setProperty("--background-image", `url("${url}")`);
      document.body.style.setProperty(
        "--background-gradient",
        `linear-gradient(to bottom, ${color}, ${color})`,
      );
      document.body.style.setProperty("--background-blur", `${image.blur}px`);

      // set switch -> activates the ::before
      document.body.classList.add("has-background");
    } else {
      // back to default
      document.body.classList.remove("has-background");
      document.body.style.removeProperty("--background-image");
      document.body.style.removeProperty("--background-gradient");
      document.body.style.removeProperty("--background-blur");
    }
  }

  private async resolveBackgroundImagePath(backgroundImagePath: string): Promise<string> {
    if (!backgroundImagePath.startsWith("~/")) {
      return backgroundImagePath;
    }

    const homeDirectoryPath = await this.paths.homeDir();
    const normalizedHomeDirectoryPath = homeDirectoryPath.endsWith("/")
      ? homeDirectoryPath.slice(0, -1)
      : homeDirectoryPath;
    const relativePathWithoutTilde = backgroundImagePath.slice(2);
    return `${normalizedHomeDirectoryPath}/${relativePathWithoutTilde}`;
  }

  private getShadowFactor(isLightTheme: boolean): number {
    if (isLightTheme) {
      return 1;
    }
    return 0.5;
  }

  private getBackgroundFactor(config: Config, isLightTheme: boolean) {
    const brightness = Color.getBrightness(`#${config.color?.background}`);
    const factor = 1.8 - brightness;
    return isLightTheme ? -factor : factor;
  }
}
