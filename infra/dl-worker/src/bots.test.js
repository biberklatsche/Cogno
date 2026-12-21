// node --test 'infra/dl-worker/src/*.test.js'
import assert from "node:assert/strict";
import { test } from "node:test";
import { judge } from "./bots.js";
import { newsOf } from "./telegram.js";

const CHROME =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const SAFARI =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.1 Safari/605.1.15";
const BROWSER = {
  "Accept-Language": "de-DE,de;q=0.9",
  "Sec-Fetch-Mode": "navigate",
  "Sec-Fetch-Dest": "document",
};

const request = (
  agent,
  headers = BROWSER,
  cf = { country: "DE", asOrganization: "Deutsche Telekom AG" },
) => ({
  headers: new Headers(
    agent === undefined ? headers : { ...headers, "User-Agent": agent },
  ),
  cf,
});

test("a browser at home is a person", () => {
  assert.deepEqual(judge(request(CHROME)), { verdict: "human", reasons: [] });
  assert.equal(judge(request(SAFARI)).verdict, "human");
});

test("a phone whose name ends in bot is a person", () => {
  const cubot =
    "Mozilla/5.0 (Linux; Android 10; CUBOT X30) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36";
  assert.equal(judge(request(cubot)).verdict, "human");
});

test("iCloud Private Relay runs on Akamai and Cloudflare and is a person", () => {
  for (const asOrganization of [
    "Akamai Technologies, Inc.",
    "Cloudflare, Inc.",
    "Fastly, Inc.",
  ]) {
    assert.equal(
      judge(request(SAFARI, BROWSER, { country: "DE", asOrganization }))
        .verdict,
      "human",
    );
  }
});

test("one weak hint alone is still a person", () => {
  const { "Accept-Language": _, ...noLanguage } = BROWSER;
  assert.deepEqual(judge(request(CHROME, noLanguage)), {
    verdict: "human",
    reasons: ["no language"],
  });
});

test("a browser in a data centre, as on a VPN, is maybe a bot", () => {
  const { verdict, reasons } = judge(
    request(CHROME, BROWSER, {
      country: "NL",
      asOrganization: "M247 Europe SRL",
    }),
  );
  assert.equal(verdict, "maybe");
  assert.deepEqual(reasons, ["data centre (M247 Europe SRL)"]);
});

test("a Chrome without the headers every Chrome sends, and without a language, is maybe a bot", () => {
  assert.deepEqual(judge(request(CHROME, {})), {
    verdict: "maybe",
    reasons: ["no language", "browser without browser headers"],
  });
});

test("programs that name themselves are bots", () => {
  const cases = {
    "Googlebot/2.1 (+http://www.google.com/bot.html)": "crawler",
    "TelegramBot (like TwitterBot)": "crawler",
    "Slackbot-LinkExpanding 1.0 (+https://api.slack.com/robots)": "crawler",
    "facebookexternalhit/1.1": "link preview",
    "WhatsApp/2.23.20.0": "link preview",
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/143.0.0.0 Safari/537.36":
      "headless browser",
    "curl/8.7.1": "command line tool",
    "Wget/1.24.5": "command line tool",
    "python-requests/2.32.3": "HTTP library",
    "Go-http-client/2.0": "HTTP library",
  };
  for (const [agent, reason] of Object.entries(cases)) {
    assert.deepEqual(
      judge(request(agent, {})),
      { verdict: "bot", reasons: [reason] },
      agent,
    );
  }
});

test("no user agent at all is a bot", () => {
  assert.deepEqual(judge(request(undefined, {})).reasons, ["no user agent"]);
});

test("Cloudflare's own verdict counts when there is one", () => {
  assert.deepEqual(
    judge(
      request(CHROME, BROWSER, {
        country: "US",
        verifiedBotCategory: "Search Engine Crawler",
      }),
    ).reasons,
    ["verified bot"],
  );
  assert.deepEqual(
    judge(
      request(CHROME, BROWSER, { country: "US", botManagement: { score: 2 } }),
    ).reasons,
    ["bot score 2"],
  );
  assert.equal(
    judge(
      request(CHROME, BROWSER, { country: "US", botManagement: { score: 80 } }),
    ).verdict,
    "human",
  );
});

test("the chat message marks bots and leaves people as they were", () => {
  const download = {
    bundleType: "dmg",
    platform: "macos",
    version: "0.5.1",
    via: "site",
  };
  assert.equal(
    newsOf({ ...download, bot: "human", botReasons: "" }, "DE"),
    "Cogno 0.5.1 downloaded: macOS (dmg), Germany, via the website",
  );
  assert.equal(
    newsOf({ ...download, bot: "bot", botReasons: "curl" }, "US"),
    "🤖 Probably a bot (curl): Cogno 0.5.1 downloaded: macOS (dmg), United States, via the website",
  );
  assert.match(
    newsOf(
      {
        ...download,
        bot: "maybe",
        botReasons: "data centre (M247 Europe SRL)",
      },
      "NL",
    ),
    /^❓ Maybe a bot \(data centre/u,
  );
});
