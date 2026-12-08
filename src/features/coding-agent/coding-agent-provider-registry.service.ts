import { Injectable } from "@angular/core";
import { ICodingAgentProvider } from "@cogno/features/coding-agent/ports";
import { AntigravityProvider } from "./providers/antigravity/antigravity.provider";
import { ClaudeCodeProvider } from "./providers/claude-code/claude-code.provider";
import { CodexProvider } from "./providers/codex/codex.provider";
import { CursorProvider } from "./providers/cursor/cursor.provider";
import { GeminiProvider } from "./providers/gemini/gemini.provider";
import { GrokProvider } from "./providers/grok/grok.provider";
import { KimiProvider } from "./providers/kimi/kimi.provider";
import { OpenCodeProvider } from "./providers/opencode/opencode.provider";

@Injectable({ providedIn: "root" })
export class CodingAgentProviderRegistry {
  readonly providers: ReadonlyArray<ICodingAgentProvider>;

  constructor(
    claudeCode: ClaudeCodeProvider,
    codex: CodexProvider,
    gemini: GeminiProvider,
    kimi: KimiProvider,
    antigravity: AntigravityProvider,
    cursor: CursorProvider,
    grok: GrokProvider,
    opencode: OpenCodeProvider,
  ) {
    this.providers = [claudeCode, codex, gemini, kimi, antigravity, cursor, grok, opencode];
  }
}
