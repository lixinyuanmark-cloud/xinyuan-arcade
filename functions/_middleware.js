// Cloudflare Pages Functions middleware: injects a tiny JS beacon into tracked HTML pages
// so only real browsers executing JavaScript report visits to POST /api/hit (filtering out CT-log & HTTP scanners).

const GAME_PATH_RE = /^\/games\/([a-z0-9-]+)(?:\/|\/index\.html)?$/i;

const BEACON_SCRIPT = `<script>(function(){try{if(document.visibilityState==="prerender")return;var s=window.screen||{};if(!(s.width>0&&s.height>0))return;var p=location.pathname;if(p==="/index.html")p="/";fetch("/api/hit",{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({path:p}),keepalive:true,credentials:"same-origin"}).catch(function(){});}catch(e){}})();</script>`;

function isTrackedPage(pathname) {
  return pathname === "/" || pathname === "/index.html" || GAME_PATH_RE.test(pathname);
}

export async function onRequest(context) {
  const { request } = context;
  const response = await context.next();

  if (request.method !== "GET" || response.status !== 200) {
    return response;
  }

  const url = new URL(request.url);
  if (!isTrackedPage(url.pathname)) {
    return response;
  }

  const contentType = (response.headers.get("content-type") || "").toLowerCase();
  if (!contentType.includes("text/html")) {
    return response;
  }

  return new HTMLRewriter()
    .on("body", {
      element(el) {
        el.append(BEACON_SCRIPT, { html: true });
      },
    })
    .transform(response);
}
