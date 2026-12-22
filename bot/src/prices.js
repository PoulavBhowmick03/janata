// Private page for the shop owner: one medicine at a time, enter the shop price and say
// whether the WhatsApp bot may mention it. Protected by the ADMIN_KEY secret; the page is
// switched off until that secret is set. The key travels in the link after "#", which
// browsers do not send to the server, and then in a request header.
//
// One KV record per item ("p:<item name>"), so two quick saves cannot overwrite each other.
const PREFIX = "p:";

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
});

function authorised(request, env) {
  const key = env.ADMIN_KEY || "";
  const given = request.headers.get("x-admin-key") || "";
  if (key.length < 12 || given.length !== key.length) return false;
  let diff = 0;
  for (let i = 0; i < key.length; i++) diff |= key.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

export async function readDecisions(env) {
  const out = new Map();
  if (!env.STATE.list) return out;
  let cursor;
  do {
    const page = await env.STATE.list({ prefix: PREFIX, cursor });
    for (const k of page.keys) if (k.metadata) out.set(k.name.slice(PREFIX.length), k.metadata);
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
  return out;
}

async function itemList(env, names) {
  const res = await fetch(env.CATALOGUE_URL, { headers: { "Cache-Control": "no-cache" } });
  if (!res.ok) throw new Error("catalogue fetch failed: " + res.status);
  const catalogue = await res.json();
  const wanted = new Set(names);
  const found = new Map();
  for (const it of catalogue.items) {
    if (!wanted.has(it[0])) continue;
    found.set(it[0], { name: it[0], company: it[1] >= 0 ? catalogue.companies[it[1]] : "", inStock: !!it[2], mrp: it[4] || 0 });
  }
  return names.filter((n) => found.has(n)).map((n) => found.get(n));
}

export async function handlePrices(request, env, ctx, names, onHidden) {
  const path = new URL(request.url).pathname;
  if (path === "/prices" && request.method === "GET") {
    return new Response(PAGE, { headers: {
      "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex", "Referrer-Policy": "no-referrer",
    } });
  }
  if (!authorised(request, env)) return json({ error: "wrong key" }, 401);

  if (path === "/prices/data" && request.method === "GET") {
    const [items, done] = await Promise.all([itemList(env, names), readDecisions(env)]);
    return json({ items: items.map((i) => ({ ...i, saved: done.get(i.name) || null })) });
  }
  if (path === "/prices/save" && request.method === "POST") {
    let body;
    try { body = await request.json(); } catch (e) { return json({ error: "bad request" }, 400); }
    const { name, ok, price } = body || {};
    if (!names.includes(name) || typeof ok !== "boolean") return json({ error: "bad item" }, 400);
    if (price !== null && !(typeof price === "number" && price > 0 && price < 100000)) return json({ error: "bad price" }, 400);
    if (price !== null) {
      const [item] = await itemList(env, [name]);
      if (item && item.mrp > 0 && price > item.mrp) return json({ error: "price is above MRP" }, 400);
    }
    const record = { ok, price, at: new Date().toISOString() };
    await env.STATE.put(PREFIX + name, JSON.stringify(record), { metadata: record });
    if (!ok && onHidden) ctx.waitUntil(onHidden());
    return json({ saved: record });
  }
  return json({ error: "not found" }, 404);
}

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Janata Pharmacy prices</title>
<style>
body{font-family:system-ui,sans-serif;margin:0;padding:16px;max-width:460px;margin:auto;color:#111;background:#fff}
h1{font-size:18px}#name{font-size:24px;font-weight:700;margin:12px 0 4px}.muted{color:#555;font-size:14px}
input{font-size:28px;width:100%;box-sizing:border-box;padding:12px;margin:8px 0;border:2px solid #888;border-radius:8px}
button{font-size:18px;width:100%;padding:14px;margin:6px 0;border:0;border-radius:8px;background:#e8e8e8;color:#111}
button.yes{background:#146c2e;color:#fff}button.no{background:#a4161a;color:#fff}#msg{min-height:22px;color:#a4161a}
</style></head><body>
<h1>Janata Pharmacy: shop prices</h1><div class="muted" id="progress">Loading...</div>
<div id="card" hidden>
<div id="name"></div><div class="muted" id="info"></div>
<p>Shop price in rupees (leave empty if you give no discount)</p>
<input id="price" type="number" inputmode="decimal" step="0.01" min="0">
<button class="yes" id="yes">Save. OK to show on WhatsApp</button>
<button class="no" id="no">Do NOT show on WhatsApp</button>
<button id="skip">Skip</button><button id="back">Back</button>
</div><div id="msg"></div>
<script>
const $ = (id) => document.getElementById(id);
let key = new URLSearchParams(location.hash.slice(1)).get("key");
try { if (key) localStorage.setItem("k", key); else key = localStorage.getItem("k"); } catch (e) {}
if (location.hash) history.replaceState(null, "", location.pathname);
let items = [], i = 0, busy = false;
const headers = () => ({ "x-admin-key": key || "", "Content-Type": "application/json" });
function show() {
  const left = items.filter((x) => !x.saved).length;
  $("progress").textContent = (items.length - left) + " done, " + left + " left";
  if (i >= items.length) i = items.findIndex((x) => !x.saved);
  if (i < 0) { $("card").hidden = true; $("progress").textContent = "All " + items.length + " done. Thank you."; return; }
  const it = items[i];
  $("card").hidden = false;
  $("name").textContent = it.name;
  $("info").textContent = [it.company, "MRP Rs " + it.mrp, it.inStock ? "in stock" : "out of stock",
    it.saved ? (it.saved.ok ? "saved: show" : "saved: do not show") : ""].filter(Boolean).join(" | ");
  $("price").value = it.saved && it.saved.price !== null ? it.saved.price : "";
}
async function save(ok) {
  if (busy) return;
  const raw = $("price").value.trim(), it = items[i];
  const price = raw === "" ? null : Number(raw);
  if (price !== null && !(price > 0)) { $("msg").textContent = "Check the price."; return; }
  if (price !== null && it.mrp > 0 && price > it.mrp) { $("msg").textContent = "Price is above MRP."; return; }
  busy = true; $("msg").textContent = "Saving...";
  try {
    const r = await fetch("/prices/save", { method: "POST", headers: headers(), body: JSON.stringify({ name: it.name, ok, price }) });
    const d = await r.json();
    if (!r.ok) throw new Error(d.error);
    it.saved = d.saved; i++; $("msg").textContent = ""; show();
  } catch (e) { $("msg").textContent = "Not saved: " + e.message; }
  busy = false;
}
$("yes").onclick = () => save(true);
$("no").onclick = () => save(false);
$("skip").onclick = () => { if (i < items.length - 1) i++; else i = 0; $("msg").textContent = ""; show(); };
$("back").onclick = () => { if (i > 0) i--; $("msg").textContent = ""; show(); };
fetch("/prices/data", { headers: headers() }).then(async (r) => {
  if (!r.ok) throw new Error(r.status === 401 ? "This link is not valid. Ask Poulav for a new one." : "Could not load. Try again.");
  items = (await r.json()).items; i = Math.max(0, items.findIndex((x) => !x.saved)); show();
}).catch((e) => { $("progress").textContent = ""; $("msg").textContent = e.message; });
</script></body></html>`;
