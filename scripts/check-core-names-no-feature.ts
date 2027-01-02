/**
 * Core names no feature (ARCHITECTURE.md 6): no action name and no settings
 * path a feature's manifest declares may stand as text in `src/core`,
 * `src/shared` or `src/platform`. The import rules keep core from importing a
 * manifest; this keeps it from repeating what one says.
 *
 *   tsx scripts/check-core-names-no-feature.ts
 */
import { globSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { featureManifests } from "../src/bootstrap/features";
import { actionsOf, FEATURE_SETTINGS_KEY } from "../src/core/api/contributions/feature-manifest";

const REPO_ROOT = resolve(__dirname, "..");

/** What only a feature may say: its action names and where its settings stand. */
const names = featureManifests.flatMap((manifest) => [
  ...actionsOf(manifest).map((action) => action.name),
  `${FEATURE_SETTINGS_KEY}.${manifest.settings.key}`,
]);
const pattern = new RegExp(
  `(?<![A-Za-z0-9_])(${names.map((name) => name.replace(/\./g, "\\.")).join("|")})(?![A-Za-z0-9_])`,
);

const files = ["core", "shared", "platform"]
  .flatMap((layer) => globSync(`${REPO_ROOT}/src/${layer}/**/*.ts`))
  // Tests may say what a feature says: they check that it arrives.
  .filter((file) => !/\.(spec|fixture)\.ts$/.test(file));

const findings: string[] = [];
for (const file of files) {
  readFileSync(file, "utf8")
    .split("\n")
    .forEach((line, index) => {
      const name = pattern.exec(line)?.[1];
      if (name) {
        findings.push(`${file.slice(REPO_ROOT.length + 1)}:${index + 1} names ${name}`);
      }
    });
}

if (findings.length > 0) {
  console.error(
    [
      "Core names a feature. Its manifest is the one place for that name:",
      ...findings.map((finding) => `  ${finding}`),
    ].join("\n"),
  );
  process.exit(1);
}
console.log(`feature names: none in core, shared or platform (${names.length} names checked).`);
