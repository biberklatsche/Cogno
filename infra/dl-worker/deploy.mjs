#!/usr/bin/env node
// Deploys the worker with the Cloudflare credentials from the release settings:
//   node infra/dl-worker/deploy.mjs
// With `telegram.botToken` and `telegram.chatId` in the settings, new downloads
// are told to that chat.

import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const settingsFilePath = join(homedir(), ".cogno-secrets", "release.settings.json");
const { cloudflare, telegram } = JSON.parse(readFileSync(settingsFilePath, "utf-8"));
const { accountId, apiToken } = cloudflare ?? {};

if (!accountId || !apiToken) {
  throw new Error(`"cloudflare.accountId" and "cloudflare.apiToken" are missing in ${settingsFilePath}.`);
}

const options = {
  cwd: dirname(fileURLToPath(import.meta.url)),
  env: { ...process.env, CLOUDFLARE_ACCOUNT_ID: accountId, CLOUDFLARE_API_TOKEN: apiToken },
};

execSync("npx -y wrangler@4 deploy", { ...options, stdio: "inherit" });

if (telegram?.botToken && telegram?.chatId) {
  // On stdin, so the token shows up in no process list.
  execSync("npx -y wrangler@4 secret bulk", {
    ...options,
    input: JSON.stringify({
      TELEGRAM_BOT_TOKEN: telegram.botToken,
      TELEGRAM_CHAT_ID: String(telegram.chatId),
    }),
    stdio: ["pipe", "inherit", "inherit"],
  });
}
