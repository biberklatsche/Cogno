/**
 * Whether a download was probably made by a program rather than a person:
 * crawlers, link previews, scripts, download checkers and the like.
 *
 * It only looks at what the request carries anyway (its headers and what
 * Cloudflare knows of its network) and keeps none of it. The verdict is one of
 *
 *   "bot"     says so itself, or is a verified bot, or is sure to be one for Cloudflare
 *   "maybe"   comes from a data centre (or a VPN there), or shows two weaker hints
 *   "human"   nothing points to a program
 *
 * together with the reasons, in short words, for the counter and the chat.
 */

/** User agents that name themselves: crawlers, previews, HTTP tools and libraries. */
const BOT_AGENTS = [
  [/(?<!cu)bot\b|crawl|spider|slurp|archiver|scanner/iu, "crawler"],
  [
    /facebookexternalhit|embedly|preview|whatsapp|skypeuripreview|vkshare|pinterest/iu,
    "link preview",
  ],
  [
    /headless|phantomjs|puppeteer|playwright|selenium|lighthouse/iu,
    "headless browser",
  ],
  [/^(curl|wget|aria2|httpie|powershell)\//iu, "command line tool"],
  [
    /python-requests|python-urllib|aiohttp|httpx|go-http-client|okhttp|java\/|apache-httpclient|node-fetch|undici|axios|\bgot\b|libwww-perl|ruby|guzzle|reqwest|dart:io/iu,
    "HTTP library",
  ],
  [
    /virustotal|urlscan|safebrowsing|netcraft|qualys|nessus|nuclei|zgrab|masscan/iu,
    "security scanner",
  ],
];

/**
 * Networks of hosting and cloud providers: people download from home or office
 * lines, programs run in data centres. But people on a VPN come from there too,
 * so this alone is only a "maybe". Matched on Cloudflare's name of the network.
 * Akamai, Cloudflare and Fastly are left out: iCloud Private Relay runs on them.
 */
const DATA_CENTRES =
  /amazon|aws|google cloud|google llc|microsoft|azure|digitalocean|hetzner|ovh|linode|vultr|oracle|alibaba|tencent|scaleway|contabo|leaseweb|choopa|m247|datacamp|hostinger|ionos|netcup|oneprovider|psychz|colocrossing|hivelocity|servers\.com|kamatera|upcloud/iu;

/** Codes Cloudflare uses for Tor and for unknown origins. */
const NO_COUNTRY = new Set(["T1", "XX"]);

export function judge(request) {
  const agent = request.headers.get("User-Agent") ?? "";
  const cf = request.cf ?? {};
  const dataCentre =
    typeof cf.asOrganization === "string" &&
    DATA_CENTRES.test(cf.asOrganization);

  const sure = sureSigns(agent, cf);
  if (sure.length > 0) {
    return { verdict: "bot", reasons: sure };
  }
  const hints = weakHints(request.headers, agent, cf, dataCentre);
  // One weaker hint alone is common enough among people (privacy tools, old browsers).
  if (dataCentre || hints.length >= 2) {
    return { verdict: "maybe", reasons: hints };
  }
  return { verdict: "human", reasons: hints };
}

/** What makes a download a bot on its own: Cloudflare's verdict, or a program that names itself. */
function sureSigns(agent, cf) {
  const sure = [];
  if (cf.verifiedBotCategory || cf.botManagement?.verifiedBot) {
    sure.push("verified bot");
  } else if (
    typeof cf.botManagement?.score === "number" &&
    cf.botManagement.score < 30
  ) {
    // Only there with Cloudflare Bot Management: 1 is surely a bot, 99 surely a person.
    sure.push(`bot score ${cf.botManagement.score}`);
  }

  if (agent.trim() === "") {
    sure.push("no user agent");
  }
  const named = BOT_AGENTS.find(([pattern]) => pattern.test(agent));
  if (named) {
    sure.push(named[1]);
  }
  return sure;
}

/** What only points to a program: a browser that follows a link sends these, programs mostly do not. */
function weakHints(headers, agent, cf, dataCentre) {
  const hints = [];
  if (dataCentre) {
    hints.push(`data centre (${cf.asOrganization})`);
  }
  if (!headers.has("Accept-Language")) {
    hints.push("no language");
  }
  if (
    /Mozilla\//u.test(agent) &&
    !headers.has("Sec-Fetch-Mode") &&
    /Chrome\/|Firefox\//u.test(agent)
  ) {
    // Chrome and Firefox have sent it for years: one that does not only claims to be one.
    hints.push("browser without browser headers");
  }
  if (NO_COUNTRY.has(cf.country)) {
    hints.push(cf.country === "T1" ? "Tor" : "unknown origin");
  }
  return hints;
}
