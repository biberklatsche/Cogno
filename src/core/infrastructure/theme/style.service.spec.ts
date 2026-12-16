import type { Config } from "@cogno/core/infrastructure/config/models/config";
import { Fs } from "@cogno/platform/fs";
import { Logger } from "@cogno/platform/logger";
import { Paths } from "@cogno/platform/path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConfigServiceMock } from "../../../__test__/mocks/config-service.mock";
import { getDestroyRef } from "../../../__test__/test-factory";
import { StyleService } from "./style.service";

vi.mock("@cogno/platform/logger", () => ({
  Logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

const homeDirSpy = vi.fn(async () => "/Users/tester");
const pathsStub = { homeDir: homeDirSpy } as unknown as Paths;

const fs = {
  exists: vi.fn(async () => false),
  readTextFile: vi.fn(async () => ""),
  writeTextFile: vi.fn(async () => undefined),
  mkdir: vi.fn(async () => undefined),
  readDir: vi.fn(async () => []),
  watchChanges$: vi.fn(),
  convertFileSrc: vi.fn((path: string) => `mock-url://${path}`),
} as unknown as Fs;

describe("StyleService", () => {
  let _styleService: StyleService;
  let configService: ConfigServiceMock;
  const destroyRef = getDestroyRef();

  const baseConfig = {
    color: {
      background: "1e1e1e",
      foreground: "cccccc",
      highlight: "007acc",
      black: "000000",
      red: "cd3131",
      green: "0dbc79",
      yellow: "e5e510",
      blue: "2472c8",
      magenta: "bc3fbc",
      cyan: "11a8cd",
      white: "e5e5e5",
      bright_white: "ffffff",
    },
    font: {
      size: 14,
      family: "Fira Code",
      weight: "normal",
      app: {
        family: "Inter",
        size: 13,
      },
    },
    cursor: {
      color: "ffffff",
      width: 2,
      blink: true,
      style: "bar",
    },
    padding: {
      top: 1,
      right: 1,
      bottom: 1,
      left: 1,
    },
    menu: {
      opacity: 100,
    },
  } satisfies Config;

  beforeEach(() => {
    vi.clearAllMocks();
    configService = new ConfigServiceMock();
    vi.spyOn(document.documentElement.style, "setProperty");
    vi.spyOn(document.body.style, "setProperty");
    vi.spyOn(document.body.style, "removeProperty");
    vi.spyOn(document.body.classList, "add");
    vi.spyOn(document.body.classList, "remove");
  });

  const waitForAsyncEffects = async (): Promise<void> => {
    await Promise.resolve();
    await Promise.resolve();
  };

  it("should initialize and subscribe to config changes", () => {
    _styleService = new StyleService(configService, destroyRef, pathsStub, fs);
    configService.setConfig(baseConfig);

    expect(Logger.info).toHaveBeenCalledWith("StyleService constructor");
    expect(document.documentElement.style.setProperty).toHaveBeenCalled();
  });

  describe("CSS Variables", () => {
    it("should set basic color variables", () => {
      _styleService = new StyleService(configService, destroyRef, pathsStub, fs);
      configService.setConfig(baseConfig);

      expect(document.documentElement.style.setProperty).toHaveBeenCalledWith(
        "--background-color",
        "#1e1e1e",
      );
      expect(document.documentElement.style.setProperty).toHaveBeenCalledWith(
        "--foreground-color",
        "#cccccc",
      );
      expect(document.documentElement.style.setProperty).toHaveBeenCalledWith(
        "--highlight-color",
        "#007acc",
      );
    });

    it("lets a colour that says what a state means follow the terminal colour it names", () => {
      _styleService = new StyleService(configService, destroyRef, pathsStub, fs);
      configService.setConfig({
        ...baseConfig,
        color: { ...baseConfig.color, error: "red", warning: "ff8800" },
      });

      expect(document.documentElement.style.setProperty).toHaveBeenCalledWith(
        "--color-error",
        "var(--color-red)",
      );
      expect(document.documentElement.style.setProperty).toHaveBeenCalledWith(
        "--color-warning",
        "#ff8800",
      );
    });

    it("dims a background of middle brightness in between, without a step", () => {
      _styleService = new StyleService(configService, destroyRef, pathsStub, fs);
      // Brightness 0.6: half the way from 30 % to 90 %, so 1 - 0.875 / 2 of the setting.
      configService.setConfig({
        ...baseConfig,
        color: { ...baseConfig.color, background: "999999" },
        terminal: { inactive_overlay_opacity: 40 },
      });
      expect(document.documentElement.style.setProperty).toHaveBeenCalledWith(
        "--inactive-overlay-opacity",
        `${0.4 * (1 - 0.875 / 2)}`,
      );
    });

    it("dims what lies behind the panes twice as much as a pane without the keyboard, and a light theme more gently", () => {
      _styleService = new StyleService(configService, destroyRef, pathsStub, fs);
      const terminal = { inactive_overlay_opacity: 40 };
      configService.setConfig({ ...baseConfig, terminal });
      expect(document.documentElement.style.setProperty).toHaveBeenCalledWith(
        "--inactive-overlay-opacity",
        "0.4",
      );
      expect(document.documentElement.style.setProperty).toHaveBeenCalledWith(
        "--app-background-dimming",
        "0.8",
      );

      configService.setConfig({
        ...baseConfig,
        terminal,
        color: { ...baseConfig.color, background: "f5f1e8" },
      });
      expect(document.documentElement.style.setProperty).toHaveBeenCalledWith(
        "--inactive-overlay-opacity",
        "0.05",
      );
      expect(document.documentElement.style.setProperty).toHaveBeenCalledWith(
        "--app-background-dimming",
        "0.1",
      );
    });

    it("should handle light theme background factor", () => {
      const lightConfig = {
        ...baseConfig,
        color: { ...baseConfig.color, background: "ffffff" },
      };
      _styleService = new StyleService(configService, destroyRef, pathsStub, fs);
      configService.setConfig(lightConfig);

      expect(document.documentElement.style.setProperty).toHaveBeenCalledWith(
        "--background-color",
        "#ffffff",
      );
    });

    it("offers the background as a color to write in, without its alpha", () => {
      _styleService = new StyleService(configService, destroyRef, pathsStub, fs);
      configService.setConfig(baseConfig);

      expect(document.documentElement.style.setProperty).toHaveBeenCalledWith(
        "--color-background",
        "rgb(from var(--background-color) r g b / 1)",
      );
    });

    it("should set font variables correctly", () => {
      _styleService = new StyleService(configService, destroyRef, pathsStub, fs);
      configService.setConfig(baseConfig);

      expect(document.documentElement.style.setProperty).toHaveBeenCalledWith(
        "--font-size",
        "14px",
      );
      expect(document.documentElement.style.setProperty).toHaveBeenCalledWith(
        "--font-family",
        baseConfig.font.family,
      );
    });

    it("should set padding variables correctly", () => {
      _styleService = new StyleService(configService, destroyRef, pathsStub, fs);
      configService.setConfig(baseConfig);

      expect(document.documentElement.style.setProperty).toHaveBeenCalledWith(
        "--padding-xterm",
        "1rem 1rem 1rem 1rem",
      );
    });
  });

  describe("Menu Opacity", () => {
    it("should calculate opacity for menu", () => {
      const configWithOpacity = {
        ...baseConfig,
        menu: { opacity: 50 },
      };
      _styleService = new StyleService(configService, destroyRef, pathsStub, fs);
      configService.setConfig(configWithOpacity);

      expect(document.documentElement.style.setProperty).toHaveBeenCalledWith(
        "--menu-opacity-ct",
        "50%",
      );
      expect(document.documentElement.style.setProperty).toHaveBeenCalledWith(
        "--menu-opacity-ct2",
        "25%",
      );
    });

    it("should handle 100% opacity special case", () => {
      const configWithFullOpacity = {
        ...baseConfig,
        menu: { opacity: 100 },
      };
      _styleService = new StyleService(configService, destroyRef, pathsStub, fs);
      configService.setConfig(configWithFullOpacity);

      expect(document.documentElement.style.setProperty).toHaveBeenCalledWith(
        "--menu-opacity-ct",
        "100%",
      );
      expect(document.documentElement.style.setProperty).toHaveBeenCalledWith(
        "--menu-opacity-ct2",
        "100%",
      );
    });
  });

  describe("Background Image", () => {
    it("should set background image properties when path is provided", async () => {
      const configWithImage = {
        ...baseConfig,
        background_image: {
          path: "/path/to/image.png",
          opacity: 50,
          blur: 5,
        },
      };
      _styleService = new StyleService(configService, destroyRef, pathsStub, fs);
      configService.setConfig(configWithImage);
      await waitForAsyncEffects();

      expect(fs.convertFileSrc).toHaveBeenCalledWith("/path/to/image.png");
      expect(document.body.style.setProperty).toHaveBeenCalledWith(
        "--background-image",
        'url("mock-url:///path/to/image.png")',
      );
      expect(document.body.style.setProperty).toHaveBeenCalledWith("--background-blur", "5px");
      expect(document.body.classList.add).toHaveBeenCalledWith("has-background");
    });

    it("dims a background image between the panes only as far as a pane can take off again", async () => {
      _styleService = new StyleService(configService, destroyRef, pathsStub, fs);
      configService.setConfig({
        ...baseConfig,
        terminal: { inactive_overlay_opacity: 80 },
        background_image: { path: "/path/to/image.png", opacity: 50, blur: 0 },
      });
      await waitForAsyncEffects();

      expect(document.documentElement.style.setProperty).toHaveBeenCalledWith(
        "--inactive-overlay-opacity",
        "0.8",
      );
      expect(document.documentElement.style.setProperty).toHaveBeenCalledWith(
        "--app-background-dimming",
        "0.6",
      );
    });

    it("should resolve ~/ paths for background images", async () => {
      const configWithTildePath = {
        ...baseConfig,
        background_image: {
          path: "~/.cogno-dev/background-image.png",
          opacity: 50,
          blur: 0,
        },
      };
      _styleService = new StyleService(configService, destroyRef, pathsStub, fs);
      configService.setConfig(configWithTildePath);
      await waitForAsyncEffects();

      expect(homeDirSpy).toHaveBeenCalled();
      expect(fs.convertFileSrc).toHaveBeenCalledWith(
        "/Users/tester/.cogno-dev/background-image.png",
      );
    });

    it("should remove background image properties when path is missing", async () => {
      _styleService = new StyleService(configService, destroyRef, pathsStub, fs);

      configService.setConfig({
        ...baseConfig,
        background_image: { path: "/some/path.png", opacity: 100, blur: 0 },
      });
      await waitForAsyncEffects();

      configService.setConfig({
        ...baseConfig,
        background_image: undefined,
      });
      await waitForAsyncEffects();

      expect(document.body.classList.remove).toHaveBeenCalledWith("has-background");
      expect(document.body.style.removeProperty).toHaveBeenCalledWith("--background-image");
      expect(document.body.style.removeProperty).toHaveBeenCalledWith("--background-gradient");
      expect(document.body.style.removeProperty).toHaveBeenCalledWith("--background-blur");
    });
  });

  describe("Edge Cases", () => {
    it("should handle zero opacity correctly", () => {
      const configZeroOpacity = { ...baseConfig, menu: { opacity: 0 } };
      _styleService = new StyleService(configService, destroyRef, pathsStub, fs);
      configService.setConfig(configZeroOpacity);

      expect(document.documentElement.style.setProperty).toHaveBeenCalledWith(
        "--menu-opacity-ct",
        "0%",
      );
    });
  });
});
