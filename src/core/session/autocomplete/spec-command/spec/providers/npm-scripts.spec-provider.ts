import { Filesystem } from "@cogno/core/session/exec/filesystem";
import { shellContextKey } from "@cogno/shared/domain";
import { SpecProvidedSuggestion, SpecProviderContext, SpecSuggestionProvider } from "../spec.types";

type CacheEntry = {
  expiresAt: number;
  scripts: string[];
};

export class NpmScriptsSpecProvider implements SpecSuggestionProvider {
  readonly id = "npm-scripts";
  private static readonly TTL_MS = 1200;
  private readonly _cache = new Map<string, CacheEntry>();

  constructor(private readonly filesystem: Filesystem) {}

  async suggest(context: SpecProviderContext): Promise<ReadonlyArray<SpecProvidedSuggestion>> {
    const cwdNorm = this.filesystem.normalizePath(
      context.queryContext.cwd,
      context.queryContext.shellContext,
    );
    const packageJsonPath = this.filesystem.resolvePath(
      cwdNorm,
      "package.json",
      context.queryContext.shellContext,
    );
    if (!packageJsonPath) return [];

    const cacheKey = [...shellContextKey(context.queryContext.shellContext), packageJsonPath].join(
      "::",
    );
    const cached = this._cache.get(cacheKey);
    const now = Date.now();
    if (cached && cached.expiresAt > now) {
      return cached.scripts.map((label) => ({ label }));
    }

    try {
      const { terminalId, shellContext } = context.queryContext;
      const file = await this.filesystem.readTextFile(packageJsonPath, terminalId, shellContext);
      // Npm accepts a byte order mark, `JSON.parse` does not.
      const parsed = JSON.parse(file.content.replace(/^\uFEFF/, "")) as {
        scripts?: Record<string, string>;
      };
      const scripts = Object.keys(parsed.scripts ?? {});
      this._cache.set(cacheKey, {
        expiresAt: now + NpmScriptsSpecProvider.TTL_MS,
        scripts,
      });
      return scripts.map((label) => ({ label }));
    } catch {
      // No package.json here, or none that can be read.
      return [];
    }
  }
}
