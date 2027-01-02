// Writes src/assets/third-party-licenses.txt: every third-party package Cogno
// ships - the Rust crates of the app, the npm packages of its frontend and what
// was copied into its source - with its license and the license texts that came
// with it. About Cogno shows the file, and it is part of the installed bundle.
//
// Generated before every build and not checked in: it says what this build
// ships. It needs nothing but cargo and pnpm.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const outputPath = join("src", "assets", "third-party-licenses.txt");
const cargoManifestPath = join("src-tauri", "Cargo.toml");
/** The files a package says its license in. */
const licenseFileName = /^(licen[sc]e|copying|notice|unlicense)/i;
const maxBuffer = 256 * 1024 * 1024;

type Package = {
  readonly name: string;
  readonly version: string;
  readonly license: string;
  /** Where its files are. */
  readonly directory: string;
};

/** What was copied into Cogno's source instead of installed; its license text lies beside it. */
type CopiedWork = {
  readonly name: string;
  readonly license: string;
  readonly licenseFile: string;
};

const copiedWorks: readonly CopiedWork[] = [
  {
    name: "Ding",
    license: "MIT",
    licenseFile: "src/core/workbench/notification/DING-LICENSE",
  },
  {
    name: "Lobe Icons",
    license: "MIT",
    licenseFile: "src/features/coding-agents/LOBE-ICONS-LICENSE",
  },
  {
    name: "Roboto",
    license: "Apache-2.0",
    licenseFile: "src/assets/fonts/roboto/LICENSE.txt",
  },
  {
    name: "withfig/autocomplete",
    license: "MIT",
    licenseFile: "src/core/session/autocomplete/spec-command/data/LICENSE",
  },
];

type CargoMetadata = {
  readonly packages: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly version: string;
    readonly license: string | null;
    readonly manifest_path: string;
    readonly source: string | null;
  }>;
  readonly resolve: {
    readonly root: string | null;
    readonly nodes: ReadonlyArray<{
      readonly id: string;
      readonly deps: ReadonlyArray<{
        readonly pkg: string;
        readonly dep_kinds: ReadonlyArray<{ readonly kind: string | null }>;
      }>;
    }>;
  };
  readonly workspace_members: readonly string[];
};

type PnpmLicenses = Record<
  string,
  ReadonlyArray<{
    readonly name: string;
    readonly versions: readonly string[];
    readonly paths: readonly string[];
    readonly license: string;
  }>
>;

function run(command: string, args: readonly string[]): string {
  return execFileSync(command, args, {
    encoding: "utf-8",
    maxBuffer,
    shell: process.platform === "win32",
    stdio: ["ignore", "pipe", "inherit"],
  });
}

/** The workspace's packages and what they depend on, not counting what only tests use. */
function shippedIds(metadata: CargoMetadata): Set<string> {
  const usedBy = new Map(
    metadata.resolve.nodes.map(({ id, deps }) => [
      id,
      deps.filter(({ dep_kinds }) => dep_kinds.some(({ kind }) => kind !== "dev")),
    ]),
  );
  const shipped = new Set<string>();
  const add = (id: string): void => {
    if (shipped.has(id)) return;
    shipped.add(id);
    for (const { pkg } of usedBy.get(id) ?? []) add(pkg);
  };
  metadata.workspace_members.forEach(add);
  return shipped;
}

/**
 * The crates the app is built from, on every platform: what the workspace
 * depends on, and what that is built with.
 */
function rustPackages(): Package[] {
  const metadata = JSON.parse(
    run("cargo", ["metadata", "--format-version", "1", "--manifest-path", cargoManifestPath]),
  ) as CargoMetadata;
  const shipped = shippedIds(metadata);
  // A package without a source is one of the workspace: Cogno itself.
  return metadata.packages
    .filter(({ id, source }) => shipped.has(id) && source !== null)
    .map((crate) => ({
      name: crate.name,
      version: crate.version,
      license: crate.license ?? "see its license text",
      directory: dirname(crate.manifest_path),
    }));
}

/** The npm packages the frontend is built from. */
function npmPackages(): Package[] {
  const byLicense = JSON.parse(
    run("pnpm", ["licenses", "list", "--prod", "--json"]),
  ) as PnpmLicenses;
  return Object.values(byLicense).flatMap((packages) =>
    packages.flatMap(({ name, versions, paths, license }) =>
      paths.map((directory, index) => ({
        name,
        version: versions[index] ?? versions[0] ?? "",
        license,
        directory,
      })),
    ),
  );
}

function readLicense(path: string): string {
  return readFileSync(path, "utf-8").replace(/\r\n/g, "\n").trim();
}

function licenseTexts(directory: string): string[] {
  if (!existsSync(directory)) return [];
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && licenseFileName.test(entry.name))
    .map((entry) => entry.name)
    .sort()
    .map((name) => readLicense(join(directory, name)))
    .filter((text) => text.length > 0);
}

/**
 * The ConPTY the Windows build ships as files of its own (scripts/conpty.mjs);
 * its license lies in the folder they are fetched to.
 */
function conptyPackage(): Package {
  const pin = JSON.parse(readFileSync(join("src-tauri", "conpty-pin.json"), "utf-8")) as {
    readonly package: string;
    readonly version: string;
    readonly license: string;
  };
  return {
    name: pin.package,
    version: pin.version,
    license: pin.license,
    directory: join("src-tauri", "conpty"),
  };
}

const byName = (left: Package, right: Package) =>
  left.name.localeCompare(right.name) || left.version.localeCompare(right.version);
const titleOf = ({ name, version }: Package) => `${name} ${version}`;

const packageLine = (entry: Package) => `${titleOf(entry)}  (${entry.license})`;

function listOf(heading: string, entries: readonly string[]): string[] {
  return [heading, "-".repeat(heading.length), "", ...entries, ""];
}

const rust = rustPackages().sort(byName);
const npm = npmPackages().sort(byName);
const windows = [conptyPackage()];

// Many packages come with the very same text: it is printed once, under all
// of them.
const usersOfText = new Map<string, string[]>();
const withoutText: string[] = [];
const addText = (text: string, user: string): void => {
  const users = usersOfText.get(text) ?? [];
  users.push(user);
  usersOfText.set(text, users);
};
for (const entry of [...rust, ...npm, ...windows]) {
  const texts = licenseTexts(entry.directory);
  if (texts.length === 0) withoutText.push(packageLine(entry));
  for (const text of texts) addText(text, titleOf(entry));
}
for (const { name, licenseFile } of copiedWorks) addText(readLicense(licenseFile), name);

const rule = "=".repeat(78);
const lines = [
  "Third-party software in Cogno",
  "=============================",
  "",
  "Cogno is built from the works below. Each is listed with its license;",
  "the license texts that came with them follow, each under the works it",
  "belongs to.",
  "",
  ...listOf(`Rust crates (${rust.length})`, rust.map(packageLine)),
  ...listOf(`npm packages (${npm.length})`, npm.map(packageLine)),
  ...listOf("Shipped with Cogno for Windows", windows.map(packageLine)),
  ...listOf(
    "Copied into Cogno's source",
    copiedWorks.map(({ name, license }) => `${name}  (${license})`),
  ),
  ...(withoutText.length > 0
    ? [
        "Packages that came without a license text of their own; their license is",
        "the one named:",
        "",
        ...withoutText,
        "",
      ]
    : []),
  ...[...usersOfText.entries()].flatMap(([text, users]) => [
    rule,
    [...new Set(users)].join(", "),
    rule,
    "",
    text,
    "",
  ]),
];

mkdirSync(dirname(outputPath), { recursive: true });
writeFileSync(outputPath, `${lines.join("\n")}\n`);
console.log(
  `third-party licenses: ${rust.length} crates, ${npm.length} npm packages, ${copiedWorks.length} copied works, ${usersOfText.size} texts -> ${outputPath}`,
);
