// Conversation logic for the Janata Pharmacy WhatsApp bot. Pure functions, no I/O.
//
// Rules this file enforces (WhatsApp Business Messaging Policy, regulated verticals):
//  - Customers are only told about items the owner allows. The stock searched for them is
//    filtered before it reaches this file (see store.js).
//  - Nothing about medicines is said until the person confirms they are 18 or older.
//  - No medical advice. Questions about doses, symptoms, safety or prescriptions go
//    to the pharmacist by phone or in person.
//  - No ordering or payment. Replies say what is in stock and invite a visit.
import { norm, buildIndex, search } from "./search.js";

export const AGE_YES = "age_yes";
export const AGE_NO = "age_no";
const MAX_LIST = 5;

// Words people wrap around a product name, in English, Hinglish and Banglish.
const FILLER = new Set((
  "do does you u have has hv is are r there any available availability avl in stock instock " +
  "of the a an please pls plz plss sir madam mam bhai bhaiya dada didi da hai h he kya kia ki ka ke " +
  "ache achhe acche ase aache achey chahiye chai lagbe dorkar need want wanted i me my we our for " +
  "check can get it its price rate mrp how much kitna koto dam daam right now today still shop store " +
  "hello hi hey ok okay thanks thank tell send give with"
).split(" "));

// Spoken forms to the abbreviations Marg uses in item names.
const SYNONYMS = { TABLET: "TAB", TABLETS: "TAB", TABS: "TAB", CAPSULE: "CAP", CAPSULES: "CAP", CAPS: "CAP",
  SYRUP: "SYP", OINTMENT: "OINT", INJECTION: "INJ", DROPS: "DROP", GRAM: "GM", GRAMS: "GM", G: "GM" };

const ADVICE = new RegExp([
  "\\bdos(e|age|es)\\b", "\\bhow (many|much|often)\\b", "\\bcan (i|we|he|she|you) (take|give|use|have|eat)\\b",
  "\\bsafe\\b", "side ?effects?", "pregnan", "breast ?feed", "\\bwhich (medicine|tablet|one|is better)\\b",
  "\\bwhat (medicine|should|to take|is good)\\b", "\\bsuggest", "\\brecommend", "\\bcure\\b", "\\btreat",
  "\\bfor (fever|cold|cough|pain|headache|acidity|gas|diarr|loose motion|vomit|allerg|infection|bp|sugar|diabetes|itch|rash|burn|cut)",
  "prescription", "\\bdoctor\\b", "\\bkhab\\b", "\\bkhabo\\b", "\\bkhete\\b", "\\bkheye\\b", "\\bdawai\\b",
  "\\bilaj\\b", "\\bsymptom", "\\binstead of\\b", "\\bsubstitute\\b", "\\bgeneric\\b"
].join("|"), "i");

const SHOP_INFO = /\b(address|location|located|where|map|direction|timings?|open|opening|close|closing|hours|phone|number|call|contact)\b/i;
const GREETING = /^(hi+|hello|hey|namaste|nomoskar|namaskar|start|menu|help)\b/i;
const STOP = /^(stop|unsubscribe|opt ?out)\b/i;

function callLine(shop) {
  return shop.phone ? `call ${shop.phone}` : "call the shop";
}

function shopLine(shop) {
  return `${shop.name}, ${shop.place}`;
}

function money(n) {
  return "\u20B9" + Number(n).toFixed(2).replace(/\.00$/, "");
}

function range(lo, hi) {
  return lo === hi ? money(lo) : `${money(lo)} to ${money(hi)}`;
}

// Marg writes "PAN 40MG TAB 20" and ends single packs with " 1". Shown as "Pan 40mg Tab 20".
const SHORT_WORDS = new Set("TAB CAP SYP EYE EAR GEL OIL JAR KID PAN KIT BAR LIV MAX DRY POT PAD BAG BOX DAY AIR HOT ICE RUB".split(" "));
export function prettyName(name) {
  return name.replace(/ 1$/, "").replace(/`/g, "'").replace(/[*_~]/g, " ")
    .replace(/[A-Z]+/g, (w, at, all) => {
      if (/\d/.test(all[at - 1] || "") && /^(MG|ML|GM|KG|MCG|CM|G)$/.test(w)) return w.toLowerCase();
      return w.length > 3 || SHORT_WORDS.has(w) ? w[0] + w.slice(1).toLowerCase() : w;
    });
}

// A fixed price has no percentage of its own, so it is worked out from the MRP. Rounded down, so
// the discount is never overstated. Batches with different MRPs can give a range.
function discountText(it, ours) {
  if (ours[2] !== null && ours[2] !== undefined) return `${ours[2]}%`;
  const [a, b] = [0, 1].map((k) => Math.floor((1 - ours[k] / it[3 + k]) * 1000 + 1e-6) / 10).sort((x, y) => x - y);
  return a === b ? `${a}%` : `${a}% to ${b}%`;
}

export function cleanQuery(text) {
  const toks = norm(text).split(" ").filter(Boolean)
    .map((t) => SYNONYMS[t] || t)
    .filter((t) => !FILLER.has(t.toLowerCase()));
  return toks.join(" ");
}

export function ageGate(shop) {
  return {
    kind: "buttons",
    body: `Hi! This is ${shopLine(shop)}. Before we share medicine stock, please confirm you are 18 or older.`,
    buttons: [{ id: AGE_YES, title: "Yes, I'm 18+" }, { id: AGE_NO, title: "No, under 18" }],
  };
}

export function welcome(shop) {
  const hours = shop.hours ? ` We're open ${shop.hours}.` : "";
  return text(`Thanks! Send the name of an over-the-counter product, like Dettol, Electral or Vicks VapoRub, ` +
    `and I'll tell you if it's in stock. For prescription medicines or any advice, ${callLine(shop)} ` +
    `or visit us at ${shopLine(shop)}.${hours}`);
}

function minorReply(shop) {
  return text(`Sorry, we can only share medicine stock with adults. Please visit ${shopLine(shop)} ` +
    `with a parent or guardian, or ask them to message us.`);
}

export function adviceReply(shop) {
  return text(`I can't give medical advice or discuss prescription medicines here. Please speak to the ` +
    `pharmacist at ${shopLine(shop)}, or ${callLine(shop)}.`);
}

function shopInfoReply(shop) {
  const parts = [`${shop.name}, ${shop.address || shop.place}.`];
  if (shop.hours) parts.push(`Open ${shop.hours}.`);
  parts.push(shop.phone ? `Phone: ${shop.phone}.` : "Ask at the counter for our phone number.");
  return text(parts.join(" "));
}

function text(body) {
  return { kind: "text", body };
}

export function formatAsOf(asOf) {
  const t = Date.parse(asOf);
  if (isNaN(t)) return null;
  try {
    return new Date(t).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short",
      hour: "numeric", minute: "2-digit" });
  } catch (e) {
    return null;
  }
}

// stock: { doc, index } holding only what this person may see, or null if not loaded.
// priceOf(row, companies): optional, [low, high, percent] when there is a discount. The percent
// is null for a fixed rupee price.
// queries: one or more cleaned query strings (several when the AI split a message).
export function answer(queries, stock, shop, original, priceOf) {
  if (!stock) {
    return { replies: [text(`The stock list is updating. Please try again in a few minutes, or ${callLine(shop)}.`)] };
  }
  const seen = new Set();
  const hits = [];
  let total = 0;
  let fuzzy = false;
  for (const q of queries) {
    if (!q) continue;
    const r = search(stock.index, q, MAX_LIST);
    total += r.total;
    fuzzy = fuzzy || r.fuzzy;
    for (const h of r.hits) {
      if (!seen.has(h.i)) { seen.add(h.i); hits.push(h); }
    }
  }
  if (!hits.length) {
    return {
      replies: [text(`I can only check over-the-counter items here, and I couldn't find "${original.trim().slice(0, 60)}" ` +
        `among them. Please ${callLine(shop)} or ask at the counter.`)],
      notFound: true,
    };
  }
  // One short block per product. *text* is bold in WhatsApp.
  const blocks = hits.slice(0, MAX_LIST).map((h) => {
    const it = stock.doc.items[h.i];
    const name = `*${prettyName(it[0])}*\n`;
    if (!it[2]) return `${name}\u274C Out of stock`;
    if (!(it[3] > 0)) return `${name}\u2705 In stock`;
    const ours = priceOf ? priceOf(it, stock.doc.companies) : null;
    return `${name}\u2705 In stock\nMRP: ${range(it[3], it[4])}` +
      (ours ? `\nDiscount: ${discountText(it, ours)}\nDiscounted Price: *${range(ours[0], ours[1])}*` : "");
  });
  if (fuzzy) blocks.unshift("Closest matches:");
  if (total > MAX_LIST) blocks.push(`More matches found. Send the full name, like "volini gel 30".`);
  const when = formatAsOf(stock.doc.asOf);
  blocks.push([when ? `Stock as of ${when}. It can change.` : "", `Visit: ${shopLine(shop)}`,
    shop.phone ? `Call: ${shop.phone}` : ""].filter(Boolean).join("\n"));
  return { replies: [text(blocks.join("\n\n"))] };
}

// inbound: { type, text, buttonId }
// user: stored state { age: "yes" | "no", pending, optOut }
// Returns { replies, user (new state, or null if unchanged), query (set when the caller
//           should search, possibly with AI help) }
export function decide(inbound, user, shop) {
  const before = JSON.stringify(user || {});
  const u = Object.assign({}, user || {});
  const out = (replies, query) => ({ replies, user: JSON.stringify(u) !== before ? u : null, query: query || null });
  const t = (inbound.text || "").trim();

  if (inbound.type === "image" || inbound.type === "document") {
    return out([text(`Please don't send prescriptions or photos here. Bring your prescription to ` +
      `${shopLine(shop)}, or ${callLine(shop)}.`)]);
  }
  if (inbound.type !== "text" && inbound.type !== "interactive" && inbound.type !== "button") {
    return out([text("I can only read typed messages. Please type the product name.")]);
  }

  if (STOP.test(t)) {
    u.optOut = true;
    return out([text("You're unsubscribed. We won't message you unless you write to us. Send START anytime.")]);
  }

  let ageAnswer = inbound.buttonId === AGE_YES || inbound.buttonId === AGE_NO ? inbound.buttonId : null;
  if (!ageAnswer && u.asked && !u.age) {
    if (/^(yes|y|haan|ha|hya|ho)\b/i.test(t)) ageAnswer = AGE_YES;
    else if (/^(no|n|nahi|na)\b/i.test(t)) ageAnswer = AGE_NO;
  }
  if (ageAnswer === AGE_YES) {
    u.age = "yes";
    const pending = u.pending;
    delete u.pending;
    delete u.asked;
    return pending ? out([], pending) : out([welcome(shop)]);
  }
  if (ageAnswer === AGE_NO) {
    u.age = "no";
    delete u.pending;
    delete u.asked;
    return out([minorReply(shop)]);
  }

  if (u.optOut && /^start\b/i.test(t)) delete u.optOut;
  if (u.age === "no") return out([minorReply(shop)]);
  if (!t) return out([text("Please type the name of the product you're looking for.")]);
  if (ADVICE.test(t)) return out([adviceReply(shop)]);
  if (SHOP_INFO.test(t)) return out([shopInfoReply(shop)]);

  if (GREETING.test(t) && cleanQuery(t) === "") {
    if (u.age === "yes") return out([welcome(shop)]);
    u.asked = true;
    return out([ageGate(shop)]);
  }
  if (u.age !== "yes") {
    u.asked = true;
    u.pending = t.slice(0, 200);
    return out([ageGate(shop)]);
  }
  return out([], t);
}

export function makeStock(doc) {
  return { doc, index: buildIndex(doc) };
}
