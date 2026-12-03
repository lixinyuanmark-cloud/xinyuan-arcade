// GET /api/stats?days=14 — Returns aggregate site visit & game play statistics from D1 (STATS_DB)

const SHANGHAI_OFFSET_MS = 8 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;

let schemaReady = false;

function getShanghaiDay(nowMs = Date.now()) {
  return new Date(nowMs + SHANGHAI_OFFSET_MS).toISOString().slice(0, 10);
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

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

export async function onRequestGet(context) {
  const { request, env } = context;

  if (!env || !env.STATS_DB) {
    return jsonResponse({ ok: false, error: "Analytics database (STATS_DB) is not configured." }, 503);
  }

  const url = new URL(request.url);
  const rawDays = Number.parseInt(url.searchParams.get("days") || "14", 10);
  const days = Number.isFinite(rawDays) ? Math.min(90, Math.max(1, rawDays)) : 14;

  const nowMs = Date.now();
  const today = getShanghaiDay(nowMs);
  const startDay = getShanghaiDay(nowMs - (days - 1) * DAY_MS);

  try {
    await ensureSchema(env.STATS_DB);

    const results = await env.STATS_DB.batch([
      env.STATS_DB.prepare(
        "SELECT COALESCE(SUM(views), 0) AS totalViews, COALESCE(SUM(CASE WHEN path = '/' THEN views ELSE 0 END), 0) AS homeViews, COALESCE(SUM(CASE WHEN path LIKE '/games/%' THEN views ELSE 0 END), 0) AS gamePlays FROM daily_views"
      ),
      env.STATS_DB.prepare(
        "SELECT COALESCE(SUM(views), 0) AS todayViews, COALESCE(SUM(CASE WHEN path = '/' THEN views ELSE 0 END), 0) AS todayHomeViews, COALESCE(SUM(CASE WHEN path LIKE '/games/%' THEN views ELSE 0 END), 0) AS todayGamePlays FROM daily_views WHERE day = ?"
      ).bind(today),
      env.STATS_DB.prepare("SELECT COUNT(*) AS todayVisitors FROM daily_visitors WHERE day = ?").bind(today),
      env.STATS_DB.prepare("SELECT COUNT(*) AS totalVisitors FROM daily_visitors"),
      env.STATS_DB.prepare(
        "SELECT day, SUM(views) AS views, SUM(CASE WHEN path LIKE '/games/%' THEN views ELSE 0 END) AS gamePlays FROM daily_views WHERE day >= ? GROUP BY day ORDER BY day ASC"
      ).bind(startDay),
      env.STATS_DB.prepare(
        "SELECT day, COUNT(*) AS visitors FROM daily_visitors WHERE day >= ? GROUP BY day ORDER BY day ASC"
      ).bind(startDay),
      env.STATS_DB.prepare(
        "SELECT path, SUM(views) AS plays, SUM(CASE WHEN day = ? THEN views ELSE 0 END) AS todayPlays FROM daily_views WHERE path LIKE '/games/%' GROUP BY path ORDER BY plays DESC, path ASC"
      ).bind(today),
      env.STATS_DB.prepare(
        "SELECT country, COUNT(*) AS visitors FROM daily_country_visitors GROUP BY country ORDER BY visitors DESC, country ASC LIMIT 12"
      ),
    ]);

    const allTotals = (results[0].results && results[0].results[0]) || {};
    const todayTotals = (results[1].results && results[1].results[0]) || {};
    const todayVisitorRow = (results[2].results && results[2].results[0]) || {};
    const allVisitorRow = (results[3].results && results[3].results[0]) || {};

    const viewsByDay = new Map();
    for (const row of results[4].results || []) {
      viewsByDay.set(row.day, {
        views: Number(row.views) || 0,
        gamePlays: Number(row.gamePlays) || 0,
      });
    }

    const visitorsByDay = new Map();
    for (const row of results[5].results || []) {
      visitorsByDay.set(row.day, Number(row.visitors) || 0);
    }

    const daily = [];
    for (let i = days - 1; i >= 0; i -= 1) {
      const dayStr = getShanghaiDay(nowMs - i * DAY_MS);
      const v = viewsByDay.get(dayStr) || { views: 0, gamePlays: 0 };
      daily.push({
        day: dayStr,
        views: v.views,
        gamePlays: v.gamePlays,
        visitors: visitorsByDay.get(dayStr) || 0,
      });
    }

    const games = (results[6].results || []).map((row) => {
      const match = String(row.path || "").match(/^\/games\/([^/]+)\/?$/);
      return {
        slug: match ? match[1] : row.path,
        path: row.path,
        plays: Number(row.plays) || 0,
        todayPlays: Number(row.todayPlays) || 0,
      };
    });

    const countries = (results[7].results || []).map((row) => ({
      country: row.country || "ZZ",
      visitors: Number(row.visitors) || 0,
    }));

    return jsonResponse({
      ok: true,
      days,
      today,
      timezone: "UTC+8",
      updatedAt: new Date(nowMs).toISOString(),
      summary: {
        totalViews: Number(allTotals.totalViews) || 0,
        homeViews: Number(allTotals.homeViews) || 0,
        gamePlays: Number(allTotals.gamePlays) || 0,
        todayViews: Number(todayTotals.todayViews) || 0,
        todayHomeViews: Number(todayTotals.todayHomeViews) || 0,
        todayGamePlays: Number(todayTotals.todayGamePlays) || 0,
        todayVisitors: Number(todayVisitorRow.todayVisitors) || 0,
        totalVisitors: Number(allVisitorRow.totalVisitors) || 0,
      },
      daily,
      games,
      countries,
    });
  } catch (err) {
    console.error("stats api error:", err);
    return jsonResponse({ ok: false, error: "Failed to load analytics data." }, 500);
  }
}
