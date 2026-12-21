/** Tells a Telegram chat of new downloads, once the bot's secrets are set (deploy.mjs). */

const PLATFORM_NAMES = { linux: "Linux", macos: "macOS", windows: "Windows" };

/** An update of an installed Cogno is no new download. */
export async function tellOfDownload(env, download, country) {
  if (download.via === "update" || !env.TELEGRAM_BOT_TOKEN) {
    return;
  }
  await send(env, newsOf(download, country));
}

/** Marks a download that is probably no person's, with the reasons (bots.js). */
const BOT_MARKS = { bot: "🤖 Probably a bot", maybe: "❓ Maybe a bot" };

export function newsOf(
  { bundleType, platform, version, via, bot, botReasons },
  country,
) {
  const news = [
    `Cogno ${version} downloaded: ${PLATFORM_NAMES[platform] ?? platform} (${bundleType})`,
    countryName(country),
    via === "site" ? "via the website" : "via a direct link",
  ].join(", ");
  return bot in BOT_MARKS ? `${BOT_MARKS[bot]} (${botReasons}): ${news}` : news;
}

/** Cloudflare also has codes that are no country, such as T1 for Tor. */
function countryName(code) {
  return /^[A-Z]{2}$/u.test(code)
    ? new Intl.DisplayNames(["en"], { type: "region" }).of(code)
    : "unknown country";
}

async function send(env, text) {
  try {
    const response = await fetch(
      `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`,
      {
        body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      },
    );
    if (!response.ok) {
      console.error(`Telegram refused a message: ${response.status}`);
    }
  } catch {
    // Without the error: it could name the address, and the token is in it.
    console.error("Telegram is unreachable");
  }
}
