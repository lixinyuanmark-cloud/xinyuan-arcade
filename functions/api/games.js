const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization",
};

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...CORS_HEADERS,
    },
  });
}

function decodeBase64Utf8(b64) {
  const clean = String(b64 || "").replace(/\s+/g, "");
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder("utf-8").decode(bytes);
}

async function fetchGitHubFile(env, path) {
  const owner = env.GITHUB_OWNER;
  const repo = env.GITHUB_REPO;
  const branch = env.GITHUB_BRANCH || "main";
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/contents/${path}?ref=${encodeURIComponent(branch)}`;
  const res = await fetch(url, {
    headers: {
      "Authorization": `Bearer ${env.GITHUB_TOKEN}`,
      "Accept": "application/vnd.github+json",
      "User-Agent": "xinyuan-arcade-pages",
      "X-GitHub-Api-Version": "2022-11-28",
    },
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(`GitHub read failed (${res.status}): ${txt.slice(0, 200)}`);
  }
  const data = await res.json();
  return decodeBase64Utf8(data.content);
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function onRequestGet(context) {
  const { request, env } = context;
  if (!env.GITHUB_OWNER || !env.GITHUB_REPO || !env.GITHUB_TOKEN) {
    return jsonResponse({ error: "Server missing GitHub configuration." }, 500);
  }

  try {
    const url = new URL(request.url);
    const slug = (url.searchParams.get("slug") || "").trim().toLowerCase();

    const rawGames = await fetchGitHubFile(env, "games.json");
    const games = rawGames ? JSON.parse(rawGames) : [];

    if (!slug) {
      return jsonResponse({
        count: games.length,
        arcadeUrl: `${url.origin}/`,
        games: games.map((g) => ({
          ...g,
          playUrl: `${url.origin}/games/${encodeURIComponent(g.slug)}/`,
        })),
      });
    }

    if (!/^[a-z0-9][a-z0-9-]{0,48}[a-z0-9]?$/.test(slug)) {
      return jsonResponse({ error: "Invalid slug format." }, 400);
    }

    const html = await fetchGitHubFile(env, `games/${slug}/index.html`);
    if (html === null) {
      return jsonResponse({ error: `Game '${slug}' not found.` }, 404);
    }

    const meta = games.find((g) => g.slug === slug) || { slug };
    return jsonResponse({
      game: { ...meta, playUrl: `${url.origin}/games/${encodeURIComponent(slug)}/` },
      html,
    });
  } catch (err) {
    return jsonResponse({ error: err.message || "Unexpected error" }, 500);
  }
}
