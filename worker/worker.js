// Cloudflare Worker для «Де дивитися»: шукає фільм на MEGOGO і Takflix
// та повертає короткий JSON. Потрібен, бо ці сайти не дозволяють
// звертатися до себе напряму з браузера (CORS).
//
// GET /megogo?q=Назва  -> { items: [{ title, year, rule, url }] }
// GET /takflix?q=Назва -> { items: [{ title, year, url }] }

const ALLOWED_ORIGINS = ["https://groomhroom-app.github.io"];
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/158.0.0.0 Safari/537.36";

const decode = (s) => String(s || "")
  .replace(/&laquo;/g, "«").replace(/&raquo;/g, "»").replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
  .replace(/&amp;/g, "&").replace(/&nbsp;/g, " ").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).trim();

async function megogo(q) {
  // JSON-віджет MEGOGO з сервера повертає порожньо, тому читаємо звичайну сторінку пошуку
  const r = await fetch(`https://megogo.net/ua/search-extended?q=${encodeURIComponent(q)}`, { headers: { "user-agent": UA, accept: "text/html", "accept-language": "uk" } });
  if (!r.ok) throw new Error("megogo " + r.status);
  const html = await r.text();
  const items = [], seen = new Set();
  for (const chunk of html.split(/(?=<div[^>]*\bvideoItem\b)/).slice(1)) {
    const tag = (chunk.match(/^<div[^>]*>/) || [""])[0];
    const title = decode((tag.match(/data-title="([^"]*)"/) || [])[1]);
    const path = (chunk.match(/href="(\/ua\/view\/[^"?#]+)/) || [])[1];
    if (!title || !path || seen.has(path)) continue;
    seen.add(path);
    items.push({
      title,
      rule: (tag.match(/data-vod-rule="([^"]*)"/) || [])[1] || "",
      year: ((chunk.match(/class="video-year"[^>]*>\s*(\d{4})/) || [])[1]) || "",
      url: "https://megogo.net" + path,
    });
    if (items.length >= 20) break;
  }
  if (!items.length) {
    // діагностика: що саме прийшло (без вмісту сторінки)
    const m = html.match(/<[a-z]+[^>]*videoItem[^>]*>/);
    items.diag = { len: html.length, videoItem: (html.match(/videoItem/g) || []).length,
      firstTagAttrs: m ? [...m[0].matchAll(/\s([a-z-]+)=/g)].map((x) => x[1]) : null,
      firstTagStart: m ? m[0].slice(0, 40) : null };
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
    const q = (url.searchParams.get("q") || "").trim().slice(0, 120);
    if (url.searchParams.get("diag") === "1") {
      const u = `https://megogo.net/ua/search-extended?q=${encodeURIComponent(url.searchParams.get("q") || "Дюна")}`;
      const h = { "user-agent": UA, accept: "text/html", "accept-language": "uk" };
      const m = await fetch(u, { headers: h, redirect: "manual" });
      const f = await fetch(u, { headers: h });
      const t = await f.text();
      const strip = (x) => (x || "").replace(/^https?:\/\/[^/]+/, "");
      return new Response(JSON.stringify({ manualStatus: m.status, location: strip(m.headers.get("location")), setCookie: (m.headers.get("set-cookie") || "").split(";")[0].split("=")[0],
        followStatus: f.status, redirected: f.redirected, finalPath: strip(f.url).split("?")[0], finalHasQ: f.url.includes("q="),
        titleTag: (t.match(/<title>([^<]{0,80})/) || [])[1] }), { headers: { ...cors, "content-type": "application/json" } });
    }
    const fn = { "/megogo": megogo, "/takflix": takflix }[url.pathname];
    if (!fn) return new Response(JSON.stringify({ ok: true, service: "de-dyvytysia" }), { headers: { ...cors, "content-type": "application/json" } });
    if (!q) return new Response(JSON.stringify({ items: [] }), { headers: { ...cors, "content-type": "application/json" } });

    // Кеш на 6 годин, щоб не навантажувати сайти
    const cache = caches.default;
    const key = new Request(`https://cache.local/v2${url.pathname}?q=${encodeURIComponent(q.toLowerCase())}`);
    let res = await cache.match(key);
    if (!res) {
      try {
        const items = await fn(q);
        if (items.diag) return new Response(JSON.stringify({ items: [], diag: items.diag }), { headers: { ...cors, "content-type": "application/json" } });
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
