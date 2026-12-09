#!/usr/bin/env node

// The ConPTY Cogno ships on Windows (ARCHITECTURE.md 2.7.1): Microsoft's
// redistributable conpty.dll and OpenConsole.exe, of the version pinned in
// src-tauri/conpty-pin.json.
//
//   node scripts/conpty.mjs fetch   puts the two files into src-tauri/conpty,
//                                   from nuget.org, unless they are there already.
//                                   Nothing to do on another system.
//   node scripts/conpty.mjs audit   asks nuget.org about the pinned version:
//                                   fails when it is reported vulnerable,
//                                   deprecated or withdrawn; says when a newer
//                                   stable version exists.
//
// Nothing is taken on trust: the package and each file must have the pinned
// SHA-256, and each file Microsoft's valid signature. It needs nothing but
// node and what Windows brings (tar, PowerShell).

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const conptyDirectoryPath = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "src-tauri",
  "conpty",
);
const pinPath = join(conptyDirectoryPath, "..", "conpty-pin.json");
const signer = "O=Microsoft Corporation";

function sha256Of(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}

function readPin() {
  return JSON.parse(readFileSync(pinPath, "utf-8"));
}

/**
 * The pinned files of this machine's architecture, by the name they are
 * shipped under; none when nothing is pinned for it.
 */
function pinnedFiles(pin) {
  return Object.entries(pin.files[process.arch] ?? {});
}

function isInPlace(name, { sha256 }) {
  const path = join(conptyDirectoryPath, name);
  return existsSync(path) && sha256Of(readFileSync(path)) === sha256;
}

async function download(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}.`);
  return Buffer.from(await response.arrayBuffer());
}

function systemProgram(...parts) {
  return join(process.env.SystemRoot ?? "C:\\Windows", "System32", ...parts);
}

/** Fails unless `path` carries a valid Authenticode signature of Microsoft. */
function requireMicrosoftSignature(path) {
  const script =
    "$s = Get-AuthenticodeSignature -LiteralPath $env:COGNO_CONPTY_FILE; " +
    "\"$($s.Status)|$($s.SignerCertificate.Subject)\"";
  const [status, subject = ""] = execFileSync(
    systemProgram("WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-Command", script],
    // Without the module path of a newer PowerShell that started this: Windows
    // PowerShell cannot load its own modules from there.
    { encoding: "utf-8", env: { ...process.env, PSModulePath: "", COGNO_CONPTY_FILE: path } },
  )
    .trim()
    .split("|");
  if (status !== "Valid" || !subject.split(/,\s*/).includes(signer)) {
    throw new Error(`${path} is not validly signed by Microsoft (${status}; ${subject}).`);
  }
}

/** The pinned package from nuget.org; fails when it is not the one pinned. */
async function downloadPinnedPackage(pin) {
  const id = pin.package.toLowerCase();
  const url = `https://api.nuget.org/v3-flatcontainer/${id}/${pin.version}/${id}.${pin.version}.nupkg`;
  const nupkg = await download(url);
  if (sha256Of(nupkg) !== pin.nupkgSha256) {
    throw new Error(`${url} is not the package pinned in ${pinPath}: its SHA-256 differs.`);
  }
  return nupkg;
}

/** Fails unless the package still says the license the pin, and the license text beside it, say. */
function requirePinnedLicense(unpackedDirectoryPath, pin) {
  const nuspec = readFileSync(join(unpackedDirectoryPath, `${pin.package}.nuspec`), "utf-8");
  const license = /<license type="expression">([^<]*)<\/license>/.exec(nuspec)?.[1];
  if (license !== pin.license) {
    throw new Error(
      `${pin.package} ${pin.version} is under "${license}", ${pinPath} says "${pin.license}": bring the pin and ${join(conptyDirectoryPath, "LICENSE")} up to date.`,
    );
  }
}

/** Takes one file of the unpacked package, once it proved to be the one pinned. */
function takeFile(unpackedDirectoryPath, name, { from, sha256 }) {
  const extractedPath = join(unpackedDirectoryPath, ...from.split("/"));
  if (sha256Of(readFileSync(extractedPath)) !== sha256) {
    throw new Error(`${from} is not the file pinned in ${pinPath}: its SHA-256 differs.`);
  }
  requireMicrosoftSignature(extractedPath);
  copyFileSync(extractedPath, join(conptyDirectoryPath, name));
}

function unpack(nupkg, pin, files) {
  const workDirectoryPath = mkdtempSync(join(tmpdir(), "cogno-conpty-"));
  try {
    // A .nupkg is a zip; the tar of Windows reads those (Git's does not).
    const archivePath = join(workDirectoryPath, "conpty.zip");
    writeFileSync(archivePath, nupkg);
    execFileSync(
      systemProgram("tar.exe"),
      [
        "-xf",
        archivePath,
        "-C",
        workDirectoryPath,
        `${pin.package}.nuspec`,
        ...files.map(([, { from }]) => from),
      ],
      { stdio: "inherit" },
    );
    requirePinnedLicense(workDirectoryPath, pin);
    for (const [name, file] of files) takeFile(workDirectoryPath, name, file);
  } finally {
    rmSync(workDirectoryPath, { force: true, recursive: true });
  }
}

async function fetchConpty() {
  if (process.platform !== "win32") return;
  const pin = readPin();
  const files = pinnedFiles(pin);
  if (files.length === 0) {
    // Cogno then runs its shells in the ConPTY of Windows, and says so in its log.
    console.warn(`conpty: ${pinPath} pins no ConPTY for ${process.arch}; none is fetched.`);
    return;
  }
  if (files.every(([name, file]) => isInPlace(name, file))) return;
  unpack(await downloadPinnedPackage(pin), pin, files);
  console.log(`conpty: ${pin.package} ${pin.version} is in ${conptyDirectoryPath}`);
}

/** NuGet lists versions oldest first; a preview has a `-`. */
function newerStableVersion(versions, pinned) {
  const newer = (version) =>
    !version.includes("-") && version.localeCompare(pinned, "en", { numeric: true }) > 0;
  return versions.filter(newer).at(-1);
}

function vulnerabilitiesOf({ vulnerabilities = [] }) {
  return vulnerabilities.map(
    ({ advisoryUrl, severity }) => `vulnerability (severity ${severity}): ${advisoryUrl}`,
  );
}

function deprecationOf({ deprecation }) {
  if (!deprecation) return [];
  const { reasons = [], message = "" } = deprecation;
  return [`deprecated (${reasons.join(", ")}) ${message}`.trim()];
}

/** Why the pinned version must not be shipped, as NuGet's entry for it says; nothing when it may. */
function reasonsNotToShip(catalogEntry) {
  if (catalogEntry === undefined) return ["nuget.org does not know this version"];
  const withdrawn = catalogEntry.listed === false ? ["withdrawn from the listing"] : [];
  return [...vulnerabilitiesOf(catalogEntry), ...deprecationOf(catalogEntry), ...withdrawn];
}

async function downloadJson(url) {
  return JSON.parse((await download(url)).toString("utf-8"));
}

async function catalogEntryOf(id, version) {
  const index = await downloadJson(
    `https://api.nuget.org/v3/registration5-gz-semver2/${id}/index.json`,
  );
  for (const page of index.items) {
    // A long history is split into pages that are fetched on their own.
    const leaves = page.items ?? (await downloadJson(page["@id"])).items;
    const leaf = leaves.find(({ catalogEntry }) => catalogEntry.version === version);
    if (leaf) return leaf.catalogEntry;
  }
  return undefined;
}

/** Tells a GitHub workflow what was found, when one runs this: one line, as NuGet's words may have several. */
function tellWorkflow(name, value) {
  if (!process.env.GITHUB_OUTPUT) return;
  appendFileSync(process.env.GITHUB_OUTPUT, `${name}=${value.replace(/\s*[\r\n]+\s*/g, " ")}\n`);
}

async function auditConpty() {
  const pin = readPin();
  const id = pin.package.toLowerCase();
  const [{ versions }, catalogEntry] = await Promise.all([
    downloadJson(`https://api.nuget.org/v3-flatcontainer/${id}/index.json`),
    catalogEntryOf(id, pin.version),
  ]);
  const newer = newerStableVersion(versions, pin.version);
  if (newer !== undefined) {
    console.warn(
      `conpty: ${pin.package} ${newer} is out; Cogno ships ${pin.version}. Fixes of the console come as new versions: raise the pin in ${pinPath} and test the terminals on Windows.`,
    );
    tellWorkflow("newer", newer);
  }
  const reasons = reasonsNotToShip(catalogEntry);
  if (reasons.length > 0) {
    tellWorkflow("unsafe", reasons.join("; "));
    throw new Error(
      `${pin.package} ${pin.version} must not be shipped:\n  ${reasons.join("\n  ")}\nRaise the pin in ${pinPath}.`,
    );
  }
  console.log(`conpty: nuget.org reports nothing against ${pin.package} ${pin.version}.`);
}

const commands = { fetch: fetchConpty, audit: auditConpty };

const command = commands[process.argv[2]];
if (command === undefined) {
  console.error("usage: node scripts/conpty.mjs fetch|audit");
  process.exit(2);
}
command().catch((error) => {
  console.error(`conpty: ${error.message}`);
  process.exit(1);
});
