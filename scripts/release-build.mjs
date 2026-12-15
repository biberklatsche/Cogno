#!/usr/bin/env node

import { execFileSync } from "node:child_process";
import { createHash, createHmac } from "node:crypto";
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { request as createHttpRequest } from "node:http";
import { request as createHttpsRequest } from "node:https";
import { homedir, tmpdir } from "node:os";
import { basename, extname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL, URL } from "node:url";

const artifactRootDirectoryPath = "release-artifacts";
const packageJsonPath = "package.json";
const releaseSettingsFilePath = join(homedir(), ".cogno-secrets", "release.settings.json");
const tauriBundleDirectoryPath = join("src-tauri", "target", "release", "bundle");
const tauriCargoTomlPath = "src-tauri/Cargo.toml";
const tauriConfigPath = "src-tauri/tauri.conf.json";
const supportedChannels = ["dev", "release"];
const supportedPlatforms = {
  darwin: "macos",
  linux: "linux",
  win32: "windows",
};
const defaultRequiredPlatforms = ["macos", "windows", "linux"];

/** Where the version stands; an outdated lock file would change during the build. */
const versionPlaces = [
  { path: packageJsonPath, pattern: /^ {2}"version": "([^"]+)"/mu },
  { path: tauriConfigPath, pattern: /^ {2}"version": "([^"]+)"/mu },
  { path: tauriCargoTomlPath, pattern: /^version = "([^"]+)"$/mu },
  { path: "src-tauri/crates/cogno-host/Cargo.toml", pattern: /^version = "([^"]+)"$/mu },
  { path: "src-tauri/Cargo.lock", pattern: /^name = "cogno"\nversion = "([^"]+)"$/mu },
  { path: "src-tauri/Cargo.lock", pattern: /^name = "cogno-host"\nversion = "([^"]+)"$/mu },
];

// Run as a command; `pnpm release` (release.mjs) only imports what it needs.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}

async function main() {
  const parsedArguments = parseCommandLineArguments(process.argv.slice(2));

  if (parsedArguments.help) {
    printHelp();
    return;
  }

  const currentPlatformName = resolveCurrentPlatformName();
  const releaseChannel = parsedArguments.channel ?? "release";

  validateChannel(releaseChannel);
  validateCommandLineArguments(parsedArguments);

  if (!parsedArguments.allowDirtyWorkingTree) {
    assertWorkingTreeIsClean();
  }

  const projectVersion = resolveValidatedProjectVersion();
  const releaseTag =
    parsedArguments.tag ??
    (parsedArguments.testBuild ? createTestBuildTag(projectVersion) : resolveHeadTag());
  const releaseVersion = parsedArguments.testBuild
    ? projectVersion
    : normalizeTagToVersion(releaseTag);

  if (!parsedArguments.testBuild) {
    validateVersionConsistency(releaseVersion, projectVersion);
  }

  const releaseSettings = loadReleaseSettings({
    releaseChannel,
  });

  if (parsedArguments.finalize) {
    const finalizedReleaseDirectoryPath = await finalizeRelease({
      releaseChannel,
      releaseSettings,
      releaseTag,
      releaseVersion,
    });

    printFinalizeSummary({
      finalizedReleaseDirectoryPath,
      releaseChannel,
      releaseTag,
      releaseVersion,
    });

    return;
  }

  const releaseOutputDirectoryPath = join(
    artifactRootDirectoryPath,
    "staged",
    releaseTag,
    currentPlatformName,
  );

  recreateDirectory(releaseOutputDirectoryPath);

  if (!parsedArguments.skipBuild) {
    if (currentPlatformName === "windows") {
      // The ConPTY that goes into the installer: no release ships a version
      // reported vulnerable, and a newer one is said (scripts/conpty.mjs).
      runCommand("node", [join("scripts", "conpty.mjs"), "audit"]);
    }
    runBuild({
      currentPlatformName,
      releaseChannel,
      releaseSettings,
      releaseTag,
      releaseVersion,
    });
  }

  const collectedArtifacts = collectArtifacts({
    currentPlatformName,
    releaseOutputDirectoryPath,
    releaseVersion,
  });

  if (collectedArtifacts.length === 0) {
    throw new Error(`No artifacts found for platform "${currentPlatformName}".`);
  }

  const manifest = createManifest({
    collectedArtifacts,
    currentPlatformName,
    releaseChannel,
    releaseTag,
    releaseVersion,
  });
  const manifestPath = join(releaseOutputDirectoryPath, "manifest.json");

  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  const shouldSkipUpload = parsedArguments.skipUpload || parsedArguments.testBuild;

  if (!shouldSkipUpload) {
    await uploadStagedArtifacts({
      releaseChannel,
      releaseOutputDirectoryPath,
      releaseSettings,
      releaseTag,
      currentPlatformName,
    });
  }

  printBuildSummary({
    collectedArtifacts,
    currentPlatformName,
    manifestPath,
    releaseChannel,
    releaseOutputDirectoryPath,
    releaseTag,
    shouldSkipUpload,
  });
}

function parseCommandLineArguments(commandLineArguments) {
  const parsedArguments = {
    allowDirtyWorkingTree: false,
    finalize: false,
    help: false,
    skipBuild: false,
    skipUpload: false,
    testBuild: false,
  };

  for (
    let currentArgumentIndex = 0;
    currentArgumentIndex < commandLineArguments.length;
    currentArgumentIndex += 1
  ) {
    const currentArgument = commandLineArguments[currentArgumentIndex];
    const nextArgument = commandLineArguments[currentArgumentIndex + 1];

    switch (currentArgument) {
      case "--":
        break;
      case "--help":
      case "-h":
        parsedArguments.help = true;
        break;
      case "--tag":
        parsedArguments.tag = requireArgumentValue(currentArgument, nextArgument);
        currentArgumentIndex += 1;
        break;
      case "--channel":
        parsedArguments.channel = requireArgumentValue(currentArgument, nextArgument);
        currentArgumentIndex += 1;
        break;
      case "--skip-build":
        parsedArguments.skipBuild = true;
        break;
      case "--skip-upload":
        parsedArguments.skipUpload = true;
        break;
      case "--test":
        parsedArguments.testBuild = true;
        break;
      case "--allow-dirty":
        parsedArguments.allowDirtyWorkingTree = true;
        break;
      case "--finalize":
        parsedArguments.finalize = true;
        break;
      default:
        throw new Error(`Unknown argument "${currentArgument}". Use --help for usage information.`);
    }
  }

  return parsedArguments;
}

function validateCommandLineArguments(parsedArguments) {
  if (parsedArguments.testBuild && parsedArguments.tag !== undefined) {
    throw new Error('The arguments "--test" and "--tag" cannot be combined.');
  }

  if (parsedArguments.finalize && parsedArguments.testBuild) {
    throw new Error('The arguments "--finalize" and "--test" cannot be combined.');
  }

  if (parsedArguments.finalize && parsedArguments.skipBuild) {
    throw new Error('The arguments "--finalize" and "--skip-build" cannot be combined.');
  }
}

function printHelp() {
  console.log("Local release builder for Cogno");
  console.log("");
  console.log("A release needs only `pnpm release`; it runs the steps below.");
  console.log("");
  console.log("Build current platform:");
  console.log("  pnpm run release:build -- --channel release");
  console.log("");
  console.log("Finalize after all three platforms are built:");
  console.log("  pnpm run release:build -- --channel release --finalize");
  console.log("");
  console.log("Local test without tag:");
  console.log("  pnpm run release:build -- --test");
  console.log("");
  console.log("Options:");
  console.log("  --tag <tag>         Build or finalize metadata for a specific Git tag.");
  console.log("  --test              Local test build without Git tag and without upload.");
  console.log("  --channel <value>   dev | release (default: release)");
  console.log("  --skip-build        Reuse existing bundle output.");
  console.log("  --skip-upload       Build only, do not upload.");
  console.log("  --finalize          Publish latest metadata.");
  console.log("  --allow-dirty       Allow a dirty working tree.");
  console.log("  --help              Show this help.");
  console.log("");
  console.log("Config file:");
  console.log(`  ${releaseSettingsFilePath}`);
  console.log("");
  console.log("Code signing:");
  console.log("  macOS    apple.signingIdentity, plus apple.appleId/appleIdPassword/teamId to notarize");
  console.log("  Windows  windows.certificateThumbprint (+ timestampUrl, digestAlgorithm)");
  console.log("           or windows.signCommand (string or {cmd, args}, %1 = file to sign)");
}

function printBuildSummary({
  collectedArtifacts,
  currentPlatformName,
  manifestPath,
  releaseChannel,
  releaseOutputDirectoryPath,
  releaseTag,
  shouldSkipUpload,
}) {
  console.log("");
  console.log("Release build completed.");
  console.log(`Tag: ${releaseTag}`);
  console.log(`Channel: ${releaseChannel}`);
  console.log(`Platform: ${currentPlatformName}`);
  console.log(`Artifacts: ${collectedArtifacts.length}`);
  console.log(`Upload skipped: ${shouldSkipUpload ? "yes" : "no"}`);
  console.log(`Output directory: ${resolve(releaseOutputDirectoryPath)}`);
  console.log(`Manifest: ${resolve(manifestPath)}`);
}

function printFinalizeSummary({
  finalizedReleaseDirectoryPath,
  releaseChannel,
  releaseTag,
  releaseVersion,
}) {
  console.log("");
  console.log("Release finalization completed.");
  console.log(`Tag: ${releaseTag}`);
  console.log(`Version: ${releaseVersion}`);
  console.log(`Channel: ${releaseChannel}`);
  console.log(`Output directory: ${resolve(finalizedReleaseDirectoryPath)}`);
}

function requireArgumentValue(argumentName, argumentValue) {
  if (argumentValue === undefined || argumentValue.startsWith("--")) {
    throw new Error(`Missing value for argument "${argumentName}".`);
  }

  return argumentValue;
}

export function validateChannel(releaseChannel) {
  if (!supportedChannels.includes(releaseChannel)) {
    throw new Error(
      `Unsupported channel "${releaseChannel}". Supported channels: ${supportedChannels.join(", ")}.`,
    );
  }
}

export function resolveCurrentPlatformName() {
  const currentPlatformName = supportedPlatforms[process.platform];

  if (currentPlatformName === undefined) {
    throw new Error(`Unsupported platform "${process.platform}".`);
  }

  return currentPlatformName;
}

function assertWorkingTreeIsClean() {
  const gitStatusOutput = runCommandAndCollectOutput("git", ["status", "--porcelain"]);

  if (gitStatusOutput.trim().length > 0) {
    throw new Error("Working tree is dirty. Commit or stash changes, or use --allow-dirty.");
  }
}

function resolveHeadTag() {
  const tagsAtHeadOutput = runCommandAndCollectOutput("git", ["tag", "--points-at", "HEAD"]);
  const tagsAtHead = tagsAtHeadOutput
    .split("\n")
    .map((currentTag) => currentTag.trim())
    .filter(Boolean);

  if (tagsAtHead.length === 0) {
    throw new Error("HEAD is not tagged. Use --tag <tag> or check out a tagged commit.");
  }

  return tagsAtHead.sort()[0];
}

export function resolveHeadCommit() {
  return runCommandAndCollectOutput("git", ["rev-parse", "HEAD"]);
}

function normalizeTagToVersion(releaseTag) {
  return releaseTag.startsWith("v") ? releaseTag.slice(1) : releaseTag;
}

function createTestBuildTag(projectVersion) {
  return `test-v${projectVersion}`;
}

export function loadReleaseSettings({ releaseChannel }) {
  const settingsFilePath = releaseSettingsFilePath;
  const parsedSettings =
    existsSync(settingsFilePath) && statSync(settingsFilePath).isFile()
      ? parseReleaseSettingsFile(settingsFilePath)
      : {};
  const releaseChannelSettings = parsedSettings.channels?.[releaseChannel] ?? {};

  return {
    channels: parsedSettings.channels ?? {},
    apple: {
      appleId: parsedSettings.apple?.appleId,
      appleIdPassword: parsedSettings.apple?.appleIdPassword,
      signingIdentity: parsedSettings.apple?.signingIdentity,
      teamId: parsedSettings.apple?.teamId,
    },
    storage: {
      accessKeyId: parsedSettings.storage?.accessKeyId,
      basePath: parsedSettings.storage?.basePath ?? "cogno",
      bucketName: parsedSettings.storage?.bucketName,
      endpoint: parsedSettings.storage?.endpoint,
      forcePathStyle: coerceBooleanValue(parsedSettings.storage?.forcePathStyle ?? true),
      publicBaseUrl: parsedSettings.storage?.publicBaseUrl,
      region: parsedSettings.storage?.region,
      secretAccessKey: parsedSettings.storage?.secretAccessKey,
    },
    settingsFilePath,
    updater: {
      privateKeyPassword: parsedSettings.updater?.privateKeyPassword,
      privateKeyPath: parsedSettings.updater?.privateKeyPath,
    },
    windows: {
      certificateThumbprint: parsedSettings.windows?.certificateThumbprint,
      digestAlgorithm: parsedSettings.windows?.digestAlgorithm,
      signCommand: parsedSettings.windows?.signCommand,
      timestampUrl: parsedSettings.windows?.timestampUrl,
    },
    requiredPlatforms: normalizeRequiredPlatforms(
      releaseChannelSettings.requiredPlatforms ?? parsedSettings.requiredPlatforms,
    ),
  };
}

function parseReleaseSettingsFile(settingsFilePath) {
  try {
    return JSON.parse(readFileSync(settingsFilePath, "utf-8"));
  } catch (error) {
    throw new Error(
      `Could not parse release settings file "${settingsFilePath}": ${error.message}`,
    );
  }
}

function coerceBooleanValue(value) {
  if (typeof value === "boolean") {
    return value;
  }

  if (typeof value === "string") {
    const normalizedValue = value.trim().toLowerCase();

    if (["1", "true", "yes", "on"].includes(normalizedValue)) {
      return true;
    }

    if (["0", "false", "no", "off", ""].includes(normalizedValue)) {
      return false;
    }
  }

  return false;
}

function normalizeRequiredPlatforms(requiredPlatforms) {
  if (!Array.isArray(requiredPlatforms) || requiredPlatforms.length === 0) {
    return [...defaultRequiredPlatforms];
  }

  const normalizedPlatforms = [...new Set(requiredPlatforms.map(String))];

  for (const currentPlatformName of normalizedPlatforms) {
    if (!defaultRequiredPlatforms.includes(currentPlatformName)) {
      throw new Error(
        `Unsupported required platform "${currentPlatformName}" in release settings.`,
      );
    }
  }

  return normalizedPlatforms.sort();
}

function expandHomeDirectory(pathValue) {
  if (typeof pathValue !== "string" || pathValue.length === 0) {
    return pathValue;
  }

  if (pathValue === "~") {
    return homedir();
  }

  if (pathValue.startsWith("~/")) {
    return join(homedir(), pathValue.slice(2));
  }

  return pathValue;
}

export function resolveValidatedProjectVersion() {
  const discoveredVersions = versionPlaces.map(({ path, pattern }) => ({
    path,
    version: readFileSync(path, "utf-8").match(pattern)?.[1],
  }));
  const [{ version: projectVersion }] = discoveredVersions;

  if (discoveredVersions.some(({ version }) => version === undefined || version !== projectVersion)) {
    throw new Error(
      `The version must be the same everywhere:\n${discoveredVersions
        .map(({ path, version }) => `  ${version ?? "none"}  ${path}`)
        .join("\n")}`,
    );
  }

  return projectVersion;
}

export function validateVersionConsistency(releaseVersion, projectVersion) {
  if (projectVersion !== releaseVersion) {
    throw new Error(
      `Version mismatch: tag resolves to "${releaseVersion}" but project files contain "${projectVersion}". Is the tag on the right commit?`,
    );
  }
}

function recreateDirectory(directoryPath) {
  rmSync(directoryPath, { force: true, recursive: true });
  mkdirSync(directoryPath, { recursive: true });
}

function runBuild({
  currentPlatformName,
  releaseChannel,
  releaseSettings,
  releaseTag,
  releaseVersion,
}) {
  console.log("");
  console.log(`Building ${releaseVersion} for ${currentPlatformName} from tag ${releaseTag}`);

  cleanBundleOutputDirectory();

  const buildConfig = createChannelBuildConfig(releaseChannel);
  const buildEnvironment = {
    ...process.env,
    ...createUpdaterSigningEnvironment(releaseSettings),
  };

  if (currentPlatformName === "macos") {
    buildMacosReleaseArtifacts({ buildConfig, buildEnvironment });
    return;
  }

  if (currentPlatformName === "windows") {
    runTauriBuild({
      buildConfig: createTauriWindowsBuildConfig(buildConfig, releaseSettings),
      buildEnvironment,
    });
    return;
  }

  runTauriBuild({ buildConfig, buildEnvironment });
}

/**
 * Windows code signing, from the release settings. Either a certificate in
 * the user's store, named by "windows.certificateThumbprint" (signtool signs
 * with it; the timestamp lets the signature outlive the certificate), or a
 * command of the user's own in "windows.signCommand", as for Azure Trusted
 * Signing: a string or {"cmd": "...", "args": [..., "%1"]}, where %1 is the
 * file to sign. An unsigned installer trips SmartScreen on every install, so
 * a release without either says so instead of passing quietly.
 */
function createTauriWindowsBuildConfig(tauriConfig, releaseSettings) {
  const { certificateThumbprint, digestAlgorithm, signCommand, timestampUrl } =
    releaseSettings.windows;
  const windowsBundleConfig = {
    ...(tauriConfig.bundle?.windows ?? {}),
  };

  if (signCommand !== undefined && signCommand !== null && signCommand !== "") {
    windowsBundleConfig.signCommand = signCommand;
  } else if (typeof certificateThumbprint === "string" && certificateThumbprint.length > 0) {
    windowsBundleConfig.certificateThumbprint = certificateThumbprint;
    windowsBundleConfig.digestAlgorithm = digestAlgorithm ?? "sha256";
    windowsBundleConfig.timestampUrl = timestampUrl ?? "http://timestamp.digicert.com";
  } else {
    console.log(
      `Skipping Windows code signing: neither "windows.certificateThumbprint" nor "windows.signCommand" is set in ${releaseSettings.settingsFilePath}. SmartScreen will warn on every install.`,
    );
  }

  return {
    ...tauriConfig,
    bundle: {
      ...tauriConfig.bundle,
      windows: windowsBundleConfig,
    },
  };
}

/**
 * The Tauri config for a release: updater artifacts are built and signed (only
 * here, so a plain `tauri build` needs no key), and the app asks the update
 * feed of the channel it was built for.
 */
function createChannelBuildConfig(releaseChannel) {
  const tauriConfig = JSON.parse(readFileSync(tauriConfigPath, "utf-8"));
  const updaterConfig = tauriConfig.plugins?.updater;

  if (!Array.isArray(updaterConfig?.endpoints) || updaterConfig.endpoints.length === 0) {
    throw new Error(`No updater endpoints in ${tauriConfigPath}.`);
  }

  return {
    ...tauriConfig,
    bundle: {
      ...tauriConfig.bundle,
      createUpdaterArtifacts: true,
    },
    plugins: {
      ...tauriConfig.plugins,
      updater: {
        ...updaterConfig,
        endpoints: updaterConfig.endpoints.map((endpoint) =>
          endpoint.replace("/update/release/", `/update/${releaseChannel}/`),
        ),
      },
    },
  };
}

/** Tauri signs every updater artifact with this key; the app checks it with the public key in its config. */
function createUpdaterSigningEnvironment(releaseSettings) {
  const { privateKeyPassword, privateKeyPath } = releaseSettings.updater;

  if (typeof privateKeyPath !== "string" || privateKeyPath.length === 0) {
    throw new Error(
      `Release builds sign their updates and need "updater.privateKeyPath" in ${releaseSettings.settingsFilePath}.`,
    );
  }

  const resolvedPrivateKeyPath = expandHomeDirectory(privateKeyPath);

  if (!existsSync(resolvedPrivateKeyPath)) {
    throw new Error(`Updater signing key not found: ${resolvedPrivateKeyPath}`);
  }

  return {
    TAURI_SIGNING_PRIVATE_KEY: readFileSync(resolvedPrivateKeyPath, "utf-8"),
    TAURI_SIGNING_PRIVATE_KEY_PASSWORD: privateKeyPassword ?? "",
  };
}

function runTauriBuild({ buildConfig, buildEnvironment, bundles }) {
  const temporaryConfigDirectoryPath = mkdtempSync(join(tmpdir(), "cogno-tauri-config-"));
  const temporaryConfigPath = join(temporaryConfigDirectoryPath, "tauri.build.json");

  try {
    writeFileSync(temporaryConfigPath, JSON.stringify(buildConfig, null, 2));

    runCommand(
      "pnpm",
      [
        "exec",
        "tauri",
        "build",
        ...(bundles === undefined ? [] : ["--bundles", bundles]),
        "--config",
        temporaryConfigPath,
      ],
      {
        environmentVariables: buildEnvironment,
      },
    );
  } finally {
    rmSync(temporaryConfigDirectoryPath, { force: true, recursive: true });
  }
}

function buildMacosReleaseArtifacts({ buildConfig, buildEnvironment }) {
  const dmgDirectoryPath = join(tauriBundleDirectoryPath, "dmg");

  console.log("");
  console.log("Building macOS app bundle and DMG");
  runTauriBuild({
    buildConfig: createTauriMacosBuildConfig(buildConfig),
    buildEnvironment: createMacosBuildEnvironment(buildEnvironment),
    bundles: "app,dmg",
  });

  const discoveredDmgPath = resolveNewestMatchingFilePath({
    directoryPath: dmgDirectoryPath,
    fileExtension: ".dmg",
  });

  if (discoveredDmgPath === undefined) {
    throw new Error(`No DMG artifact found in directory: ${dmgDirectoryPath}`);
  }

  console.log(`DMG created: ${discoveredDmgPath}`);

  const appleCredentials = resolveAppleCredentials();
  const appleSigningIdentity = resolveAppleSigningIdentity();

  if (appleCredentials === undefined || appleSigningIdentity === undefined) {
    console.log("Skipping notarization because Apple credentials or signing identity are missing.");
    return;
  }

  console.log("");
  console.log("Notarizing DMG");
  runCommand(
    "xcrun",
    [
      "notarytool",
      "submit",
      discoveredDmgPath,
      "--apple-id",
      appleCredentials.appleId,
      "--team-id",
      appleCredentials.teamId,
      "--password",
      appleCredentials.appleIdPassword,
      "--wait",
    ],
    { secret: appleCredentials.appleIdPassword },
  );

  console.log("Stapling notarization ticket");
  runCommand("xcrun", ["stapler", "staple", discoveredDmgPath]);
}

function createTauriMacosBuildConfig(tauriConfig) {
  const entitlementsPath = resolve("src-tauri", "entitlements.plist");
  const appleSigningIdentity = resolveAppleSigningIdentity();
  const macosBundleConfig = {
    ...(tauriConfig.bundle?.macOS ?? {}),
  };

  if (appleSigningIdentity !== undefined && appleSigningIdentity.length > 0) {
    macosBundleConfig.signingIdentity = appleSigningIdentity;
    macosBundleConfig.entitlements ??= entitlementsPath;
  }

  return {
    ...tauriConfig,
    bundle: {
      ...tauriConfig.bundle,
      macOS: macosBundleConfig,
    },
  };
}

function resolveAppleCredentials() {
  const appleSettings = loadReleaseSettings({ releaseChannel: "release" }).apple;

  if (
    appleSettings.appleId === undefined ||
    appleSettings.appleIdPassword === undefined ||
    appleSettings.teamId === undefined
  ) {
    return undefined;
  }

  return {
    appleId: appleSettings.appleId,
    appleIdPassword: appleSettings.appleIdPassword,
    teamId: appleSettings.teamId,
  };
}

function resolveAppleSigningIdentity() {
  const appleSettings = loadReleaseSettings({ releaseChannel: "release" }).apple;
  const appleSigningIdentity = appleSettings.signingIdentity;

  if (typeof appleSigningIdentity !== "string" || appleSigningIdentity.length === 0) {
    return undefined;
  }

  return appleSigningIdentity;
}

function createMacosBuildEnvironment(buildEnvironment) {
  const appleCredentials = resolveAppleCredentials();
  const appleSigningIdentity = resolveAppleSigningIdentity();
  const macosBuildEnvironment = {
    ...buildEnvironment,
  };

  if (appleCredentials !== undefined) {
    macosBuildEnvironment.APPLE_ID = appleCredentials.appleId;
    macosBuildEnvironment.APPLE_PASSWORD = appleCredentials.appleIdPassword;
    macosBuildEnvironment.APPLE_TEAM_ID = appleCredentials.teamId;
  }

  if (appleSigningIdentity !== undefined) {
    macosBuildEnvironment.COGNO_APPLE_SIGNING_IDENTITY = appleSigningIdentity;
  }

  return macosBuildEnvironment;
}

function resolveNewestMatchingFilePath({ directoryPath, fileExtension }) {
  if (!existsSync(directoryPath)) {
    return undefined;
  }

  const discoveredFilePaths = readdirSync(directoryPath)
    .filter((currentFileName) => currentFileName.endsWith(fileExtension))
    .map((currentFileName) => join(directoryPath, currentFileName));

  if (discoveredFilePaths.length === 0) {
    return undefined;
  }

  return discoveredFilePaths.sort((leftFilePath, rightFilePath) => {
    const leftModificationTimestamp = statSync(leftFilePath).mtimeMs;
    const rightModificationTimestamp = statSync(rightFilePath).mtimeMs;

    return rightModificationTimestamp - leftModificationTimestamp;
  })[0];
}

function cleanBundleOutputDirectory() {
  if (!existsSync(tauriBundleDirectoryPath)) {
    return;
  }

  rmSync(tauriBundleDirectoryPath, { force: true, recursive: true });
}

function collectArtifacts({ currentPlatformName, releaseOutputDirectoryPath, releaseVersion }) {
  const discoveredArtifactPaths = findBundleArtifacts({
    currentPlatformName,
    sourceBundleDirectoryPath: tauriBundleDirectoryPath,
  }).sort((leftArtifactPath, rightArtifactPath) =>
    leftArtifactPath.localeCompare(rightArtifactPath),
  );
  const collectedArtifacts = [];
  const copiedArtifactFileNames = new Set();

  for (const currentArtifactPath of discoveredArtifactPaths) {
    const currentArtifactKind = determineArtifactKind(currentArtifactPath);
    const currentArtifactExtension = determineTargetArtifactExtension(currentArtifactPath);
    const targetArtifactFileName = createTargetArtifactFileName({
      currentArtifactExtension,
      currentArtifactKind,
      currentPlatformName,
      releaseVersion,
    });

    if (copiedArtifactFileNames.has(targetArtifactFileName)) {
      continue;
    }

    const targetArtifactPath = join(releaseOutputDirectoryPath, targetArtifactFileName);

    if (currentArtifactKind === "app") {
      createMacosApplicationArchive(currentArtifactPath, targetArtifactPath);
    } else {
      copyArtifact(currentArtifactPath, targetArtifactPath);
    }

    copiedArtifactFileNames.add(targetArtifactFileName);

    const updaterTargets = resolveUpdaterTargets(currentPlatformName, currentArtifactKind);

    collectedArtifacts.push({
      fileName: targetArtifactFileName,
      kind: currentArtifactKind,
      path: targetArtifactPath,
      signature:
        updaterTargets.length > 0 ? readUpdaterSignature(currentArtifactPath) : undefined,
      sourcePath: currentArtifactPath,
      updaterTargets,
    });
  }

  assertCollectedArtifactsMatchVersion({
    collectedArtifacts,
    currentPlatformName,
    releaseVersion,
  });

  return collectedArtifacts.sort((leftArtifact, rightArtifact) =>
    leftArtifact.fileName.localeCompare(rightArtifact.fileName),
  );
}

function findBundleArtifacts({ currentPlatformName, sourceBundleDirectoryPath }) {
  if (!existsSync(sourceBundleDirectoryPath)) {
    throw new Error(`Bundle directory not found: ${sourceBundleDirectoryPath}`);
  }

  const discoveredPaths = [];

  collectFileSystemEntriesRecursively(sourceBundleDirectoryPath, discoveredPaths);

  return discoveredPaths.filter((currentEntryPath) => {
    const currentEntryStats = statSync(currentEntryPath);

    if (currentEntryStats.isDirectory()) {
      return currentPlatformName === "macos" && currentEntryPath.endsWith(".app");
    }

    if (currentPlatformName === "linux") {
      if (
        currentEntryPath.endsWith(".tar.gz") &&
        currentEntryPath.includes(`${join("bundle", "deb")}${sep}`)
      ) {
        // cargo-deb's exploded build directory (bundle/deb/<pkg>/{control,data}.tar.gz)
        // contains untagged intermediate tarballs, not release artifacts.
        return false;
      }

      return (
        currentEntryPath.endsWith(".AppImage") ||
        currentEntryPath.endsWith(".deb") ||
        currentEntryPath.endsWith(".rpm") ||
        currentEntryPath.endsWith(".tar.gz")
      );
    }

    if (currentPlatformName === "macos") {
      return currentEntryPath.endsWith(".dmg") || currentEntryPath.endsWith(".app.tar.gz");
    }

    if (currentPlatformName === "windows") {
      return currentEntryPath.endsWith(".exe") || currentEntryPath.endsWith(".msi");
    }

    return false;
  });
}

function collectFileSystemEntriesRecursively(currentDirectoryPath, discoveredPaths) {
  const childEntryNames = readdirSync(currentDirectoryPath);

  for (const currentChildEntryName of childEntryNames) {
    const currentChildEntryPath = join(currentDirectoryPath, currentChildEntryName);
    const currentChildEntryStats = statSync(currentChildEntryPath);

    discoveredPaths.push(currentChildEntryPath);

    if (currentChildEntryStats.isDirectory() && !currentChildEntryPath.endsWith(".app")) {
      collectFileSystemEntriesRecursively(currentChildEntryPath, discoveredPaths);
    }
  }
}

function determineArtifactKind(artifactPath) {
  if (artifactPath.endsWith(".app")) {
    return "app";
  }

  if (artifactPath.endsWith(".AppImage")) {
    return "appimage";
  }

  if (artifactPath.endsWith(".app.tar.gz")) {
    return "app-update";
  }

  if (artifactPath.endsWith(".tar.gz")) {
    return "tarball";
  }

  if (artifactPath.endsWith(".exe")) {
    return artifactPath.includes(`${join("bundle", "nsis")}`) ? "nsis" : "exe";
  }

  return extname(artifactPath).slice(1).toLowerCase();
}

function determineTargetArtifactExtension(artifactPath) {
  if (artifactPath.endsWith(".app")) {
    return ".zip";
  }

  if (artifactPath.endsWith(".tar.gz")) {
    return ".tar.gz";
  }

  if (artifactPath.endsWith(".AppImage")) {
    return ".AppImage";
  }

  return extname(artifactPath);
}

function createTargetArtifactFileName({
  currentArtifactExtension,
  currentArtifactKind,
  currentPlatformName,
  releaseVersion,
}) {
  return (
    ["cogno", releaseVersion, currentPlatformName, process.arch, currentArtifactKind].join("-") +
    currentArtifactExtension
  );
}

/**
 * The keys under which the updater finds an artifact in update.json. The
 * updater looks for `{os}-{arch}-{installer}` first, then `{os}-{arch}`; the
 * plain key goes to the package an installation of unknown type can still
 * use. Cogno itself only installs when the type is known (updater.rs).
 */
function resolveUpdaterTargets(currentPlatformName, artifactKind) {
  const tauriArchitecture = { arm64: "aarch64", x64: "x86_64" }[process.arch];

  if (tauriArchitecture === undefined) {
    throw new Error(`Unsupported architecture "${process.arch}" for updates.`);
  }

  const updaterInstallersByPlatform = {
    linux: { appimage: ["appimage", true], deb: ["deb", false], rpm: ["rpm", false] },
    macos: { "app-update": ["app", true] },
    windows: { msi: ["msi", false], nsis: ["nsis", true] },
  };
  const updaterOs = { linux: "linux", macos: "darwin", windows: "windows" }[currentPlatformName];
  const updaterInstaller = updaterInstallersByPlatform[currentPlatformName]?.[artifactKind];

  if (updaterInstaller === undefined) {
    return [];
  }

  const [installerName, isPlainTarget] = updaterInstaller;
  const target = `${updaterOs}-${tauriArchitecture}`;

  return isPlainTarget ? [`${target}-${installerName}`, target] : [`${target}-${installerName}`];
}

function readUpdaterSignature(artifactPath) {
  const signaturePath = `${artifactPath}.sig`;

  if (!existsSync(signaturePath)) {
    throw new Error(`Updater signature missing: ${signaturePath}`);
  }

  return readFileSync(signaturePath, "utf-8").trim();
}

function createMacosApplicationArchive(sourceApplicationPath, targetArchivePath) {
  runCommand("ditto", [
    "-c",
    "-k",
    "--keepParent",
    "--sequesterRsrc",
    sourceApplicationPath,
    targetArchivePath,
  ]);
}

function copyArtifact(sourceArtifactPath, targetArtifactPath) {
  const sourceArtifactStats = statSync(sourceArtifactPath);

  if (sourceArtifactStats.isDirectory()) {
    cpSync(sourceArtifactPath, targetArtifactPath, { recursive: true });
    return;
  }

  copyFileSync(sourceArtifactPath, targetArtifactPath);
}

function assertCollectedArtifactsMatchVersion({
  collectedArtifacts,
  currentPlatformName,
  releaseVersion,
}) {
  const normalizedReleaseVersion = normalizeVersionToken(releaseVersion);

  for (const currentArtifact of collectedArtifacts) {
    if (!shouldValidateArtifactVersion(currentPlatformName, currentArtifact.kind)) {
      continue;
    }

    const normalizedSourceFileName = normalizeVersionToken(basename(currentArtifact.sourcePath));

    if (!normalizedSourceFileName.includes(normalizedReleaseVersion)) {
      throw new Error(
        `Collected artifact "${currentArtifact.sourcePath}" does not match release version "${releaseVersion}".`,
      );
    }
  }
}

function shouldValidateArtifactVersion(currentPlatformName, artifactKind) {
  if (currentPlatformName === "windows") {
    return ["msi", "nsis", "exe"].includes(artifactKind);
  }

  if (currentPlatformName === "linux") {
    return ["appimage", "deb", "rpm", "tarball"].includes(artifactKind);
  }

  return false;
}

function normalizeVersionToken(value) {
  return String(value).replaceAll(".", "_").toLowerCase();
}

function createManifest({
  collectedArtifacts,
  currentPlatformName,
  releaseChannel,
  releaseTag,
  releaseVersion,
}) {
  const preferredDownloadArtifact = resolvePreferredDownloadArtifact({
    collectedArtifacts,
    currentPlatformName,
  });

  return {
    architecture: process.arch,
    artifacts: collectedArtifacts.map((currentArtifact) => ({
      fileName: currentArtifact.fileName,
      kind: currentArtifact.kind,
      relativePath: currentArtifact.fileName,
      signature: currentArtifact.signature,
      sourcePath: relative(process.cwd(), currentArtifact.sourcePath),
      updaterTargets: currentArtifact.updaterTargets,
    })),
    channel: releaseChannel,
    commit: resolveHeadCommit(),
    createdAt: new Date().toISOString(),
    platform: currentPlatformName,
    preferredDownloadArtifactFileName: preferredDownloadArtifact?.fileName,
    tag: releaseTag,
    version: releaseVersion,
  };
}

function resolvePreferredDownloadArtifact({ collectedArtifacts, currentPlatformName }) {
  const preferredArtifactKindsByPlatform = {
    linux: ["appimage", "deb", "rpm", "tarball"],
    macos: ["dmg", "app"],
    windows: ["nsis", "msi", "exe"],
  };

  return findArtifactByPreferredKinds(
    collectedArtifacts,
    preferredArtifactKindsByPlatform[currentPlatformName] ?? [],
  );
}

function findArtifactByPreferredKinds(collectedArtifacts, preferredArtifactKinds) {
  for (const currentPreferredArtifactKind of preferredArtifactKinds) {
    const matchingArtifact = collectedArtifacts.find(
      (currentArtifact) => currentArtifact.kind === currentPreferredArtifactKind,
    );

    if (matchingArtifact !== undefined) {
      return matchingArtifact;
    }
  }

  return undefined;
}

async function uploadStagedArtifacts({
  currentPlatformName,
  releaseChannel,
  releaseOutputDirectoryPath,
  releaseSettings,
  releaseTag,
}) {
  const remoteStorageSettings = resolveRemoteStorageSettings(releaseSettings);
  const stagingRelativeDirectoryPath = createStagingRelativeDirectoryPath({
    currentPlatformName,
    releaseChannel,
    releaseTag,
    remoteStorageSettings,
  });
  console.log("");
  console.log(
    `Uploading staged artifacts to s3://${remoteStorageSettings.bucketName}/${stagingRelativeDirectoryPath}`,
  );

  const releaseOutputEntryNames = readdirSync(releaseOutputDirectoryPath);

  for (const currentEntryName of releaseOutputEntryNames) {
    const currentEntryPath = join(releaseOutputDirectoryPath, currentEntryName);

    if (!statSync(currentEntryPath).isFile()) {
      continue;
    }

    await uploadFileToS3({
      localFilePath: currentEntryPath,
      objectKey: joinRemotePathSegments([stagingRelativeDirectoryPath, currentEntryName]),
      remoteStorageSettings,
    });
  }
}

async function finalizeRelease({
  releaseChannel,
  releaseSettings,
  releaseTag,
  releaseVersion,
}) {
  const remoteStorageSettings = resolveRemoteStorageSettings(releaseSettings);
  const finalizedReleaseDirectoryPath = join(
    artifactRootDirectoryPath,
    "finalized",
    releaseChannel,
    releaseTag,
  );
  const expectedCommit = runCommandAndCollectOutput("git", ["rev-parse", `${releaseTag}^{commit}`]);
  const publishedPlatformManifests = [];

  recreateDirectory(finalizedReleaseDirectoryPath);

  for (const currentPlatformName of releaseSettings.requiredPlatforms) {
    const stagedManifest = await downloadStagedManifest({
      currentPlatformName,
      releaseChannel,
      releaseSettings,
      releaseTag,
    });

    validateStagedManifest({
      currentPlatformName,
      expectedChannel: releaseChannel,
      expectedCommit,
      expectedTag: releaseTag,
      expectedVersion: releaseVersion,
      stagedManifest,
    });

    await promoteStagedPlatformDirectory({
      currentPlatformName,
      releaseChannel,
      stagedManifest,
      releaseSettings,
      releaseTag,
    });

    const publishedManifest = createPublishedPlatformManifest({
      releaseSettings,
      releaseTag,
      stagedManifest,
    });

    publishedPlatformManifests.push(publishedManifest);

    const publishedPlatformManifestPath = join(
      finalizedReleaseDirectoryPath,
      currentPlatformName,
      "manifest.json",
    );

    mkdirSync(join(finalizedReleaseDirectoryPath, currentPlatformName), { recursive: true });
    writeFileSync(publishedPlatformManifestPath, JSON.stringify(publishedManifest, null, 2));

    await uploadJsonDocument({
      documentContent: publishedManifest,
      releaseSettings,
      targetRelativePath: createLatestPlatformManifestRelativePath({
        currentPlatformName,
        releaseChannel,
        remoteStorageSettings,
      }),
    });
  }

  const latestManifest = createLatestManifest({
    publishedPlatformManifests,
    releaseChannel,
    releaseSettings,
    releaseTag,
    releaseVersion,
  });
  const latestManifestPath = join(finalizedReleaseDirectoryPath, "latest.json");

  writeFileSync(latestManifestPath, JSON.stringify(latestManifest, null, 2));

  await uploadJsonDocument({
    documentContent: latestManifest,
    releaseSettings,
    targetRelativePath: createLatestReleaseRelativePath({
      releaseChannel,
      remoteStorageSettings,
    }),
  });

  // Last: from here on, installed apps see the new version.
  const updateManifest = createUpdateManifest({
    publishedPlatformManifests,
    releaseVersion,
  });

  writeFileSync(
    join(finalizedReleaseDirectoryPath, "update.json"),
    JSON.stringify(updateManifest, null, 2),
  );

  await uploadJsonDocument({
    documentContent: updateManifest,
    releaseSettings,
    targetRelativePath: createUpdateManifestRelativePath({
      releaseChannel,
      remoteStorageSettings,
    }),
  });

  return finalizedReleaseDirectoryPath;
}

function resolveRemoteStorageSettings(releaseSettings) {
  const {
    accessKeyId,
    bucketName,
    endpoint,
    forcePathStyle,
    publicBaseUrl,
    region,
    secretAccessKey,
  } = releaseSettings.storage;

  if (typeof bucketName !== "string" || bucketName.length === 0) {
    throw new Error(
      `Release upload requires "storage.bucketName" in ${releaseSettings.settingsFilePath}.`,
    );
  }

  if (typeof region !== "string" || region.length === 0) {
    throw new Error(
      `Release upload requires "storage.region" in ${releaseSettings.settingsFilePath}.`,
    );
  }

  if (typeof endpoint !== "string" || endpoint.length === 0) {
    throw new Error(
      `Release upload requires "storage.endpoint" in ${releaseSettings.settingsFilePath}.`,
    );
  }

  if (typeof accessKeyId !== "string" || accessKeyId.length === 0) {
    throw new Error(
      `Release upload requires "storage.accessKeyId" in ${releaseSettings.settingsFilePath}.`,
    );
  }

  if (typeof secretAccessKey !== "string" || secretAccessKey.length === 0) {
    throw new Error(
      `Release upload requires "storage.secretAccessKey" in ${releaseSettings.settingsFilePath}.`,
    );
  }

  return {
    accessKeyId,
    basePath: normalizeRemotePathSegment(releaseSettings.storage.basePath ?? "cogno"),
    bucketName,
    endpoint: endpoint.replace(/\/+$/u, ""),
    forcePathStyle,
    publicBaseUrl,
    region,
    secretAccessKey,
  };
}

function createStagingRelativeDirectoryPath({
  currentPlatformName,
  releaseChannel,
  releaseTag,
  remoteStorageSettings,
}) {
  return joinRemotePathSegments([
    remoteStorageSettings.basePath,
    releaseChannel,
    "staging",
    releaseTag,
    currentPlatformName,
  ]);
}

function createPublishedRelativeDirectoryPath({
  currentPlatformName,
  releaseChannel,
  releaseTag,
  remoteStorageSettings,
}) {
  return joinRemotePathSegments([
    remoteStorageSettings.basePath,
    releaseChannel,
    "releases",
    releaseTag,
    currentPlatformName,
  ]);
}

function createLatestPlatformManifestRelativePath({
  currentPlatformName,
  releaseChannel,
  remoteStorageSettings,
}) {
  return joinRemotePathSegments([
    remoteStorageSettings.basePath,
    releaseChannel,
    "latest",
    currentPlatformName,
    "manifest.json",
  ]);
}

function createLatestReleaseRelativePath({ releaseChannel, remoteStorageSettings }) {
  return joinRemotePathSegments([remoteStorageSettings.basePath, releaseChannel, "latest.json"]);
}

function createUpdateManifestRelativePath({ releaseChannel, remoteStorageSettings }) {
  return joinRemotePathSegments([remoteStorageSettings.basePath, releaseChannel, "update.json"]);
}

function normalizeRemotePathSegment(pathValue) {
  return String(pathValue).replace(/^\/+/u, "").replace(/\/+$/u, "");
}

function joinRemotePathSegments(pathSegments) {
  return pathSegments
    .filter((currentPathSegment) => currentPathSegment !== undefined && currentPathSegment !== "")
    .map((currentPathSegment) => normalizeRemotePathSegment(currentPathSegment))
    .join("/");
}

/** The required platforms without an uploaded build of the commit checked out. */
export async function findMissingPlatforms({ releaseChannel, releaseSettings, releaseTag }) {
  const commit = resolveHeadCommit();
  const missingPlatforms = [];

  for (const currentPlatformName of releaseSettings.requiredPlatforms) {
    const stagedManifest = await undefinedWhenNotFound(
      downloadStagedManifest({ currentPlatformName, releaseChannel, releaseSettings, releaseTag }),
    );

    if (stagedManifest?.commit !== commit) {
      missingPlatforms.push(currentPlatformName);
    }
  }

  return missingPlatforms;
}

/**
 * The version installed apps are offered; undefined before the first release.
 * The update feed is written last, so a publish that broke off does not count.
 */
export async function readPublishedVersion({ releaseChannel, releaseSettings }) {
  const remoteStorageSettings = resolveRemoteStorageSettings(releaseSettings);
  const updateManifestText = await undefinedWhenNotFound(
    downloadTextFromS3({
      objectKey: createUpdateManifestRelativePath({ releaseChannel, remoteStorageSettings }),
      remoteStorageSettings,
    }),
  );

  return updateManifestText === undefined ? undefined : JSON.parse(updateManifestText).version;
}

async function undefinedWhenNotFound(download) {
  try {
    return await download;
  } catch (error) {
    if (error.statusCode === 404) {
      return undefined;
    }

    throw error;
  }
}

async function downloadStagedManifest({
  currentPlatformName,
  releaseChannel,
  releaseSettings,
  releaseTag,
}) {
  const remoteStorageSettings = resolveRemoteStorageSettings(releaseSettings);
  const stagedManifestRelativePath = joinRemotePathSegments([
    createStagingRelativeDirectoryPath({
      currentPlatformName,
      releaseChannel,
      releaseTag,
      remoteStorageSettings,
    }),
    "manifest.json",
  ]);
  const stagedManifestText = await downloadTextFromS3({
    objectKey: stagedManifestRelativePath,
    remoteStorageSettings,
  });

  try {
    return JSON.parse(stagedManifestText);
  } catch (error) {
    throw new Error(
      `Could not parse staged manifest for platform "${currentPlatformName}": ${error.message}`,
    );
  }
}

function validateStagedManifest({
  currentPlatformName,
  expectedChannel,
  expectedCommit,
  expectedTag,
  expectedVersion,
  stagedManifest,
}) {
  if (stagedManifest.channel !== expectedChannel) {
    throw new Error(
      `Staged manifest for "${currentPlatformName}" belongs to channel "${stagedManifest.channel}" instead of "${expectedChannel}".`,
    );
  }

  if (stagedManifest.platform !== currentPlatformName) {
    throw new Error(
      `Staged manifest platform mismatch: expected "${currentPlatformName}" but found "${stagedManifest.platform}".`,
    );
  }

  if (stagedManifest.tag !== expectedTag) {
    throw new Error(
      `Staged manifest for "${currentPlatformName}" belongs to tag "${stagedManifest.tag}" instead of "${expectedTag}".`,
    );
  }

  // A tag deleted and set anew leaves the builds of the old one in staging.
  if (stagedManifest.commit !== expectedCommit) {
    throw new Error(
      `Staged build for "${currentPlatformName}" comes from commit "${stagedManifest.commit}" instead of "${expectedCommit}". Build it again.`,
    );
  }

  if (stagedManifest.version !== expectedVersion) {
    throw new Error(
      `Staged manifest for "${currentPlatformName}" belongs to version "${stagedManifest.version}" instead of "${expectedVersion}".`,
    );
  }
}

async function promoteStagedPlatformDirectory({
  currentPlatformName,
  releaseChannel,
  stagedManifest,
  releaseSettings,
  releaseTag,
}) {
  const remoteStorageSettings = resolveRemoteStorageSettings(releaseSettings);
  const stagedRelativeDirectoryPath = createStagingRelativeDirectoryPath({
    currentPlatformName,
    releaseChannel,
    releaseTag,
    remoteStorageSettings,
  });
  const publishedRelativeDirectoryPath = createPublishedRelativeDirectoryPath({
    currentPlatformName,
    releaseChannel,
    releaseTag,
    remoteStorageSettings,
  });

  console.log(
    `Promoting ${currentPlatformName} artifacts to s3://${remoteStorageSettings.bucketName}/${publishedRelativeDirectoryPath}`,
  );

  for (const currentArtifact of stagedManifest.artifacts) {
    await copyS3Object({
      destinationObjectKey: joinRemotePathSegments([
        publishedRelativeDirectoryPath,
        currentArtifact.fileName,
      ]),
      remoteStorageSettings,
      sourceObjectKey: joinRemotePathSegments([
        stagedRelativeDirectoryPath,
        currentArtifact.fileName,
      ]),
    });
  }
}

function createPublishedPlatformManifest({ releaseSettings, releaseTag, stagedManifest }) {
  const remoteStorageSettings = resolveRemoteStorageSettings(releaseSettings);
  const publishedRelativeDirectoryPath = createPublishedRelativeDirectoryPath({
    currentPlatformName: stagedManifest.platform,
    releaseChannel: stagedManifest.channel,
    releaseTag,
    remoteStorageSettings,
  });
  const publishedArtifacts = stagedManifest.artifacts.map((currentArtifact) => ({
    ...currentArtifact,
    downloadUrl: createPublicArtifactUrl({
      artifactFileName: currentArtifact.fileName,
      publishedRelativeDirectoryPath,
      releaseSettings,
    }),
  }));
  const preferredDownloadArtifact = publishedArtifacts.find(
    (currentArtifact) =>
      currentArtifact.fileName === stagedManifest.preferredDownloadArtifactFileName,
  );

  return {
    ...stagedManifest,
    artifacts: publishedArtifacts,
    latestPath: `${stagedManifest.channel}/latest/${stagedManifest.platform}/manifest.json`,
    manifestUrl: createPublicDocumentUrl({
      relativePath: createLatestPlatformManifestRelativePath({
        currentPlatformName: stagedManifest.platform,
        releaseChannel: stagedManifest.channel,
        remoteStorageSettings,
      }),
      releaseSettings,
    }),
    preferredDownload: preferredDownloadArtifact,
    publishedAt: new Date().toISOString(),
    releasePath: `${stagedManifest.channel}/releases/${releaseTag}/${stagedManifest.platform}`,
  };
}

function createLatestManifest({
  publishedPlatformManifests,
  releaseChannel,
  releaseSettings,
  releaseTag,
  releaseVersion,
}) {
  return {
    channel: releaseChannel,
    platforms: Object.fromEntries(
      publishedPlatformManifests
        .sort((leftManifest, rightManifest) =>
          leftManifest.platform.localeCompare(rightManifest.platform),
        )
        .map((currentManifest) => [
          currentManifest.platform,
          {
            architecture: currentManifest.architecture,
            artifactFileName: currentManifest.preferredDownload?.fileName,
            artifactKind: currentManifest.preferredDownload?.kind,
            downloadUrl: currentManifest.preferredDownload?.downloadUrl,
            manifestUrl: currentManifest.manifestUrl,
          },
        ]),
    ),
    publishedAt: new Date().toISOString(),
    requiredPlatforms: releaseSettings.requiredPlatforms,
    tag: releaseTag,
    version: releaseVersion,
  };
}

/** The update feed in the format of the Tauri updater's static JSON. */
function createUpdateManifest({ publishedPlatformManifests, releaseVersion }) {
  const platforms = {};

  for (const currentManifest of publishedPlatformManifests) {
    const updaterArtifacts = currentManifest.artifacts.filter(
      (currentArtifact) => (currentArtifact.updaterTargets ?? []).length > 0,
    );

    if (updaterArtifacts.length === 0) {
      throw new Error(`No updater artifact staged for platform "${currentManifest.platform}".`);
    }

    for (const currentArtifact of updaterArtifacts) {
      if (currentArtifact.signature === undefined || currentArtifact.downloadUrl === undefined) {
        throw new Error(
          `Updater artifact "${currentArtifact.fileName}" needs a signature and a public URL ("storage.publicBaseUrl").`,
        );
      }

      for (const currentTarget of currentArtifact.updaterTargets) {
        platforms[currentTarget] = {
          signature: currentArtifact.signature,
          url: currentArtifact.downloadUrl,
        };
      }
    }
  }

  return {
    platforms,
    pub_date: new Date().toISOString(),
    version: releaseVersion,
  };
}

function createPublicArtifactUrl({
  artifactFileName,
  publishedRelativeDirectoryPath,
  releaseSettings,
}) {
  const publicBaseUrl = releaseSettings.storage.publicBaseUrl;

  if (publicBaseUrl === undefined || publicBaseUrl.length === 0) {
    return undefined;
  }

  const normalizedPublicBaseUrl = publicBaseUrl.replace(/\/+$/u, "");

  return `${normalizedPublicBaseUrl}/${publishedRelativeDirectoryPath}/${artifactFileName}`;
}

function createPublicDocumentUrl({ relativePath, releaseSettings }) {
  const publicBaseUrl = releaseSettings.storage.publicBaseUrl;

  if (publicBaseUrl === undefined || publicBaseUrl.length === 0) {
    return undefined;
  }

  const normalizedPublicBaseUrl = publicBaseUrl.replace(/\/+$/u, "");

  return `${normalizedPublicBaseUrl}/${relativePath}`;
}

async function uploadJsonDocument({ documentContent, releaseSettings, targetRelativePath }) {
  const remoteStorageSettings = resolveRemoteStorageSettings(releaseSettings);
  const temporaryDirectoryPath = mkdtempSync(join(tmpdir(), "cogno-json-"));
  const temporaryFilePath = join(temporaryDirectoryPath, "document.json");

  try {
    writeFileSync(temporaryFilePath, JSON.stringify(documentContent, null, 2));

    await uploadFileToS3({
      localFilePath: temporaryFilePath,
      objectKey: targetRelativePath,
      remoteStorageSettings,
    });
  } finally {
    rmSync(temporaryDirectoryPath, { force: true, recursive: true });
  }
}

async function uploadFileToS3({ localFilePath, objectKey, remoteStorageSettings }) {
  const fileContent = readFileSync(localFilePath);

  await sendS3Request({
    bodyBuffer: fileContent,
    headers: {
      "content-type": resolveContentType(localFilePath),
    },
    method: "PUT",
    objectKey,
    remoteStorageSettings,
  });
}

async function downloadTextFromS3({ objectKey, remoteStorageSettings }) {
  const fileContent = await sendS3Request({
    method: "GET",
    objectKey,
    remoteStorageSettings,
  });

  return fileContent.toString("utf-8");
}

async function copyS3Object({ destinationObjectKey, remoteStorageSettings, sourceObjectKey }) {
  await sendS3Request({
    headers: {
      "x-amz-copy-source": `/${remoteStorageSettings.bucketName}/${encodeS3HeaderPath(sourceObjectKey)}`,
    },
    method: "PUT",
    objectKey: destinationObjectKey,
    remoteStorageSettings,
  });
}

async function sendS3Request({
  bodyBuffer,
  headers = {},
  method,
  objectKey,
  remoteStorageSettings,
}) {
  const endpointUrl = new URL(remoteStorageSettings.endpoint);
  const requestDate = new Date();
  const amzDate = createAmzDate(requestDate);
  const shortDate = amzDate.slice(0, 8);
  const payloadBuffer = bodyBuffer ?? Buffer.alloc(0);
  const payloadHash = createSha256Hex(payloadBuffer);
  const resolvedRequestTarget = createS3RequestTarget({
    bucketName: remoteStorageSettings.bucketName,
    endpointUrl,
    forcePathStyle: remoteStorageSettings.forcePathStyle,
    objectKey,
  });
  const requestHeaders = {
    ...headers,
    host: resolvedRequestTarget.hostHeader,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
  };

  const canonicalHeaders = createCanonicalHeaders(requestHeaders);
  const signedHeaders = Object.keys(canonicalHeaders).join(";");
  const canonicalRequest = [
    method,
    resolvedRequestTarget.canonicalUri,
    "",
    Object.entries(canonicalHeaders)
      .map(
        ([currentHeaderName, currentHeaderValue]) => `${currentHeaderName}:${currentHeaderValue}\n`,
      )
      .join(""),
    signedHeaders,
    payloadHash,
  ].join("\n");
  const credentialScope = `${shortDate}/${remoteStorageSettings.region}/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    createSha256Hex(Buffer.from(canonicalRequest, "utf-8")),
  ].join("\n");
  const signingKey = createAwsV4SigningKey({
    region: remoteStorageSettings.region,
    secretAccessKey: remoteStorageSettings.secretAccessKey,
    shortDate,
  });
  const signature = createHmac("sha256", signingKey).update(stringToSign, "utf-8").digest("hex");

  requestHeaders.authorization =
    `AWS4-HMAC-SHA256 Credential=${remoteStorageSettings.accessKeyId}/${credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;

  return performHttpRequest({
    bodyBuffer: payloadBuffer,
    headers: requestHeaders,
    method,
    requestPath: resolvedRequestTarget.requestPath,
    url: resolvedRequestTarget.requestUrl,
  });
}

function createS3RequestTarget({ bucketName, endpointUrl, forcePathStyle, objectKey }) {
  const encodedObjectPath = encodeS3ObjectPath(objectKey);
  const normalizedBasePath = endpointUrl.pathname.replace(/\/+$/u, "");

  if (forcePathStyle) {
    const requestPath = `${normalizedBasePath}/${bucketName}/${encodedObjectPath}`.replace(
      /\/{2,}/gu,
      "/",
    );

    return {
      canonicalUri: requestPath,
      hostHeader: endpointUrl.host,
      requestPath,
      requestUrl: new URL(`${endpointUrl.origin}${requestPath}`),
    };
  }

  const requestUrl = new URL(endpointUrl.toString());

  requestUrl.hostname = `${bucketName}.${requestUrl.hostname}`;
  requestUrl.pathname = `${normalizedBasePath}/${encodedObjectPath}`.replace(/\/{2,}/gu, "/");

  return {
    canonicalUri: requestUrl.pathname,
    hostHeader: requestUrl.host,
    requestPath: requestUrl.pathname,
    requestUrl,
  };
}

function createCanonicalHeaders(headers) {
  return Object.fromEntries(
    Object.entries(headers)
      .map(([currentHeaderName, currentHeaderValue]) => [
        currentHeaderName.toLowerCase(),
        String(currentHeaderValue).trim().replace(/\s+/gu, " "),
      ])
      .sort(([leftHeaderName], [rightHeaderName]) => leftHeaderName.localeCompare(rightHeaderName)),
  );
}

function createAwsV4SigningKey({ region, secretAccessKey, shortDate }) {
  const dateKey = createHmac("sha256", `AWS4${secretAccessKey}`)
    .update(shortDate, "utf-8")
    .digest();
  const regionKey = createHmac("sha256", dateKey).update(region, "utf-8").digest();
  const serviceKey = createHmac("sha256", regionKey).update("s3", "utf-8").digest();

  return createHmac("sha256", serviceKey).update("aws4_request", "utf-8").digest();
}

function createAmzDate(currentDate) {
  return currentDate.toISOString().replace(/[:-]|\.\d{3}/gu, "");
}

function createSha256Hex(contentBuffer) {
  return createHash("sha256").update(contentBuffer).digest("hex");
}

function encodeS3ObjectPath(objectKey) {
  return objectKey
    .split("/")
    .map((currentPathSegment) => encodeURIComponent(currentPathSegment))
    .join("/");
}

function encodeS3HeaderPath(objectKey) {
  return objectKey
    .split("/")
    .map((currentPathSegment) => encodeURIComponent(currentPathSegment))
    .join("/");
}

function resolveContentType(filePath) {
  if (filePath.endsWith(".json")) {
    return "application/json";
  }

  if (filePath.endsWith(".txt") || filePath.endsWith(".md")) {
    return "text/plain; charset=utf-8";
  }

  return "application/octet-stream";
}

async function performHttpRequest({ bodyBuffer, headers, method, requestPath, url }) {
  const requestFunction = url.protocol === "http:" ? createHttpRequest : createHttpsRequest;

  return new Promise((resolveRequest, rejectRequest) => {
    const request = requestFunction(
      {
        headers,
        hostname: url.hostname,
        method,
        path: requestPath,
        port: url.port.length > 0 ? Number(url.port) : undefined,
        protocol: url.protocol,
      },
      (response) => {
        const responseChunks = [];

        response.on("data", (currentChunk) => {
          responseChunks.push(Buffer.from(currentChunk));
        });
        response.on("end", () => {
          const responseBodyBuffer = Buffer.concat(responseChunks);

          if (
            response.statusCode === undefined ||
            response.statusCode < 200 ||
            response.statusCode >= 300
          ) {
            const error = new Error(
              `S3 request failed with status ${response.statusCode ?? "unknown"} for ${method} ${url.toString()}: ${responseBodyBuffer.toString("utf-8")}`,
            );
            error.statusCode = response.statusCode;
            rejectRequest(error);
            return;
          }

          resolveRequest(responseBodyBuffer);
        });
      },
    );

    request.on("error", (error) => {
      rejectRequest(error);
    });

    request.end(bodyBuffer);
  });
}

/** Shows the command and its output; `secret` is an argument that must not be seen. */
export function runCommand(commandName, commandArguments, options = {}) {
  const { environmentVariables, secret } = options;
  const { resolvedCommandName, resolvedArguments, useShell } = resolveCommand(
    commandName,
    commandArguments,
    options,
  );
  const shownCommand = [resolvedCommandName, ...resolvedArguments]
    .map((argument) => (argument === secret ? "***" : argument))
    .join(" ");

  console.log(`> ${shownCommand}`);
  try {
    execFileSync(resolvedCommandName, resolvedArguments, {
      env: environmentVariables,
      shell: useShell,
      stdio: "inherit",
    });
  } catch (error) {
    // Node's own error names every argument, so it is not passed on.
    throw new Error(`Command failed (${error.code ?? error.signal ?? error.status}): ${shownCommand}`);
  }
}

export function runCommandAndCollectOutput(commandName, commandArguments, options = {}) {
  const { environmentVariables } = options;
  const { resolvedCommandName, resolvedArguments, useShell } = resolveCommand(
    commandName,
    commandArguments,
    options,
  );

  return execFileSync(resolvedCommandName, resolvedArguments, {
    encoding: "utf-8",
    env: environmentVariables,
    shell: useShell,
  }).trim();
}

/**
 * On Windows `pnpm` is a `.cmd` script that Node only runs through the shell,
 * which joins the arguments with spaces and quotes nothing; arguments with
 * spaces, such as a temp path under a user's profile, are quoted here.
 */
function resolveCommand(commandName, commandArguments, { runnerType }) {
  const resolvedCommandName =
    process.platform === "win32" && commandName === "pnpm" ? "pnpm.cmd" : commandName;
  const useShell = process.platform === "win32" && resolvedCommandName.endsWith(".cmd");
  const resolvedArguments =
    runnerType === "pnpm-run" ? ["run", ...commandArguments] : commandArguments;

  return {
    resolvedArguments: useShell ? resolvedArguments.map(quoteForWindowsShell) : resolvedArguments,
    resolvedCommandName,
    useShell,
  };
}

function quoteForWindowsShell(argument) {
  if (argument.includes('"')) {
    throw new Error(`Cannot pass an argument with a double quote through the shell: ${argument}`);
  }

  return /[\s&|<>^()]/u.test(argument) || argument.length === 0 ? `"${argument}"` : argument;
}
