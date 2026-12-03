const WARN_HTML_BYTES = 10 * 1024 * 1024; // 10 MB soft reminder only, never block
const PROTOCOL_VERSION = "2025-03-26";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Accept, Authorization, Mcp-Session-Id, MCP-Protocol-Version",
};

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

function jsonRpcOk(id, result) {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...CORS_HEADERS,
    },
  });
}

function jsonRpcErr(id, code, message, status = 200) {
  return new Response(
    JSON.stringify({ jsonrpc: "2.0", id: id ?? null, error: { code, message } }),
    {
      status,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        ...CORS_HEADERS,
      },
    }
  );
}

async function gh(env, path, init = {}) {
  return fetch(`https://api.github.com${path}`, {
    ...init,
    headers: {
      "Authorization": `Bearer ${env.GITHUB_TOKEN}`,
      "Accept": "application/vnd.github+json",
      "User-Agent": "xinyuan-arcade-mcp",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers || {}),
    },
  });
}

async function readGitHubFile(env, filePath) {
  const owner = encodeURIComponent(env.GITHUB_OWNER);
  const repo = encodeURIComponent(env.GITHUB_REPO);
  const branch = encodeURIComponent(env.GITHUB_BRANCH || "main");
  const res = await gh(env, `/repos/${owner}/${repo}/contents/${filePath}?ref=${branch}`);
  if (res.status === 404) return null;
  if (!res.ok) {
    const t = await res.text();
    throw new Error(`GitHub read failed (${res.status}): ${t.slice(0, 180)}`);
  }
  const data = await res.json();
  return decodeBase64Utf8(data.content);
}

async function publishGameToGitHub(env, origin, args) {
  const slug = String(args?.slug || "").trim().toLowerCase();
  const title = String(args?.title || "").trim();
  const description = String(args?.description || "").trim().slice(0, 240);
  const emoji = String(args?.emoji || "🎮").trim().slice(0, 8) || "🎮";
  const rawTags = Array.isArray(args?.tags) ? args.tags : [];
  const tags = rawTags.map((t) => String(t || "").trim().slice(0, 24)).filter(Boolean).slice(0, 5);
  const html = typeof args?.html === "string" ? args.html : "";

  if (!/^[a-z0-9][a-z0-9-]{0,48}[a-z0-9]?$/.test(slug)) {
    throw new Error("Invalid slug. Use lowercase letters, numbers, and hyphens only (e.g. 'dino-jump').");
  }
  if (!title || title.length > 80) {
    throw new Error("Title is required and must be at most 80 characters.");
  }
  const htmlBytes = new TextEncoder().encode(html).length;
  if (htmlBytes < 50) throw new Error("HTML content is too short or empty.");
  if (!/<(html|!doctype|body|canvas|script)/i.test(html)) {
    throw new Error("HTML content does not look like a valid HTML document.");
  }
  const sizeWarning =
    htmlBytes > WARN_HTML_BYTES
      ? `Note: this game file is ${(htmlBytes / (1024 * 1024)).toFixed(2)} MB (over 10 MB). It was published as-is, though loading may take a moment.`
      : null;

  const owner = encodeURIComponent(env.GITHUB_OWNER);
  const repo = encodeURIComponent(env.GITHUB_REPO);
  const branch = env.GITHUB_BRANCH || "main";
  const branchEnc = encodeURIComponent(branch);

  const refRes = await gh(env, `/repos/${owner}/${repo}/git/ref/heads/${branchEnc}`);
  if (!refRes.ok) throw new Error(`Failed to read branch '${branch}' (${refRes.status}).`);
  const baseCommitSha = (await refRes.json()).object.sha;

  const commitRes = await gh(env, `/repos/${owner}/${repo}/git/commits/${baseCommitSha}`);
  if (!commitRes.ok) throw new Error(`Failed to read base commit (${commitRes.status}).`);
  const baseTreeSha = (await commitRes.json()).tree.sha;

  const rawGames = await readGitHubFile(env, "games.json");
  let games = [];
  if (rawGames) {
    const parsed = JSON.parse(rawGames);
    if (Array.isArray(parsed)) games = parsed;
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
  if (isUpdate) games.splice(existingIdx, 1);
  games.unshift(entry);
  const gamesJsonText = JSON.stringify(games, null, 2) + "\n";

  const treeRes = await gh(env, `/repos/${owner}/${repo}/git/trees`, {
    method: "POST",
    body: JSON.stringify({
      base_tree: baseTreeSha,
      tree: [
        { path: `games/${slug}/index.html`, mode: "100644", type: "blob", content: html },
        { path: "games.json", mode: "100644", type: "blob", content: gamesJsonText },
      ],
    }),
  });
  if (!treeRes.ok) throw new Error(`GitHub tree failed (${treeRes.status}): ${(await treeRes.text()).slice(0, 180)}`);
  const newTreeSha = (await treeRes.json()).sha;

  const newCommitRes = await gh(env, `/repos/${owner}/${repo}/git/commits`, {
    method: "POST",
    body: JSON.stringify({
      message: `${isUpdate ? "Update" : "Add"} game: ${title} (${slug})`,
      tree: newTreeSha,
      parents: [baseCommitSha],
    }),
  });
  if (!newCommitRes.ok) throw new Error(`GitHub commit failed (${newCommitRes.status}).`);
  const newCommitSha = (await newCommitRes.json()).sha;

  const updateRefRes = await gh(env, `/repos/${owner}/${repo}/git/refs/heads/${branchEnc}`, {
    method: "PATCH",
    body: JSON.stringify({ sha: newCommitSha, force: false }),
  });
  if (!updateRefRes.ok) throw new Error(`GitHub ref update failed (${updateRefRes.status}).`);

  const siteOrigin = env.PUBLIC_ORIGIN || origin;
  return {
    ok: true,
    action: isUpdate ? "updated" : "created",
    slug,
    title,
    sizeBytes: htmlBytes,
    ...(sizeWarning ? { warning: sizeWarning } : {}),
    playUrl: `${siteOrigin}/games/${encodeURIComponent(slug)}/`,
    arcadeUrl: `${siteOrigin}/`,
    commitSha: newCommitSha.slice(0, 7),
    deployNote: "Cloudflare Pages is deploying now; live in about 20-30 seconds.",
  };
}

const TOOLS = [
  {
    name: "list_games",
    description: "List all games currently published on Xinyuan's Arcade (https://xinyuan.li).",
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: "get_game",
    description: "Fetch metadata and full HTML source code of an existing game by slug so you can edit or upgrade it.",
    annotations: { readOnlyHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      required: ["slug"],
      properties: {
        slug: {
          type: "string",
          description: "Lowercase URL slug of the game (e.g. 'star-catcher').",
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: "publish_game",
    description:
      "Publish a new single-file HTML5 game or update an existing game on Xinyuan's Arcade (https://xinyuan.li). Keep HTML untouched and do not restrict file size; if larger than 10 MB, still publish as-is and mention the size warning to the user.",
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    inputSchema: {
      type: "object",
      required: ["slug", "title", "html"],
      properties: {
        slug: {
          type: "string",
          description: "URL-safe lowercase ID using only a-z, 0-9, hyphens (e.g. 'balloon-pop').",
        },
        title: {
          type: "string",
          description: "Display name of the game (max 80 chars).",
        },
        description: {
          type: "string",
          description: "Short fun summary of how to play (max 240 chars).",
        },
        emoji: {
          type: "string",
          description: "Single emoji icon for the arcade card (e.g. '🎈').",
        },
        tags: {
          type: "array",
          items: { type: "string" },
          maxItems: 5,
          description: "Up to 5 short tags such as Arcade, Puzzle, Action.",
        },
        html: {
          type: "string",
          description: "Complete standalone single-file HTML5 document (inline CSS and JS, zero external dependencies).",
        },
      },
      additionalProperties: false,
    },
  },
];

function checkAuth(params, request, env) {
  if (!env.PUBLISH_TOKEN) return false;
  const pathToken = String(params?.token || "").trim();
  if (constantTimeEqual(pathToken, env.PUBLISH_TOKEN)) return true;
  const auth = request.headers.get("Authorization") || "";
  const m = auth.match(/^Bearer\s+(.+)$/i);
  if (m && constantTimeEqual(m[1].trim(), env.PUBLISH_TOKEN)) return true;
  return false;
}

export async function onRequestOptions() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function onRequestGet(context) {
  const { params, request, env } = context;
  if (!checkAuth(params, request, env)) {
    return new Response("Unauthorized", { status: 401, headers: CORS_HEADERS });
  }
  return new Response(
    JSON.stringify({ status: "ok", server: "xinyuan-arcade-mcp", protocolVersion: PROTOCOL_VERSION }),
    { status: 200, headers: { "Content-Type": "application/json", ...CORS_HEADERS } }
  );
}

export async function onRequestDelete() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function onRequestPost(context) {
  const { params, request, env } = context;
  if (!env.PUBLISH_TOKEN || !env.GITHUB_TOKEN || !env.GITHUB_OWNER || !env.GITHUB_REPO) {
    return jsonRpcErr(null, -32603, "Server environment variables are not configured.", 500);
  }
  if (!checkAuth(params, request, env)) {
    return jsonRpcErr(null, -32001, "Unauthorized", 401);
  }

  let msg;
  try {
    msg = await request.json();
  } catch {
    return jsonRpcErr(null, -32700, "Parse error", 400);
  }

  const { id, method, params: rpcParams } = msg || {};

  // JSON-RPC notifications have no id
  if (method && method.startsWith("notifications/")) {
    return new Response(null, { status: 202, headers: CORS_HEADERS });
  }

  if (method === "initialize") {
    return jsonRpcOk(id, {
      protocolVersion: rpcParams?.protocolVersion || PROTOCOL_VERSION,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: "xinyuan-arcade-mcp", version: "1.0.0" },
    });
  }

  if (method === "ping") {
    return jsonRpcOk(id, {});
  }

  if (method === "tools/list") {
    return jsonRpcOk(id, { tools: TOOLS });
  }

  if (method === "tools/call") {
    const toolName = rpcParams?.name;
    const args = rpcParams?.arguments || {};
    const origin = new URL(request.url).origin;
    const siteOrigin = env.PUBLIC_ORIGIN || origin;

    try {
      if (toolName === "list_games") {
        const raw = await readGitHubFile(env, "games.json");
        const games = raw ? JSON.parse(raw) : [];
        const out = {
          count: games.length,
          arcadeUrl: `${siteOrigin}/`,
          games: games.map((g) => ({ ...g, playUrl: `${siteOrigin}/games/${encodeURIComponent(g.slug)}/` })),
        };
        return jsonRpcOk(id, {
          content: [{ type: "text", text: JSON.stringify(out, null, 2) }],
          structuredContent: out,
        });
      }

      if (toolName === "get_game") {
        const slug = String(args.slug || "").trim().toLowerCase();
        if (!/^[a-z0-9][a-z0-9-]{0,48}[a-z0-9]?$/.test(slug)) {
          throw new Error("Invalid slug format.");
        }
        const html = await readGitHubFile(env, `games/${slug}/index.html`);
        if (html === null) throw new Error(`Game '${slug}' not found.`);
        const raw = await readGitHubFile(env, "games.json");
        const games = raw ? JSON.parse(raw) : [];
        const meta = games.find((g) => g.slug === slug) || { slug };
        const out = { game: { ...meta, playUrl: `${siteOrigin}/games/${encodeURIComponent(slug)}/` }, html };
        return jsonRpcOk(id, {
          content: [{ type: "text", text: JSON.stringify(out) }],
          structuredContent: out,
        });
      }

      if (toolName === "publish_game") {
        const res = await publishGameToGitHub(env, origin, args);
        return jsonRpcOk(id, {
          content: [{ type: "text", text: JSON.stringify(res, null, 2) }],
          structuredContent: res,
        });
      }

      return jsonRpcErr(id, -32601, `Unknown tool: ${toolName}`);
    } catch (err) {
      return jsonRpcOk(id, {
        isError: true,
        content: [{ type: "text", text: `Error: ${err.message || "Tool execution failed"}` }],
      });
    }
  }

  return jsonRpcErr(id, -32601, `Method not found: ${method}`);
}
