// Rules of ARCHITECTURE.md. `pnpm lint:architecture` fails on a violation.
//
// The target architecture (ARCHITECTURE.md 2.1, import matrix).
const pkg = "^src/";
const featuresPattern = "^src/features/";
const platformPattern = "^src/platform/";
const sharedPattern = "^src/shared/";
const sharedFrameworkFreePattern = "^src/shared/(domain|support)/";
const corePattern = "^src/core/";
const bootstrapPattern = "^src/bootstrap/";
const testSupportPattern = "^src/__test__/";
const knownCognoAliasPattern =
  "^@cogno/(?!bootstrap(?:$|/)|core(?:$|/)|features(?:$|/)|platform(?:$|/)|shared(?:$|/)).+";

/** Everything in core/ except the named layer itself. */
const coreExcept = (...layers) =>
  `^src/core/(?!(${layers.join("|")})/)`;

/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    // ---- Block 1: target architecture (ARCHITECTURE.md 2.1, import matrix) ----
    {
      name: "t1-shared-imports-nothing-internal",
      severity: "error",
      comment: "shared is the foundation and knows no other package.",
      from: { path: sharedPattern },
      to: { path: `${platformPattern}|${corePattern}|${featuresPattern}|${bootstrapPattern}` },
    },
    {
      name: "t2-shared-domain-is-framework-free",
      severity: "error",
      comment: "shared/domain and shared/support import no framework.",
      from: { path: sharedFrameworkFreePattern },
      to: { path: "(^|/)(@angular/|rxjs(/|$))" },
    },
    {
      name: "t2b-shared-domain-knows-no-ui",
      comment: "shared/domain and shared/support are below shared/ui; they never import it.",
      severity: "error",
      from: { path: sharedFrameworkFreePattern },
      to: { path: "^src/shared/ui/" },
    },
    {
      name: "t3-platform-imports-only-shared",
      severity: "error",
      comment: "platform is the Tauri boundary; it knows no product layer.",
      from: { path: platformPattern },
      to: { path: `${corePattern}|${featuresPattern}|${bootstrapPattern}` },
    },
    {
      name: "t4-only-platform-talks-to-tauri",
      severity: "error",
      comment: "Only platform imports @tauri-apps/*; everything else goes through its services.",
      from: { path: "^src/", pathNot: `${platformPattern}|${testSupportPattern}` },
      to: { path: "(^|/)@tauri-apps/" },
    },
    {
      name: "t4b-only-the-machine-talks-to-xterm",
      severity: "error",
      comment:
        "Only core/terminal imports @xterm/*; everything else gets the machine's own types (machine-terminal.ts).",
      from: { path: "^src/", pathNot: `${corePattern}terminal/` },
      to: { path: "(^|/)@xterm/" },
    },
    {
      name: "t5-infrastructure-knows-no-product-layer",
      severity: "error",
      comment: "infrastructure knows neither a session nor the layout; it may implement api contracts.",
      from: { path: `${corePattern}infrastructure/` },
      to: {
        path: `${coreExcept("infrastructure", "api")}|${featuresPattern}|${bootstrapPattern}`,
      },
    },
    {
      name: "t6-terminal-is-the-machine",
      severity: "error",
      comment: "The machine imports nothing else from core - not even infrastructure.",
      from: { path: `${corePattern}terminal/` },
      to: { path: `${coreExcept("terminal")}|${featuresPattern}|${bootstrapPattern}` },
    },
    {
      name: "t7-command-log-uses-only-infrastructure",
      severity: "error",
      comment: "command-log owns the data; it knows no session and no layout.",
      from: { path: `${corePattern}command-log/` },
      to: {
        path: `${coreExcept("command-log", "infrastructure", "api")}|${featuresPattern}|${bootstrapPattern}`,
      },
    },
    {
      name: "t8-session-knows-no-workbench",
      severity: "error",
      comment: "A session does not know whether it is displayed. It publishes facts.",
      from: { path: `${corePattern}session/` },
      to: {
        path: `${coreExcept("session", "terminal", "command-log", "infrastructure", "api")}|${featuresPattern}|${bootstrapPattern}`,
      },
    },
    {
      name: "t9-workbench-knows-no-machine",
      severity: "error",
      comment:
        "The workbench owns sessions as hosts; it never touches the machine. It implements most api contracts.",
      from: { path: `${corePattern}workbench/` },
      to: {
        path: `${coreExcept("workbench", "session", "command-log", "infrastructure", "api")}|${featuresPattern}|${bootstrapPattern}`,
      },
    },
    {
      name: "t10-api-is-contracts-only",
      severity: "error",
      comment:
        "The api is the protocol between core and features in both directions: contracts only. It imports shared and platform, nothing from core; the layers that implement it import it.",
      from: { path: `${corePattern}api/` },
      to: {
        path: `${coreExcept("api")}|${featuresPattern}|${bootstrapPattern}`,
      },
    },
    {
      name: "t11-features-see-only-the-api",
      severity: "error",
      comment: "Features import shared, platform and core/api - nothing else from core.",
      from: { path: featuresPattern },
      to: { path: `${coreExcept("api")}|${bootstrapPattern}` },
    },
    {
      name: "t12-no-feature-imports-another",
      severity: "error",
      comment:
        "A feature stands alone. What two features need lives in core and is offered through core/api.",
      from: { path: "^src/features/([^/]+)/" },
      to: { path: "^src/features/", pathNot: "^src/features/$1/" },
    },
    {
      name: "t17-manifest-is-data",
      severity: "error",
      comment:
        "A manifest is data the generators read without starting the app: it imports no Angular and none of the feature's code.",
      from: { path: "\\.manifest\\.ts$" },
      to: {
        path: "node_modules/@angular|\\.(feature|component|service|lifecycle|directive)\\.ts$",
        // Also through a file in between: what a manifest pulls in, a generator loads.
        reachable: true,
      },
    },
    {
      name: "t18-feature-list-names-manifests",
      severity: "error",
      comment:
        "bootstrap/features.ts imports manifests, and a feature's code only lazily, so the generators and the app read the same list.",
      from: { path: "^src/bootstrap/features\\.ts$" },
      to: {
        pathNot: "\\.manifest\\.ts$|^src/core/api/contributions/feature-code\\.ts$",
        dependencyTypesNot: ["dynamic-import"],
      },
    },
    {
      name: "t19-core-names-no-feature",
      severity: "error",
      comment:
        "Core knows features only as what the feature-host is handed: it imports no manifest and has none of its own.",
      from: { path: "^src/(core|shared|platform)/" },
      to: { path: "\\.manifest\\.ts$" },
    },
    {
      name: "t13-nothing-imports-bootstrap",
      severity: "error",
      comment: "bootstrap is the composition root; nothing depends on it.",
      from: { path: pkg, pathNot: `${bootstrapPattern}|${testSupportPattern}` },
      to: { path: bootstrapPattern },
    },
    {
      name: "t15-no-orphan-modules",
      severity: "error",
      comment:
        "Every module is reachable from something. An orphan is dead code - delete it, or wire it up. Ambient .d.ts files declare types for the compiler and are imported by nobody.",
      from: { orphan: true, pathNot: ["\.d\.ts$"] },
      to: {},
    },
    {
      name: "t16-no-circular",
      severity: "error",
      comment:
        "No module reaches itself through its imports - type-only imports included, since specs emit decorator metadata.",
      from: { path: pkg },
      to: { circular: true },
    },
    {
      name: "t14-known-aliases-only",
      severity: "error",
      comment: "Only the five @cogno/* aliases exist.",
      from: { path: "^src/" },
      to: { dependencyTypes: ["unknown"], path: knownCognoAliasPattern },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    tsConfig: { fileName: "tsconfig.json" },
    enhancedResolveOptions: {
      extensions: [".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs", ".json"],
    },
    tsPreCompilationDeps: true,
    exclude: {
      path: ["^dist/", "^coverage/", "^\\.angular/", "^src/assets/", "\\.spec\\.ts$", "\\.test\\.ts$"],
    },
  },
};
