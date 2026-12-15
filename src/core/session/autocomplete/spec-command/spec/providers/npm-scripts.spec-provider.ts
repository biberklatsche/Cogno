import { Filesystem } from "@cogno/core/session/exec/filesystem";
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

    // The same path on another machine is another file.
    const cacheKey = `${context.queryContext.shellContext.host ?? ""}::${packageJsonPath}`;
    const cached = this._cache.get(cacheKey);
    const now = Date.now();
    if (cached && cached.expiresAt > now) {
      return cached.scripts.map((label) => ({ label }));
    }

    try {
      const { terminalId, shellContext } = context.queryContext;
      if (!(await this.filesystem.exists(packageJsonPath, terminalId, shellContext))) return [];
      const file = await this.filesystem.readTextFile(packageJsonPath, terminalId, shellContext);
      const parsed = JSON.parse(file.content) as { scripts?: Record<string, string> };
      const scripts = Object.keys(parsed.scripts ?? {});
      this._cache.set(cacheKey, {
        expiresAt: now + NpmScriptsSpecProvider.TTL_MS,
        scripts,
      });
      return scripts.map((label) => ({ label }));
    } catch {
      return [];
    }
  }
}
