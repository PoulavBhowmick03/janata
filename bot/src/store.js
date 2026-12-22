// One Durable Object holds what the shop controls: the stock list sent by the shop PC, which
// medicines customers may see, and the discounts. Because there is only one object, two saves
// in quick succession cannot overwrite each other, and searching has a 30 second CPU allowance.
import OTC from "../otc.js";
import { answer, makeStock } from "./bot.js";
import { norm } from "./search.js";
import { MAX_DISCOUNT, emptyDiscounts, isShown, isInjection, isInfantProduct, shopPrices } from "./rules.js";

const SUGGESTED = new Set(OTC.items);
const MAX_UPLOAD = 1_800_000; // bytes; one stored value can hold 2 MB
const MAX_NAMES = 50;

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
      const approvals = await this.approvals();
      const items = doc.items.filter((it) => isShown(it[0], approvals, SUGGESTED, this.showSuggested));
      cache.shown = makeStock({ asOf: doc.asOf, companies: doc.companies, items });
    }
    return cache.shown;
  }

  async reply({ queries, original, tester, shop }) {
    const stock = await this.stock(tester === true);
    const discounts = await this.discounts();
    const priceOf = (it, companies) => shopPrices(it[0], it[1] >= 0 ? companies[it[1]] : "", it[3], it[4], discounts);
    return answer(queries, stock, shop, original, priceOf);
  }

  // Shop prices by position in `items`, only for products that have a discount.
  ourPrices(doc, discounts) {
    const out = {};
    doc.items.forEach((it, i) => {
      const p = shopPrices(it[0], it[1] >= 0 ? doc.companies[it[1]] : "", it[3], it[4], discounts);
      if (p) out[i] = p;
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
      suggested: where((n) => SUGGESTED.has(n)),
      injection: where(isInjection),
      infant: where(isInfantProduct),
      approvals: await this.approvals(),
      discounts,
      ours: this.ourPrices(doc, discounts),
      showSuggested: this.showSuggested,
      maxDiscount: MAX_DISCOUNT,
    });
  }

  async setShown({ names, show }) {
    if (!Array.isArray(names) || !names.length || names.length > MAX_NAMES || typeof show !== "boolean") {
      return bad("bad request");
    }
    const doc = await this.catalogue();
    const known = new Set(doc.items.map((it) => it[0]));
    if (!names.every((n) => known.has(n))) return bad("unknown medicine");
    const approvals = await this.approvals();
    for (const n of names) approvals[n] = show;
    await this.ctx.storage.put("approvals", approvals);
    if (this.cache) this.cache.shown = null;
    return json({ approvals });
  }

  // scope is "all", "company", "brand" or "item". pct is a percentage off MRP, price is a fixed
  // rupee price (single medicine only). Sending neither removes the rule.
  async setDiscount({ scope, key, pct = null, price = null }) {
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
