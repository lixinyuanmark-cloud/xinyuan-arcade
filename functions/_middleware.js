// Cloudflare Pages Functions middleware: privacy-friendly visit counter backed by D1 (STATS_DB)

const BOT_UA_RE = /bot|crawler|spider|slurp|mediapartners|facebookexternalhit|twitterbot|whatsapp|telegrambot|slackbot|discordbot|linkedinbot|pinterest|semrush|ahrefs|mj12bot|dotbot|bytespider|petalbot|gptbot|claudebot|oai-searchbot|applebot|bingpreview/i;
const GAME_PATH_RE = /^\/games\/([a-z0-9-]+)(?:\/|\/index\.html)?$/i;

let schemaReady = false;

function normalizeTrackedPath(pathname) {
  if (pathname === "/" || pathname === "/index.html") {
    return "/";
  }
  const match = pathname.match(GAME_PATH_RE);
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
  ]);
  schemaReady = true;
}

async function recordVisit(db, request, path) {
  try {
    await ensureSchema(db);
    const day = getShanghaiDay();
    const visitorHash = await makeVisitorHash(day, request);
    const rawCountry = request.cf && typeof request.cf.country === "string" ? request.cf.country.trim().toUpperCase() : "";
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
    ]);
  } catch (err) {
    // Never fail a page response if analytics write fails
    console.error("stats middleware write error:", err);
  }
}

export async function onRequest(context) {
  const { request, env } = context;
  const response = await context.next();

  if (request.method !== "GET" || response.status !== 200 || !env || !env.STATS_DB) {
    return response;
  }

  const url = new URL(request.url);
  const trackedPath = normalizeTrackedPath(url.pathname);
  if (!trackedPath) {
    return response;
  }

  const secPurpose = (request.headers.get("sec-purpose") || request.headers.get("purpose") || "").toLowerCase();
  if (secPurpose.includes("prefetch") || secPurpose.includes("prerender")) {
    return response;
  }

  const ua = request.headers.get("user-agent") || "";
  if (BOT_UA_RE.test(ua)) {
    return response;
  }

  const contentType = (response.headers.get("content-type") || "").toLowerCase();
  if (contentType && !contentType.includes("text/html")) {
    return response;
  }

  context.waitUntil(recordVisit(env.STATS_DB, request, trackedPath));
  return response;
}
