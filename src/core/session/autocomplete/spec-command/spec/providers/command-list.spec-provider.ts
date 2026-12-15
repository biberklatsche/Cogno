import { CommandRunner } from "@cogno/core/api/command-runner-port";
import { shellContextKey } from "@cogno/shared/domain";
import {
  CommandListSpecProviderParams,
  SpecProvidedSuggestion,
  SpecProviderContext,
  SpecSuggestionProvider,
} from "../spec.types";

type CacheEntry = {
  readonly expiresAt: number;
  readonly suggestions: ReadonlyArray<SpecProvidedSuggestion>;
};

export class CommandListSpecProvider implements SpecSuggestionProvider {
  readonly id = "command-list";
  private static readonly CACHE_TTL_MS = 1_500;
  private static readonly CACHE_MAX = 32;
  private static readonly DEFAULT_LIMIT = 100;

  private readonly cache = new Map<string, CacheEntry>();
  private readonly inFlight = new Map<string, Promise<ReadonlyArray<SpecProvidedSuggestion>>>();

  constructor(private readonly commandRunner: CommandRunner) {}

  async suggest(context: SpecProviderContext): Promise<ReadonlyArray<SpecProvidedSuggestion>> {
    const params = this.readParams(context);
    if (!params) return [];

    const program = params["program"].trim();
    if (!program) return [];

    const args = params["args"] ?? [];
    const query = this.resolveQuery(context).trim().toLowerCase();
    const limit = params.limit ?? CommandListSpecProvider.DEFAULT_LIMIT;
    const labelField = params.labelField ?? 0;
    const descriptionField = params.descriptionField;
    const stripLabelPrefix = params.stripLabelPrefix?.trim() || undefined;
    const itemLabel = params.itemLabel?.trim() || "item";
    const cacheKey = JSON.stringify([
      context.queryContext.cwd,
      shellContextKey(context.queryContext.shellContext),
      program,
      args,
      labelField,
      descriptionField,
      stripLabelPrefix,
      itemLabel,
    ]);

    const now = Date.now();
    const cached = this.cache.get(cacheKey);
    if (cached && cached.expiresAt > now) {
      return this.filterSuggestions(cached.suggestions, query, limit);
    }

    const pending = this.inFlight.get(cacheKey);
    if (pending) {
      return [];
    }

    const suggestionsPromise = this.loadSuggestions(context, {
      program,
      args,
      labelField,
      descriptionField,
      stripLabelPrefix,
      itemLabel,
    });
    this.inFlight.set(cacheKey, suggestionsPromise);
    void suggestionsPromise.then(
      () => {
        if (this.inFlight.get(cacheKey) === suggestionsPromise) {
          this.inFlight.delete(cacheKey);
        }
      },
      () => {
        if (this.inFlight.get(cacheKey) === suggestionsPromise) {
          this.inFlight.delete(cacheKey);
        }
      },
    );

    const suggestions = await suggestionsPromise;
    this.setCache(cacheKey, {
      expiresAt: now + CommandListSpecProvider.CACHE_TTL_MS,
      suggestions,
    });
    return this.filterSuggestions(suggestions, query, limit);
  }

  private async loadSuggestions(
    context: SpecProviderContext,
    config: {
      program: string;
      args: string[];
      labelField: number;
      descriptionField?: number;
      stripLabelPrefix?: string;
      itemLabel: string;
    },
  ): Promise<ReadonlyArray<SpecProvidedSuggestion>> {
    const { program, args, labelField, descriptionField, stripLabelPrefix, itemLabel } = config;
    const result = await this.commandRunner.run({
      terminalId: context.queryContext.terminalId,
      cwd: context.queryContext.cwd,
      shellContext: context.queryContext.shellContext,
      program,
      args,
      timeoutMs: context.timeoutMs,
    });
    if (result.exitCode !== 0) {
      throw new Error(
        this.renderCommandError(program, args, context.queryContext.cwd, result.exitCode, [
          result.stderr,
          result.stdout,
        ]),
      );
    }
    if (!result.stdout.trim()) {
      return [];
    }

    const suggestions = result.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) =>
        this.parseLine(line, {
          labelField,
          descriptionField,
          stripLabelPrefix,
          itemLabel,
        }),
      )
      .filter((value): value is SpecProvidedSuggestion => !!value);
    return suggestions;
  }

  private filterSuggestions(
    suggestions: ReadonlyArray<SpecProvidedSuggestion>,
    query: string,
    limit: number,
  ): ReadonlyArray<SpecProvidedSuggestion> {
    const prefix: SpecProvidedSuggestion[] = [];
    const contains: SpecProvidedSuggestion[] = [];

    for (const suggestion of suggestions) {
      const lowered = suggestion.label.toLowerCase();
      if (!query) {
        prefix.push(suggestion);
      } else if (lowered.startsWith(query)) {
        prefix.push(suggestion);
      } else if (lowered.includes(query)) {
        contains.push(suggestion);
      }

      if (prefix.length + contains.length >= limit) break;
    }

    return [...prefix, ...contains].slice(0, limit);
  }

  private parseLine(
    line: string,
    config: {
      labelField: number;
      descriptionField?: number;
      stripLabelPrefix?: string;
      itemLabel: string;
    },
  ): SpecProvidedSuggestion | undefined {
    const fields = line.split("\t");
    const rawLabel = fields[config.labelField]?.trim();
    if (!rawLabel) return undefined;

    const label =
      config.stripLabelPrefix && rawLabel.startsWith(config.stripLabelPrefix)
        ? rawLabel.slice(config.stripLabelPrefix.length)
        : rawLabel;
    if (!label) return undefined;

    return {
      label,
      description:
        config.descriptionField !== undefined
          ? fields[config.descriptionField]?.trim() || undefined
          : config.itemLabel,
    };
  }

  private resolveQuery(context: SpecProviderContext): string {
    if (context.queryContext.mode === "cd") {
      return context.queryContext.fragment;
    }

    const beforeCursor = context.queryContext.beforeCursor;
    if (/\s$/.test(beforeCursor)) return "";
    return context.args.at(-1) ?? "";
  }

  private readParams(context: SpecProviderContext): CommandListSpecProviderParams | undefined {
    if (context.binding.providerId !== "command-list") return undefined;
    return this.isCommandListSpecProviderParams(context.binding.params)
      ? context.binding.params
      : undefined;
  }

  private isCommandListSpecProviderParams(value: unknown): value is CommandListSpecProviderParams {
    if (!value || typeof value !== "object") return false;

    const params = value as Record<string, unknown>;
    if (typeof params["program"] !== "string") return false;
    if (params["args"] !== undefined && !Array.isArray(params["args"])) return false;
    return true;
  }

  private setCache(key: string, value: CacheEntry): void {
    if (this.cache.size >= CommandListSpecProvider.CACHE_MAX) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey) this.cache.delete(oldestKey);
    }
    this.cache.set(key, value);
  }

  private renderCommandError(
    program: string,
    args: readonly string[],
    cwd: string,
    exitCode: number,
    outputs: readonly string[],
  ): string {
    const details = outputs.map((output) => output.trim()).find(Boolean) ?? "no output";
    const command = [program, ...args].join(" ");
    return `Command provider "${command}" failed in "${cwd}" with exit code ${exitCode}: ${details}`;
  }
}
