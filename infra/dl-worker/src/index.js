/**
 * dl.cogno.rocks: serves Cogno's update feed and release files from R2 and
 * counts update checks and downloads in Workers Analytics Engine. Nothing
 * personal is stored - no IP address, no installation id - only versions,
 * platform and country.
 *
 *   GET /update/{channel}/{target}/{arch}/{bundle_type}/{current_version}
 *       The Tauri updater's feed (update.json, written by `release:build --finalize`).
 *       The updater compares the versions itself.
 *   GET /files/{key}
 *       A published release file. Only `{base}/releases/...` is public.
 *   GET /download/{platform}[/{kind}]?channel=release
 *       Redirects to the newest download for macos, windows or linux: the package of
 *       that kind (dmg, nsis, msi, appimage, deb, rpm), or the one most people want.
 *
 * The channels are `release`, the newest version for everyone, and `prerelease`,
 * the newest version there is. Both name the same release files.
 *
 * Every download is judged as made by a person or probably by a program
 * (bots.js), so the counter can leave out crawlers, link previews and scripts.
 *
 * A download that is no update is also told to a Telegram chat, once the secrets
 * TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID are set (deploy.mjs); one that is
 * probably a bot says so.
 */

import { judge } from "./bots.js";
import { tellOfDownload } from "./telegram.js";

const CHANNELS = new Set(["release", "prerelease"]);

export default {
  async fetch(request, env, ctx) {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
    }

    const url = new URL(request.url);
    const [route, ...segments] = url.pathname.split("/").filter(Boolean);

    switch (route) {
      case "update":
        return serveUpdateFeed(segments, request, env, url);
      case "files":
        return serveFile(segments, request, env, ctx, url);
      case "download":
        return redirectToDownload(segments, env, url);
      default:
        return notFound();
    }
  },
};

async function serveUpdateFeed(segments, request, env, url) {
  const [channel, target, arch, bundleType, currentVersion] = segments;

  if (segments.length !== 5 || !CHANNELS.has(channel)) {
    return notFound();
  }

  const feed = await readJson(env, `${env.BASE_PATH}/${channel}/update.json`);

  record(env, request, {
    arch,
    bundleType,
    channel,
    event: "check",
    platform: target,
    version: currentVersion,
  });

  if (feed === null) {
    return new Response(null, { status: 204 });
  }

  // Marks the download that follows as an update from `currentVersion`; the
  // file itself belongs to no channel.
  const platforms = Object.fromEntries(
    Object.entries(feed.platforms ?? {}).map(([key, entry]) => {
      const downloadUrl = new URL(entry.url, url);
      downloadUrl.searchParams.set("via", "update");
      downloadUrl.searchParams.set("from", currentVersion);
      downloadUrl.searchParams.set("channel", channel);
      return [key, { ...entry, url: downloadUrl.toString() }];
    }),
  );

  return Response.json({ ...feed, platforms }, { headers: { "Cache-Control": "no-store" } });
}

async function serveFile(segments, request, env, ctx, url) {
  const key = segments.map(decodeURIComponent).join("/");
  // {base}/releases/{tag}/{platform}/{file}
  const [base, area, tag, platform, fileName] = key.split("/");

  if (base !== env.BASE_PATH || area !== "releases" || !fileName) {
    return notFound();
  }

  const object =
    request.method === "HEAD" ? await env.RELEASES.head(key) : await env.RELEASES.get(key);

  if (object === null) {
    return notFound();
  }

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  headers.set("ETag", object.httpEtag);
  headers.set("Content-Length", String(object.size));
  headers.set("Content-Disposition", `attachment; filename="${fileName}"`);
  headers.set("Cache-Control", "public, max-age=31536000, immutable");

  if (request.method === "HEAD") {
    return new Response(null, { headers });
  }

  const { verdict, reasons } = judge(request);
  const download = {
    arch: undefined,
    bot: verdict,
    botReasons: reasons.join(", "),
    bundleType: bundleTypeOf(fileName),
    channel: url.searchParams.get("channel"),
    event: "download",
    from: url.searchParams.get("from"),
    platform,
    version: tag.replace(/^v/u, ""),
    via: url.searchParams.get("via") ?? "direct",
  };
  record(env, request, download);
  // On its own: Telegram never holds a download up.
  ctx.waitUntil(tellOfDownload(env, download, request.cf?.country));

  return new Response(object.body, { headers });
}

/** The package of that kind, or without a kind the one most people want. */
function downloadUrlOf(newest, kind) {
  return kind === undefined ? newest?.downloadUrl : newest?.downloadUrls?.[kind];
}

async function redirectToDownload(segments, env, url) {
  const [platform, kind] = segments;
  const channel = url.searchParams.get("channel") ?? "release";

  if (segments.length > 2 || !CHANNELS.has(channel)) {
    return notFound();
  }

  const latest = await readJson(env, `${env.BASE_PATH}/${channel}/latest.json`);
  const downloadUrl = downloadUrlOf(latest?.platforms?.[platform], kind);

  if (typeof downloadUrl !== "string") {
    return notFound();
  }

  const target = new URL(downloadUrl);
  target.searchParams.set("via", "site");
  target.searchParams.set("channel", channel);
  return Response.redirect(target.toString(), 302);
}

/**
 * The bundle type a release file installs, in the updater's words, so a
 * download joins the check that led to it. Release files are named
 * `cogno-{version}-{platform}-{arch}-{kind}{extension}` (release-build.mjs);
 * the macOS updater archive (`app-update`) updates the `app` bundle.
 */
function bundleTypeOf(fileName) {
  const kind = /-(?:x64|arm64)-([a-z-]+)\./u.exec(fileName)?.[1];
  return kind === "app-update" ? "app" : kind;
}

async function readJson(env, key) {
  const object = await env.RELEASES.get(key);
  return object === null ? null : object.json();
}

/**
 * One data point per check or download. Blob order is the query schema:
 * event, channel, platform, arch, bundle type, version, from, via, country,
 * then for downloads the verdict of bots.js (human, maybe, bot) and its reasons.
 * Downloads counted before the verdict existed have both empty.
 *
 * People only:  WHERE blob1 = 'download' AND blob10 IN ('human', '')
 */
function record(env, request, { event, channel, platform, arch, bundleType, version, from, via, bot, botReasons }) {
  env.EVENTS.writeDataPoint({
    blobs: [
      event,
      channel,
      platform,
      arch,
      bundleType,
      version,
      from,
      via,
      request.cf?.country,
      bot,
      botReasons,
    ].map((value) => value ?? ""),
    doubles: [1],
    indexes: [event],
  });
}

function notFound() {
  return new Response("Not found", { status: 404 });
}
