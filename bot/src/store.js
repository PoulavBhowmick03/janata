// One Durable Object holds what the shop controls: the stock list sent by the shop PC, which
// medicines customers may see, and the discounts. Because there is only one object, two saves
// in quick succession cannot overwrite each other, and searching has a 30 second CPU allowance.
import OTC from "../otc.js";
import { answer, cleanQuery, makeStock } from "./bot.js";
import { norm } from "./search.js";
import {
  MAX_DISCOUNT, TYPE_NAMES, blockedReason, emptyDiscounts, isShown, isEveryday, isInfantProduct, needsPackCheck, ruleFor,
  shopPrices, typeOf,
} from "./rules.js";

const SUGGESTED = new Set(OTC.items);
const MAX_UPLOAD = 1_800_000; // bytes; one stored value can hold 2 MB
const MAX_NAMES = 10_000;
const MAX_SHOW = 100; // showing is the risky direction, so each batch stays small enough to read

const MAX_MISSED = 300;
const MISSED_DAYS = 90;

const json = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
});
const bad = (error, status = 400) => json({ error }, status);

// The uploaded list may hold only names, company names, in-stock flags and MRPs.
export function checkCatalogue(doc) {
  if (!doc || typeof doc !== "object") return "not a stock list";
  if (Object.keys(doc).sort().join() !== "asOf,companies,items") return "unexpected fields";
  if (typeof doc.asOf !== "string" || isNaN(Date.parse(doc.asOf))) return "bad stock time";
  if (!Array.isArray(doc.companies) || !doc.companies.every((c) => typeof c === "string")) return "bad company list";
  if (!Array.isArray(doc.items) || !doc.items.length) return "no products";
  const ok = doc.items.every((it) => Array.isArray(it) && it.length === 5 && typeof it[0] === "string" &&
    Number.isInteger(it[1]) && it[1] >= -1 && it[1] < doc.companies.length &&
    (it[2] === 0 || it[2] === 1) && Number.isFinite(it[3]) && Number.isFinite(it[4]));
  return ok ? null : "unexpected product row";
}

export class Shop {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
    this.cache = null;
  }

  async fetch(request) {
    const path = new URL(request.url).pathname;
    try {
      if (path === "/data") return await this.data();
      const text = await request.text();
      if (path === "/upload") return await this.upload(text);
      const body = JSON.parse(text);
      if (path === "/reply") return json(await this.reply(body));
      if (path === "/show") return await this.setShown(body);
      if (path === "/discount") return await this.setDiscount(body);
      if (path === "/missed") return await this.forgetMissed(body);
      return bad("not found", 404);
    } catch (e) {
      console.error("shop store failed", e && e.stack ? e.stack : e);
      return bad("something went wrong", 500);
    }
  }

  // The shop PC's upload if there is one, otherwise the copy in the repository.
  async catalogue() {
    const c = this.cache;
    if (c && (c.uploaded || Date.now() - c.at < 5 * 60 * 1000)) return c.doc;
    const stored = await this.ctx.storage.get("catalogue");
    if (stored) {
      this.cache = { at: Date.now(), uploaded: true, doc: JSON.parse(stored) };
    } else {
      try {
        const res = await fetch(this.env.CATALOGUE_URL);
        if (!res.ok) throw new Error("catalogue fetch failed: " + res.status);
        this.cache = { at: Date.now(), uploaded: false, doc: await res.json() };
      } catch (e) {
        console.error("catalogue load failed", e && e.message);
      }
    }
    return this.cache ? this.cache.doc : null;
  }

  async approvals() {
    return (await this.ctx.storage.get("approvals")) || {};
  }

  // Medicines the owner has confirmed carry no Rx or Schedule H, H1 or X mark.
  async checked() {
    return (await this.ctx.storage.get("checked")) || {};
  }

  async discounts() {
    return { ...emptyDiscounts(), ...(await this.ctx.storage.get("discounts")) };
  }

  get showSuggested() {
    return this.env.SHOW_SUGGESTED === "1";
  }

  // Search index for testers (everything) or for customers (only what may be shown).
  async stock(tester) {
    const doc = await this.catalogue();
    if (!doc) return null;
    const cache = this.cache;
    if (tester) return (cache.all ||= makeStock(doc));
    if (!cache.shown) {
      const choices = { approvals: await this.approvals(), checked: await this.checked() };
      const items = doc.items.filter((it) => isShown(it[0], choices, SUGGESTED, this.showSuggested));
      cache.shown = makeStock({ asOf: doc.asOf, companies: doc.companies, items });
    }
    return cache.shown;
  }

  async reply({ queries, original, tester, shop, from, brand }) {
    const stock = await this.stock(tester === true);
    const discounts = await this.discounts();
    const priceOf = (it, companies) => {
      const company = it[1] >= 0 ? companies[it[1]] : "";
      const p = shopPrices(it[0], company, it[3], it[4], discounts);
      return p && [...p, ruleFor(it[0], company, discounts).pct ?? null];
    };
    const result = answer(queries, stock, shop, original, priceOf, { from: Number(from) || 0, brand: brand || "" });
    if (result.missed) await this.noteMissed(result.missed);
    return result;
  }

  // Product words that found nothing, with a count and the last date. No phone number, and
  // nothing that looks like a sentence or contains a long number.
  async missed() {
    const all = (await this.ctx.storage.get("missed")) || {};
    const oldest = Date.now() - MISSED_DAYS * 24 * 3600 * 1000;
    return Object.fromEntries(Object.entries(all).filter(([, m]) => m.last >= oldest));
  }

  async noteMissed(terms) {
    const all = await this.missed();
    let changed = false;
    for (const t of terms) {
      const words = cleanQuery(t);
      if (words.length < 3 || words.length > 40 || words.split(" ").length > 4 || /\d{5}/.test(words.replace(/ /g, ""))) continue;
      all[words] = { n: (all[words] ? all[words].n : 0) + 1, last: Date.now() };
      changed = true;
    }
    if (!changed) return;
    const keep = Object.entries(all).sort((a, b) => b[1].last - a[1].last).slice(0, MAX_MISSED);
    await this.ctx.storage.put("missed", Object.fromEntries(keep));
  }

  async forgetMissed({ key }) {
    const all = await this.missed();
    delete all[key];
    await this.ctx.storage.put("missed", all);
    return json({ missed: all });
  }

  // [low, high, which rule] by position in `items`, only for products that have a discount.
  ourPrices(doc, discounts) {
    const out = {};
    doc.items.forEach((it, i) => {
      const company = it[1] >= 0 ? doc.companies[it[1]] : "";
      const p = shopPrices(it[0], company, it[3], it[4], discounts);
      if (p) out[i] = [...p, ruleFor(it[0], company, discounts).from];
    });
    return out;
  }

  // Everything the owner's page needs. Flags are positions in `items`.
  async data() {
    const doc = await this.catalogue();
    if (!doc) return bad("stock list not available", 500);
    const discounts = await this.discounts();
    const where = (test) => doc.items.reduce((out, it, i) => (test(it[0]) ? (out.push(i), out) : out), []);
    return json({
      asOf: doc.asOf,
      companies: doc.companies,
      items: doc.items,
      types: TYPE_NAMES,
      type: doc.items.map((it) => TYPE_NAMES.indexOf(typeOf(it[0]))),
      suggested: where((n) => SUGGESTED.has(n)),
      everyday: where(isEveryday),
      blocked: Object.fromEntries(doc.items.map((it, i) => [i, blockedReason(it[0])]).filter(([, why]) => why)),
      infant: where(isInfantProduct),
      approvals: await this.approvals(),
      checked: await this.checked(),
      missed: await this.missed(),
      discounts,
      ours: this.ourPrices(doc, discounts),
      showSuggested: this.showSuggested,
      maxDiscount: MAX_DISCOUNT,
      maxShow: MAX_SHOW,
    });
  }

  // show: true, false, or null to go back to "not chosen yet" (used by Undo).
  // packChecked: he has confirmed there is no Rx or Schedule mark on these packs.
  async setShown({ names, show, packChecked }) {
    if (!Array.isArray(names) || !names.length || names.length > MAX_NAMES || ![true, false, null].includes(show)) {
      return bad("bad request");
    }
    if (show && names.length > MAX_SHOW) return bad(`show at most ${MAX_SHOW} medicines at a time`);
    if (show && names.some(blockedReason)) return bad("baby food, injections, bandages and devices can never be shown");
    if (show && packChecked !== true && names.some((n) => needsPackCheck(n, SUGGESTED))) {
      return bad("first check that the pack has no Rx mark");
    }
    const doc = await this.catalogue();
    const known = new Set(doc.items.map((it) => it[0]));
    if (!names.every((n) => known.has(n))) return bad("unknown medicine");
    const approvals = await this.approvals();
    const checked = await this.checked();
    for (const n of names) {
      if (show === null) delete approvals[n];
      else approvals[n] = show;
      if (show) checked[n] = true;
      else delete checked[n];
    }
    await this.ctx.storage.put({ approvals, checked });
    if (this.cache) this.cache.shown = null;
    return json({ approvals, checked });
  }

  // scope is "all", "type", "company", "combo", "brand", "item" or "items" (many names at once).
  // pct is a percentage off MRP, price is a fixed rupee price (single medicine only). Sending
  // neither removes the rule.
  async setDiscount({ scope, key, names, pct = null, price = null }) {
    if (pct !== null && !(Number.isFinite(pct) && pct >= 0 && pct <= MAX_DISCOUNT)) {
      return bad(`discount must be between 0 and ${MAX_DISCOUNT} percent`);
    }
    if (price !== null && !(Number.isFinite(price) && price > 0 && price < 100000)) return bad("check the price");
    if (price !== null && (scope !== "item" || pct !== null)) return bad("give a percentage or a price, not both");
    const doc = await this.catalogue();
    const discounts = await this.discounts();
    const remove = pct === null && price === null;

    if (scope === "all") {
      discounts.all = pct ?? 0;
    } else if (scope === "company") {
      if (!remove && !doc.companies.includes(key)) return bad("pick a company from the list");
      if (remove) delete discounts.company[key];
      else discounts.company[key] = pct;
    } else if (scope === "type") {
      if (!TYPE_NAMES.includes(key)) return bad("pick a type from the list");
      if (remove) delete discounts.type[key];
      else discounts.type[key] = pct;
    } else if (scope === "combo") {
      const [company, type] = String(key).split("|");
      if (!remove && !(doc.companies.includes(company) && TYPE_NAMES.includes(type))) return bad("pick a company and a type");
      if (remove) delete discounts.combo[key];
      else discounts.combo[key] = pct;
    } else if (scope === "items") {
      if (!Array.isArray(names) || !names.length || names.length > MAX_NAMES) return bad("bad request");
      const known = new Set(doc.items.map((it) => it[0]));
      if (!names.every((n) => known.has(n))) return bad("unknown medicine");
      for (const n of names) {
        if (remove) delete discounts.item[n];
        else if (!isInfantProduct(n)) discounts.item[n] = { pct };
      }
    } else if (scope === "brand") {
      const brand = norm(key || "");
      if (brand.length < 3 || brand.length > 40) return bad("type at least 3 letters of the brand");
      if (remove) delete discounts.brand[brand];
      else if (!doc.items.some((it) => (norm(it[0]) + " ").startsWith(brand + " "))) {
        return bad("no medicine name starts with " + brand);
      } else discounts.brand[brand] = pct;
    } else if (scope === "item") {
      if (remove) delete discounts.item[key];
      else {
        const item = doc.items.find((it) => it[0] === key);
        if (!item) return bad("unknown medicine");
        if (isInfantProduct(key)) return bad("no discount is allowed on baby milk, baby food or feeding bottles");
        if (price !== null && item[4] > 0 && price > item[4]) return bad("price is above MRP");
        discounts.item[key] = price !== null ? { price } : { pct };
      }
    } else {
      return bad("bad request");
    }
    await this.ctx.storage.put("discounts", discounts);
    return json({ discounts, ours: this.ourPrices(doc, discounts) });
  }

  async upload(text) {
    if (new TextEncoder().encode(text).length > MAX_UPLOAD) return bad("stock list is too large", 413);
    let doc;
    try {
      doc = JSON.parse(text);
    } catch (e) {
      return bad("not a stock list");
    }
    const problem = checkCatalogue(doc);
    if (problem) return bad(problem);
    const same = (await this.ctx.storage.get("catalogue")) === text;
    if (!same) {
      await this.ctx.storage.put("catalogue", text);
      this.cache = null;
    }
    return json({ ok: true, same, products: doc.items.length });
  }
}
