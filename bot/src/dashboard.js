// The owner's page (/shop): choose what customers may see on WhatsApp, and set discounts.
// Also the upload door for the shop PC (POST /stock). Each is switched off until its secret
// is set. The owner's key travels in the link after "#", which browsers do not send to the
// server, and then in a request header.

import { PAGE } from "./page.js";

const json = (data, status) => new Response(JSON.stringify(data), {
  status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
});

export function shopStub(env) {
  return env.SHOP.get(env.SHOP.idFromName("janata"));
}

// Returns null when the key is right, otherwise the response to send.
function refuse(given, expected, name) {
  if (!expected || expected.length < 12) return json({ error: `not switched on (${name} is missing or too short)` }, 503);
  let diff = given.length ^ expected.length;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0 ? null : json({ error: "wrong key" }, 401);
}

export async function handleShop(request, env) {
  const path = new URL(request.url).pathname;
  const method = request.method;

  if (path === "/shop" && method === "GET") {
    return new Response(PAGE, { headers: {
      "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex", "Referrer-Policy": "no-referrer",
    } });
  }
  if (path === "/stock" && method === "POST") {
    const no = refuse(request.headers.get("x-sync-key") || "", env.SYNC_KEY, "SYNC_KEY");
    if (no) return no;
    if (Number(request.headers.get("content-length")) > 2_000_000) return json({ error: "stock list is too large" }, 413);
    return shopStub(env).fetch("https://shop.internal/upload", { method: "POST", body: await request.text() });
  }
  if (!path.startsWith("/shop/")) return json({ error: "not found" }, 404);

  const no = refuse(request.headers.get("x-admin-key") || "", env.ADMIN_KEY, "ADMIN_KEY");
  if (no) return no;
  if (path === "/shop/data" && method === "GET") return shopStub(env).fetch("https://shop.internal/data");
  if (["/shop/show", "/shop/discount", "/shop/missed"].includes(path) && method === "POST") {
    return shopStub(env).fetch("https://shop.internal" + path.slice("/shop".length),
      { method: "POST", body: await request.text() });
  }
  return json({ error: "not found" }, 404);
}
