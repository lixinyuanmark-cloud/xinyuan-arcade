const WARN_HTML_BYTES = 10 * 1024 * 1024; // 10 MB soft reminder only, never block

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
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

function constantTimeEqual(a, b) {
  const enc = new TextEncoder();
  const ba = enc.encode(String(a || ""));
  const bb = enc.encode(String(b || ""));
  if (ba.length !== bb.length || ba.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < ba.length; i++) diff |= ba[i] ^ bb[i];
  return diff === 0;
}

function decodeBase64Utf8(b64) {
  const clean = String(b64 || "").replace(/\s+/g, "");
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder("utf-8").decode(bytes);
}

async function gh(env, path, init = {}) {
  const res = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers: {
      "Authorization": `Bearer ${env.GITHUB_TOKEN}`,
      "Accept": "application/vnd.github+json",
      "User-Agent": "xinyuan-arcade-pages",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers || {}),
    },
  });
  return res;
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function onRequestPost(context) {
  const { request, env } = context;

  if (!env.PUBLISH_TOKEN || !env.GITHUB_TOKEN || !env.GITHUB_OWNER || !env.GITHUB_REPO) {
    return jsonResponse({ error: "Server environment variables are not configured." }, 500);
  }

  const auth = request.headers.get("Authorization") || "";
  const match = auth.match(/^Bearer\s+(.+)$/i);
  const providedToken = match ? match[1].trim() : "";
  if (!constantTimeEqual(providedToken, env.PUBLISH_TOKEN)) {
    return jsonResponse({ error: "Unauthorized: invalid publish token." }, 401);
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse({ error: "Invalid JSON request body." }, 400);
  }

  const slug = String(payload.slug || "").trim().toLowerCase();
  const title = String(payload.title || "").trim();
  const description = String(payload.description || "").trim().slice(0, 240);
  const emoji = String(payload.emoji || "🎮").trim().slice(0, 8) || "🎮";
  const rawTags = Array.isArray(payload.tags) ? payload.tags : [];
  const tags = rawTags
    .map((t) => String(t || "").trim().slice(0, 24))
    .filter(Boolean)
    .slice(0, 5);
  const html = typeof payload.html === "string" ? payload.html : "";

  if (!/^[a-z0-9][a-z0-9-]{0,48}[a-z0-9]?$/.test(slug)) {
    return jsonResponse(
      { error: "Invalid slug. Use only lowercase letters, numbers, and hyphens (e.g. 'space-shooter')." },
      400
    );
  }
  if (!title || title.length > 80) {
    return jsonResponse({ error: "Title is required and must be at most 80 characters." }, 400);
  }
  const htmlBytes = new TextEncoder().encode(html).length;
  if (htmlBytes < 50) {
    return jsonResponse({ error: "HTML content is too short or empty." }, 400);
  }
  if (!/<(html|!doctype|body|canvas|script)/i.test(html)) {
    return jsonResponse({ error: "HTML content does not look like a valid HTML document." }, 400);
  }
  const sizeWarning =
    htmlBytes > WARN_HTML_BYTES
      ? `Note: this game file is ${(htmlBytes / (1024 * 1024)).toFixed(2)} MB (over 10 MB). It was published as-is, though loading may take a moment.`
      : null;

  const owner = encodeURIComponent(env.GITHUB_OWNER);
  const repo = encodeURIComponent(env.GITHUB_REPO);
  const branch = env.GITHUB_BRANCH || "main";
  const branchEnc = encodeURIComponent(branch);

  try {
    // 1. Get latest commit on target branch
    const refRes = await gh(env, `/repos/${owner}/${repo}/git/ref/heads/${branchEnc}`);
    if (!refRes.ok) {
      return jsonResponse({ error: `Failed to read branch '${branch}' (${refRes.status}).` }, 502);
    }
    const baseCommitSha = (await refRes.json()).object.sha;

    const commitRes = await gh(env, `/repos/${owner}/${repo}/git/commits/${baseCommitSha}`);
    if (!commitRes.ok) {
      return jsonResponse({ error: `Failed to read base commit (${commitRes.status}).` }, 502);
    }
    const baseTreeSha = (await commitRes.json()).tree.sha;

    // 2. Read current games.json and upsert this game entry
    let games = [];
    const gamesRes = await gh(env, `/repos/${owner}/${repo}/contents/games.json?ref=${branchEnc}`);
    if (gamesRes.ok) {
      const gamesData = await gamesRes.json();
      const parsed = JSON.parse(decodeBase64Utf8(gamesData.content));
      if (Array.isArray(parsed)) games = parsed;
    } else if (gamesRes.status !== 404) {
      return jsonResponse({ error: `Failed to read games.json (${gamesRes.status}).` }, 502);
    }

    const today = new Date().toISOString().slice(0, 10);
    const entry = {
      slug,
      title,
      description: description || "Made with ChatGPT for Xinyuan's Arcade!",
      emoji,
      tags: tags.length ? tags : ["Game"],
      updatedAt: today,
    };

    const existingIdx = games.findIndex((g) => g.slug === slug);
    const isUpdate = existingIdx >= 0;
    if (isUpdate) {
      games.splice(existingIdx, 1);
    }
    games.unshift(entry);

    const gamesJsonText = JSON.stringify(games, null, 2) + "\n";

    // 3. Create one atomic tree containing both games/<slug>/index.html and games.json
    const treeRes = await gh(env, `/repos/${owner}/${repo}/git/trees`, {
      method: "POST",
      body: JSON.stringify({
        base_tree: baseTreeSha,
        tree: [
          {
            path: `games/${slug}/index.html`,
            mode: "100644",
            type: "blob",
            content: html,
          },
          {
            path: "games.json",
            mode: "100644",
            type: "blob",
            content: gamesJsonText,
          },
        ],
      }),
    });
    if (!treeRes.ok) {
      const errTxt = await treeRes.text();
      return jsonResponse({ error: `GitHub tree creation failed (${treeRes.status}): ${errTxt.slice(0, 200)}` }, 502);
    }
    const newTreeSha = (await treeRes.json()).sha;

    // 4. Create commit
    const newCommitRes = await gh(env, `/repos/${owner}/${repo}/git/commits`, {
      method: "POST",
      body: JSON.stringify({
        message: `${isUpdate ? "Update" : "Add"} game: ${title} (${slug})`,
        tree: newTreeSha,
        parents: [baseCommitSha],
      }),
    });
    if (!newCommitRes.ok) {
      const errTxt = await newCommitRes.text();
      return jsonResponse({ error: `GitHub commit failed (${newCommitRes.status}): ${errTxt.slice(0, 200)}` }, 502);
    }
    const newCommitSha = (await newCommitRes.json()).sha;

    // 5. Fast-forward branch ref
    const updateRefRes = await gh(env, `/repos/${owner}/${repo}/git/refs/heads/${branchEnc}`, {
      method: "PATCH",
      body: JSON.stringify({ sha: newCommitSha, force: false }),
    });
    if (!updateRefRes.ok) {
      const errTxt = await updateRefRes.text();
      return jsonResponse({ error: `GitHub ref update failed (${updateRefRes.status}): ${errTxt.slice(0, 200)}` }, 502);
    }

    const origin = new URL(request.url).origin;
    return jsonResponse({
      ok: true,
      action: isUpdate ? "updated" : "created",
      slug,
      title,
      sizeBytes: htmlBytes,
      ...(sizeWarning ? { warning: sizeWarning } : {}),
      playUrl: `${origin}/games/${encodeURIComponent(slug)}/`,
      arcadeUrl: `${origin}/`,
      commitSha: newCommitSha.slice(0, 7),
      deployNote: "Cloudflare Pages is deploying now; the game will be live in about 20-30 seconds.",
    });
  } catch (err) {
    return jsonResponse({ error: err.message || "Unexpected publish error." }, 500);
  }
}
