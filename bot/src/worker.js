// Cloudflare Worker: WhatsApp Cloud API webhook for Janata Pharmacy.
//
//   GET  /webhook   Meta's subscription check (hub.verify_token)
//   POST /webhook   incoming messages (signature checked with the app secret)
//   cron            refreshes the OTC-only stock list into KV every 30 minutes
//
// Secrets (set in the Cloudflare dashboard, never in this repo):
//   WHATSAPP_TOKEN, APP_SECRET, VERIFY_TOKEN, optional ANTHROPIC_API_KEY
import { decide, answer, cleanQuery, otcSubset, makeStock, adviceReply } from "./bot.js";
import OTC from "../otc.js";
import { PRIVACY } from "./privacy.js";
import { handlePrices, readDecisions } from "./prices.js";

const STOCK_KEY = "otc_stock";
const USER_TTL = 365 * 24 * 3600;
const seenIds = new Map();
let stockCache = null;
let fullCache = null;

// Numbers in the TESTER_NUMBERS secret (comma separated, with country code) search the
// whole catalogue, for testing. Everyone else only ever gets the OTC list.
export function isTester(env, from) {
  return String(env.TESTER_NUMBERS || "").split(",").map((n) => n.replace(/\D/g, "")).filter(Boolean).includes(from);
}

async function loadFullStock(env) {
  if (fullCache && Date.now() - fullCache.at < 5 * 60 * 1000) return fullCache.stock;
  try {
    const res = await fetch(env.CATALOGUE_URL);
    if (!res.ok) throw new Error("catalogue fetch failed: " + res.status);
    fullCache = { at: Date.now(), stock: makeStock(await res.json()) };
  } catch (e) {
    console.error("full stock load failed", e && e.message);
  }
  return fullCache ? fullCache.stock : null;
}

function shopFrom(env) {
  return {
    name: env.SHOP_NAME || "Janata Pharmacy",
    place: env.SHOP_PLACE || "Sonarpur Bazar, Kolkata",
    address: env.SHOP_ADDRESS || "",
    phone: env.SHOP_PHONE || "",
    hours: env.SHOP_HOURS || "",
  };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/webhook" && request.method === "GET") return verifySubscription(url, env);
    if (url.pathname === "/webhook" && request.method === "POST") return receive(request, env, ctx);
    if (url.pathname === "/privacy") return new Response(PRIVACY, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
    if (url.pathname === "/prices" || url.pathname.startsWith("/prices/")) {
      return handlePrices(request, env, ctx, OTC.items, () => refreshStock(env));
    }
    if (url.pathname === "/") return new Response("Janata Pharmacy WhatsApp bot is running.\n");
    return new Response("Not found\n", { status: 404 });
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(refreshStock(env));
  },
};

function verifySubscription(url, env) {
  const ok = url.searchParams.get("hub.mode") === "subscribe" && env.VERIFY_TOKEN &&
    url.searchParams.get("hub.verify_token") === env.VERIFY_TOKEN;
  return ok ? new Response(url.searchParams.get("hub.challenge") || "") : new Response("Forbidden\n", { status: 403 });
}

async function receive(request, env, ctx) {
  const raw = await request.text();
  if (!(await signatureOk(raw, request.headers.get("x-hub-signature-256"), env.APP_SECRET))) {
    return new Response("Bad signature\n", { status: 401 });
  }
  let body;
  try {
    body = JSON.parse(raw);
  } catch (e) {
    return new Response("Bad JSON\n", { status: 400 });
  }
  ctx.waitUntil(handleBody(body, env).catch((e) => console.error("handle failed", e && e.stack ? e.stack : e)));
  return new Response("OK\n");
}

export async function signatureOk(raw, header, secret) {
  if (!secret || !header || !header.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(raw)));
  const hex = Array.from(mac, (b) => b.toString(16).padStart(2, "0")).join("");
  const given = header.slice(7).toLowerCase();
  if (given.length !== hex.length) return false;
  let diff = 0;
  for (let i = 0; i < hex.length; i++) diff |= hex.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

function firstSeen(id) {
  if (!id) return true;
  if (seenIds.has(id)) return false;
  seenIds.set(id, Date.now());
  if (seenIds.size > 500) seenIds.delete(seenIds.keys().next().value);
  return true;
}

async function handleBody(body, env) {
  for (const entry of body.entry || []) {
    for (const change of entry.changes || []) {
      if (change.field !== "messages") continue;
      const v = change.value || {};
      const phoneId = v.metadata && v.metadata.phone_number_id;
      if (env.PHONE_NUMBER_ID && phoneId !== env.PHONE_NUMBER_ID) continue;
      for (const msg of v.messages || []) {
        if (!firstSeen(msg.id)) continue;
        await handleMessage(msg, phoneId, env);
      }
    }
  }
}

function inboundOf(msg) {
  if (msg.type === "text") return { type: "text", text: (msg.text && msg.text.body) || "" };
  if (msg.type === "interactive" && msg.interactive) {
    const r = msg.interactive.button_reply || msg.interactive.list_reply || {};
    return { type: "interactive", text: r.title || "", buttonId: r.id || null };
  }
  if (msg.type === "button" && msg.button) return { type: "button", text: msg.button.text || "", buttonId: msg.button.payload || null };
  return { type: msg.type || "unknown", text: "" };
}

async function handleMessage(msg, phoneId, env) {
  const to = msg.from;
  if (!to) return;
  const shop = shopFrom(env);
  const key = "u:" + to;
  let user = {};
  try {
    user = JSON.parse((await env.STATE.get(key)) || "{}");
  } catch (e) {
    user = {};
  }
  const inbound = inboundOf(msg);
  const result = decide(inbound, user, shop);
  let replies = result.replies;
  if (result.query) {
    const stock = isTester(env, to) ? await loadFullStock(env) : await loadStock(env);
    let res = answer([cleanQuery(result.query)], stock, shop, result.query);
    if (res.notFound && env.ANTHROPIC_API_KEY) {
      const names = await extractNames(result.query, env);
      if (names.advice) res = { replies: [adviceReply(shop)] };
      else if (names.products.length) {
        const again = answer(names.products.map(cleanQuery), stock, shop, result.query);
        if (!again.notFound) res = again;
      }
    }
    replies = replies.concat(res.replies);
  }
  if (result.user) await env.STATE.put(key, JSON.stringify(result.user), { expirationTtl: USER_TTL });
  for (const r of replies) await send(env, phoneId, to, r);
}

async function send(env, phoneId, to, m) {
  const payload = { messaging_product: "whatsapp", recipient_type: "individual", to };
  if (m.kind === "buttons") {
    payload.type = "interactive";
    payload.interactive = {
      type: "button",
      body: { text: m.body },
      action: { buttons: m.buttons.map((b) => ({ type: "reply", reply: { id: b.id, title: b.title } })) },
    };
  } else {
    payload.type = "text";
    payload.text = { body: m.body, preview_url: false };
  }
  const base = env.GRAPH_BASE || "https://graph.facebook.com";
  const res = await fetch(`${base}/${env.GRAPH_VERSION || "v23.0"}/${phoneId}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${env.WHATSAPP_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) console.error("send failed", res.status, (await res.text()).slice(0, 300));
}

export async function refreshStock(env) {
  const res = await fetch(env.CATALOGUE_URL, { headers: { "Cache-Control": "no-cache" } });
  if (!res.ok) throw new Error("catalogue fetch failed: " + res.status);
  const catalogue = await res.json();
  // Anything the owner marked "do not show" on /prices is left out.
  const decisions = await readDecisions(env);
  const subset = otcSubset(catalogue, OTC.items.filter((n) => decisions.get(n)?.ok !== false));
  await env.STATE.put(STOCK_KEY, JSON.stringify(subset));
  stockCache = { at: Date.now(), stock: makeStock(subset) };
  return subset;
}

async function loadStock(env) {
  if (stockCache && Date.now() - stockCache.at < 5 * 60 * 1000) return stockCache.stock;
  try {
    const raw = await env.STATE.get(STOCK_KEY);
    if (raw) {
      stockCache = { at: Date.now(), stock: makeStock(JSON.parse(raw)) };
      return stockCache.stock;
    }
    await refreshStock(env);
    return stockCache.stock;
  } catch (e) {
    console.error("stock load failed", e && e.message);
    return stockCache ? stockCache.stock : null;
  }
}

// Optional AI step: pull product names out of a message the plain search could not read
// (Bengali or Hindi script, long sentences). It only extracts names. Replies are never
// written by the model, so it cannot give medical advice.
export async function extractNames(message, env) {
  const none = { products: [], advice: false };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch((env.ANTHROPIC_BASE || "https://api.anthropic.com") + "/v1/messages", {
      method: "POST",
      signal: ctrl.signal,
      headers: {
        "x-api-key": env.ANTHROPIC_API_KEY,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: env.LLM_MODEL || "claude-haiku-5-5",
        max_tokens: 120,
        system: "You read WhatsApp messages sent to an Indian pharmacy, in English, Hindi, Bengali or a mix, " +
          "in any script. Reply with JSON only: {\"products\": [brand or product names in English letters, " +
          "as they would be printed on the pack], \"advice\": true if the person asks about doses, symptoms, " +
          "safety, which medicine to take, or prescriptions, else false}. Never add products the person did not name.",
        messages: [{ role: "user", content: String(message).slice(0, 300) }],
      }),
    });
    if (!res.ok) return none;
    const data = await res.json();
    const txt = (data.content || []).map((c) => c.text || "").join("");
    const m = txt.match(/\{[\s\S]*\}/);
    if (!m) return none;
    const parsed = JSON.parse(m[0]);
    return {
      products: Array.isArray(parsed.products) ? parsed.products.filter((p) => typeof p === "string").slice(0, 3) : [],
      advice: parsed.advice === true,
    };
  } catch (e) {
    return none;
  } finally {
    clearTimeout(timer);
  }
}
