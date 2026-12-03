// POST /api/hit — Browser JS-verified, privacy-friendly visit counter backed by D1 (STATS_DB)

const BOT_UA_RE = /bot|crawler|spider|slurp|mediapartners|facebookexternalhit|twitterbot|whatsapp|telegrambot|slackbot|discordbot|linkedinbot|pinterest|semrush|ahrefs|mj12bot|dotbot|bytespider|petalbot|gptbot|claudebot|oai-searchbot|applebot|bingpreview|headless|phantom|selenium|puppeteer|playwright|lighthouse|pagespeed|curl|wget|python|go-http|axios|node-fetch|undici|libwww|scrapy|httpclient|okhttp|java\/|php\/|ruby|perl|zgrab|censys|shodan|masscan|nuclei|pingdom|uptime/i;
const GAME_PATH_RE = /^\/games\/([a-z0-9-]+)(?:\/|\/index\.html)?$/i;

let schemaReady = false;

function normalizeTrackedPath(pathname) {
  if (typeof pathname !== "string") return null;
  const clean = pathname.split("?")[0].split("#")[0].trim();
  if (clean === "/" || clean === "/index.html") {
    return "/";
  }
  const match = clean.match(GAME_PATH_RE);
  if (match) {
    return `/games/${match[1].toLowerCase()}/`;
  }
  return null;
}

function getShanghaiDay(nowMs = Date.now()) {
  return new Date(nowMs + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

async function makeVisitorHash(day, request) {
  const ip = request.headers.get("cf-connecting-ip") || "0.0.0.0";
  const ua = (request.headers.get("user-agent") || "").slice(0, 160);
  const input = new TextEncoder().encode(`xinyuan-stats-v1|${day}|${ip}|${ua}`);
  const digest = await crypto.subtle.digest("SHA-256", input);
  return Array.from(new Uint8Array(digest).slice(0, 8))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

async function ensureSchema(db) {
  if (schemaReady) return;
  await db.batch([
    db.prepare(
      "CREATE TABLE IF NOT EXISTS daily_views (day TEXT NOT NULL, path TEXT NOT NULL, views INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, path))"
    ),
    db.prepare(
      "CREATE TABLE IF NOT EXISTS daily_visitors (day TEXT NOT NULL, visitor_hash TEXT NOT NULL, PRIMARY KEY (day, visitor_hash))"
    ),
    db.prepare(
      "CREATE TABLE IF NOT EXISTS daily_countries (day TEXT NOT NULL, country TEXT NOT NULL, views INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (day, country))"
    ),
    db.prepare(
      "CREATE TABLE IF NOT EXISTS daily_country_visitors (day TEXT NOT NULL, country TEXT NOT NULL, visitor_hash TEXT NOT NULL, PRIMARY KEY (day, country, visitor_hash))"
    ),
  ]);
  schemaReady = true;
}

function isSameOriginBrowserRequest(request) {
  const reqUrl = new URL(request.url);
  const origin = request.headers.get("origin");
  const referer = request.headers.get("referer");
  const secFetchSite = (request.headers.get("sec-fetch-site") || "").toLowerCase();

  // If browser sent Sec-Fetch-Site, require same-origin
  if (secFetchSite && secFetchSite !== "same-origin") {
    return false;
  }

  // Must carry a matching Origin or Referer for our own site
  let matchedOrigin = false;
  if (origin) {
    matchedOrigin = origin === reqUrl.origin;
  } else if (referer) {
    try {
      matchedOrigin = new URL(referer).origin === reqUrl.origin;
    } catch (_) {
      matchedOrigin = false;
    }
  }
  if (!matchedOrigin) {
    return false;
  }

  const ua = request.headers.get("user-agent") || "";
  if (!ua || ua.length < 20 || BOT_UA_RE.test(ua)) {
    return false;
  }

  // Real browsers always send Accept-Language
  if (!request.headers.get("accept-language")) {
    return false;
  }

  return true;
}

async function recordVisit(db, request, path) {
  try {
    await ensureSchema(db);
    const day = getShanghaiDay();
    const visitorHash = await makeVisitorHash(day, request);
    const rawCountry =
      request.cf && typeof request.cf.country === "string"
        ? request.cf.country.trim().toUpperCase()
        : "";
    const country = /^[A-Z]{2}$/.test(rawCountry) ? rawCountry : "ZZ";

    await db.batch([
      db
        .prepare(
          "INSERT INTO daily_views (day, path, views) VALUES (?, ?, 1) ON CONFLICT(day, path) DO UPDATE SET views = views + 1"
        )
        .bind(day, path),
      db
        .prepare("INSERT OR IGNORE INTO daily_visitors (day, visitor_hash) VALUES (?, ?)")
        .bind(day, visitorHash),
      db
        .prepare(
          "INSERT INTO daily_countries (day, country, views) VALUES (?, ?, 1) ON CONFLICT(day, country) DO UPDATE SET views = views + 1"
        )
        .bind(day, country),
      db
        .prepare(
          "INSERT OR IGNORE INTO daily_country_visitors (day, country, visitor_hash) VALUES (?, ?, ?)"
        )
        .bind(day, country, visitorHash),
    ]);
  } catch (err) {
    console.error("stats hit write error:", err);
  }
}

export async function onRequestPost(context) {
  const { request, env } = context;

  if (!env || !env.STATS_DB) {
    return new Response(null, { status: 204 });
  }

  if (!isSameOriginBrowserRequest(request)) {
    return new Response(null, { status: 204 });
  }

  let body;
  try {
    body = await request.json();
  } catch (_) {
    return new Response(null, { status: 400 });
  }

  const trackedPath = normalizeTrackedPath(body && body.path);
  if (!trackedPath) {
    return new Response(null, { status: 204 });
  }

  context.waitUntil(recordVisit(env.STATS_DB, request, trackedPath));
  return new Response(null, {
    status: 204,
    headers: { "cache-control": "no-store" },
  });
}
