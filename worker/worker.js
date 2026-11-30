// Cloudflare Worker для «Де дивитися»: шукає фільм на MEGOGO і Takflix
// та повертає короткий JSON. Потрібен, бо ці сайти не дозволяють
// звертатися до себе напряму з браузера (CORS).
//
// GET /megogo?q=Назва  -> { items: [{ title, year, rule, url }] }
// GET /takflix?q=Назва -> { items: [{ title, year, url }] }

const ALLOWED_ORIGINS = ["https://groomhroom-app.github.io"];
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

const decode = (s) => String(s || "")
  .replace(/&laquo;/g, "«").replace(/&raquo;/g, "»").replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
  .replace(/&amp;/g, "&").replace(/&nbsp;/g, " ").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).trim();

async function megogo(q) {
  const url = `https://megogo.net/ua/films/main?q=${encodeURIComponent(q)}&view_type=list&ajax=true&widget=widget_7`;
  const r = await fetch(url, { headers: { "user-agent": UA, accept: "application/json", "accept-language": "uk" } });
  if (!r.ok) throw new Error("megogo " + r.status);
  const html = (await r.json())?.data?.widgets?.widget_7?.html || "";
  const items = [];
  for (const chunk of html.split(/(?=<div[^>]*\bvideoItem\b)/).slice(1)) {
    const tag = (chunk.match(/^<div[^>]*>/) || [""])[0];
    const title = decode((tag.match(/data-title="([^"]*)"/) || [])[1]);
    if (!title) continue;
    items.push({
      title,
      rule: (tag.match(/data-vod-rule="([^"]*)"/) || [])[1] || "",
      year: ((chunk.match(/class="video-year"[^>]*>\s*(\d{4})/) || [])[1]) || "",
      url: "https://megogo.net" + ((chunk.match(/href="(\/ua\/view\/[^"?#]+)/) || [])[1] || "/ua"),
    });
    if (items.length >= 20) break;
  }
  return items;
}

async function takflix(q) {
  const r = await fetch(`https://takflix.com/uk/search?query=${encodeURIComponent(q)}`, { headers: { "user-agent": UA, "accept-language": "uk" } });
  if (!r.ok) throw new Error("takflix " + r.status);
  const html = await r.text();
  const items = [];
  for (const chunk of html.split(/(?=<article\b)/).slice(1)) {
    const path = (chunk.match(/about="(\/uk\/films\/[^"]+)"/) || [])[1];
    if (!path) continue;
    items.push({
      title: decode((chunk.match(/card-search-result__title">\s*<a[^>]*>([^<]+)</) || [])[1]),
      year: (chunk.match(/(\d{4})\s*рік/) || [])[1] || "",
      url: "https://takflix.com" + path,
    });
    if (items.length >= 20) break;
  }
  return items;
}

export default {
  async fetch(request, env, ctx) {
    const origin = request.headers.get("origin") || "";
    const cors = {
      "access-control-allow-origin": ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
      "access-control-allow-methods": "GET, OPTIONS",
      vary: "origin",
    };
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });

    const url = new URL(request.url);
    if (url.pathname === "/debug") {
      const q = encodeURIComponent(url.searchParams.get("q") || "Дюна");
      const variants = {
        base: [`https://megogo.net/ua/films/main?q=${q}&view_type=list&ajax=true&widget=widget_7`, {}],
        xrw: [`https://megogo.net/ua/films/main?q=${q}&view_type=list&ajax=true&widget=widget_7`, { "x-requested-with": "XMLHttpRequest" }],
        xrwRef: [`https://megogo.net/ua/films/main?q=${q}&view_type=list&ajax=true&widget=widget_7`, { "x-requested-with": "XMLHttpRequest", referer: "https://megogo.net/ua/films/main" }],
        search: [`https://megogo.net/ua/search-extended?q=${q}`, {}],
      };
      const out = { colo: request.cf?.colo };
      for (const [k, [u, h]] of Object.entries(variants)) {
        try {
          const r = await fetch(u, { headers: { "user-agent": UA, accept: k === "search" ? "text/html" : "application/json", "accept-language": "uk", ...h } });
          const t = await r.text();
          let w = null; try { w = Object.keys(JSON.parse(t).data?.widgets || {}); } catch {}
          out[k] = { s: r.status, len: t.length, widgets: w, videoItems: (t.match(/videoItem/g) || []).length, views: (t.match(/\/ua\/view\/\d+/g) || []).length };
        } catch (e) { out[k] = String(e); }
      }
      return new Response(JSON.stringify(out), { headers: { ...cors, "content-type": "application/json" } });
    }
    const q = (url.searchParams.get("q") || "").trim().slice(0, 120);
    const fn = { "/megogo": megogo, "/takflix": takflix }[url.pathname];
    if (!fn) return new Response(JSON.stringify({ ok: true, service: "de-dyvytysia" }), { headers: { ...cors, "content-type": "application/json" } });
    if (!q) return new Response(JSON.stringify({ items: [] }), { headers: { ...cors, "content-type": "application/json" } });

    // Кеш на 6 годин, щоб не навантажувати сайти
    const cache = caches.default;
    const key = new Request(`https://cache.local${url.pathname}?q=${encodeURIComponent(q.toLowerCase())}`);
    let res = await cache.match(key);
    if (!res) {
      try {
        const items = await fn(q);
        res = new Response(JSON.stringify({ items }), { headers: { "content-type": "application/json", "cache-control": "max-age=21600" } });
        ctx.waitUntil(cache.put(key, res.clone()));
      } catch (e) {
        return new Response(JSON.stringify({ error: String(e.message || e) }), { status: 502, headers: { ...cors, "content-type": "application/json" } });
      }
    }
    const out = new Response(res.body, res);
    for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
    return out;
  },
};
