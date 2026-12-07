#!/usr/bin/env node

// Builds the desktop app for this platform, unsigned and without upload, and
// puts what can be installed where it is found: release-artifacts/local.
// Releases are built by release-build.mjs.

import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { extname, join, resolve } from "node:path";

const bundleDirectoryPath = join("src-tauri", "target", "release", "bundle");
const outputDirectoryPath = join("release-artifacts", "local");
const installerExtensions = new Set([".dmg", ".msi", ".exe", ".deb", ".rpm", ".AppImage"]);

// Installers of an earlier version must not be taken for this build's.
rmSync(bundleDirectoryPath, { force: true, recursive: true });

execFileSync("pnpm", ["exec", "tauri", "build", "--config", "src-tauri/tauri.conf.json"], {
  shell: process.platform === "win32",
  stdio: "inherit",
});

rmSync(outputDirectoryPath, { force: true, recursive: true });
mkdirSync(outputDirectoryPath, { recursive: true });

const installers = readdirSync(bundleDirectoryPath, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile() && installerExtensions.has(extname(entry.name)))
  // Not what is inside the macOS app bundle.
  .filter((entry) => !entry.parentPath.includes(".app"));

if (installers.length === 0) {
  throw new Error(`The build left no installer under ${bundleDirectoryPath}.`);
}

console.log("");
for (const installer of installers) {
  const target = join(outputDirectoryPath, installer.name);
  copyFileSync(join(installer.parentPath, installer.name), target);
  console.log(resolve(target));
}
