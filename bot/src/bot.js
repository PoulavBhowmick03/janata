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
  "hello hi hey ok okay thanks thank tell send give with " +
  "what which whats who and also or sell selling buy buying purchase order book reserve keep discount discounts offer offers " +
  "product products item items medicine medicines kind kinds type types brand brands size sizes pack packet packets piece pieces " +
  "pcs rs rupee rupees inr cost costs list show all find search looking get got one some it's you're where can could would " +
  "cheap cheapest lowest sasta sosta kom under below within bolo bolun din dao den koto koi aur ar ebong er"
).split(" "));

// Spoken forms to the abbreviations Marg uses in item names.
const SYNONYMS = { TABLET: "TAB", TABLETS: "TAB", TABS: "TAB", CAPSULE: "CAP", CAPSULES: "CAP", CAPS: "CAP",
  SYRUP: "SYP", OINTMENT: "OINT", INJECTION: "INJ", DROPS: "DROP", GRAM: "GM", GRAMS: "GM", G: "GM",
  SOAPS: "SOAP", SHAMPOOS: "SHAMPOO", CREAMS: "CREAM", GELS: "GEL", POWDERS: "POWDER", LOTIONS: "LOTION", OILS: "OIL",
  BALMS: "BALM", SPRAYS: "SPRAY", FACEWASH: "FACE WASH" };

// Words customers use that are not in Marg's product names, and the names they mean.
const GROUPS = [
  [/\b(sanitary|napkins?|pads?)\b/i, /^(STAYFREE|WHISPER|SOFY|CAREFREE)/],
  [/\badult (diapers?|pampers|pants?)\b/i, /ADULT|KARE IN/],
  [/\bbab(y|ies) (diapers?|napp(y|ies)|pants?)\b/i, /^PAMPERS/],
  [/\b(diapers?|napp(y|ies))\b(?!.*rash)/i, /PAMPERS|DIAPER PANT|ADULT PANT|KARE IN|NOT ?OUT PANT/],
  [/\bbaby (care|products?|items?)\b/i, /BABY|^JOHNSON|^PAMPERS/],
  [/\btooth ?pastes?\b/i, /PASTE|^SENSODYNE (?!.*(BRUSH|WASH))|^PARODONTAX/],
  [/\b(tooth ?)?brush(es)?\b/i, /BRUSH|^ORAL B/],
  [/\bmouth ?wash(es)?\b/i, /MOUTH ?WASH|^LISTERINE/],
  [/\b(health|protein|energy) (drinks?|powders?)\b/i, /HORLICKS|^ENSURE|^PROTINEX|^GLUCON/],
  [/\bsaniti[sz]ers?\b/i, /SANITI|SANAITI/],
  [/\blozenges?\b/i, /LOGEN|LOZEN/],
  [/\bors\b/i, /\bORS\b|^ELECTRAL/],
];
// Everyday goods only: the menu does not put medicines in front of people.
const MENU = ["Sanitary pads", "Diapers", "Baby care", "Soap", "Shampoo", "Toothpaste", "Toothbrush", "Mouthwash",
  "Health drinks", "Hand wash"];

const ADVICE = new RegExp([
  "\\bdos(e|age|es)\\b", "\\bhow (many (times|tablets?|days|drops?)|often)\\b",
  "\\bhow (many|much)\\b.*\\b(take|give|eat|drink|use|apply)\\b", "\\bcan (i|we|he|she|my \\w+) (take|give|use|eat)\\b",
  "\\bsafe\\b", "side ?effects?", "pregnan", "breast ?feed", "\\bwhich (medicine|tablet|one|is better)\\b",
  "\\bwhat (medicine|should|to take|is good)\\b", "\\bsuggest", "\\brecommend", "\\bcure\\b", "\\btreat",
  "\\bfor (fever|cold|cough|pain|headache|acidity|gas|diarr|loose motion|vomit|allerg|infection|bp|sugar|diabetes|itch|rash|burn|cut)",
  "\\bdoctor\\b", "\\bkhab\\b", "\\bkhabo\\b", "\\bkhete\\b", "\\bkheye\\b", "\\bdawai\\b",
  "\\bilaj\\b", "\\bsymptom", "\\binstead of\\b", "\\bsubstitute\\b", "\\bgeneric\\b"
].join("|"), "i");

// Questions about the shop. Only facts the owner gave are answered; for the rest, call the shop.
const TOPICS = [
  ["prescription", /\bprescriptions?\b|\bwithout (rx|a doctor)\b|প্রেসক্রিপশন/i],
  ["delivery", /\b(deliver|delivery|delivered|courier|home ?delivery|ship|shipping)\b|\bbari(te)? (te )?(dibe|diben|pathabe|pathaben)\b|ডেলিভারি/i],
  ["payment", /\b(upi|gpay|google ?pay|phone ?pe|paytm|debit|credit|cash|pay|payment|payments)\b/i],
  ["returns", /\b(return|returns|refund|exchange|replace)\b/i],
  ["person", /\b(who are you|are you (a )?(bot|robot|human|real)|talk to|speak to|speak with|real person|(a|real) human|agent|owner|complaint)\b/i],
  ["info", /\b(address|location|located|directions?|where (is|are)|map|timings?|open|opening|close|closed|closing|hours|phone|contact|sunday|holiday|khola|khulbe|bondho|bandh|thikana|kothay|khulega|kab tak)\b|\b(phone|mobile|contact) number\b|খোলা|বন্ধ|ঠিকানা|কোথায়/i],
];
const NOT_A_TOPIC = /\bclose ?up\b|\bcontact lens/i;
const EMERGENCY = /\b(overdos\w*|poison(ed|ing)?|unconscious|emergency|not breathing|can'?t breathe|heart attack|chest pain|seizure|suicid\w*|kill (myself|himself|herself))\b/i;
const THANKS = /^((thanks?|thank (you|u)|thx|ty|dhonnobad|dhanyavad|shukriya|ok(ay)?|great|nice|good|bye|ধন্যবাদ|so much|a lot|very much|sir|dada|bhai|bro)[\s,!.]*)+$/i;
const MENU_WORDS = /^(menu|browse|categories|items|what (all )?(do )?(you|u) (have|sell)|show (me )?(all )?(items|products))[\s?!.]*$/i;

export function topicOf(t) {
  if (NOT_A_TOPIC.test(t)) return null;
  const hit = TOPICS.find(([, words]) => words.test(t));
  return hit ? hit[0] : null;
}

const GREETING = /^(hi+|hello|hey|namaste|nomoskar|namaskar|start|help)\b/i;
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
  return menu(`Hi! Send me a product name, like Dettol or Horlicks, and I'll tell you if it's in stock and the price. ` +
    `You can ask for several at once, or something like "soap under 100".\n\n` +
    `For prescription medicines or advice, ${callLine(shop)} or visit ${shopLine(shop)}.${hours}`);
}

// A WhatsApp list. The row title comes back as an ordinary message, so it is searched like one.
function menu(body) {
  return { kind: "list", body, button: "See everyday items", rows: MENU.map((title, i) => ({ id: "menu:" + i, title })) };
}

// "10:30 am to 2:30 pm and 4:30 pm to 11 pm" against the clock in India.
export function openLine(hours, now) {
  const minutes = (h, m, half) => (Number(h) % 12) * 60 + Number(m || 0) + (half.toLowerCase() === "pm" ? 720 : 0);
  const slots = [...String(hours || "").matchAll(/(\d+)(?::(\d+))? ?(am|pm) to (\d+)(?::(\d+))? ?(am|pm)/gi)]
    .map((m) => ({ from: minutes(m[1], m[2], m[3]), to: minutes(m[4], m[5], m[6]), start: m[0].split(" to ")[0], end: m[0].split(" to ")[1] }));
  if (!slots.length) return "";
  const at = (Math.floor(now.getTime() / 60000) + 330) % 1440;
  const open = slots.find((x) => at >= x.from && at < x.to);
  if (open) return `By our usual hours we're open now, until ${open.end}.`;
  const next = slots.find((x) => at < x.from);
  return `By our usual hours we're closed now. We open at ${next ? next.start : slots[0].start + " tomorrow"}.`;
}

export function topicReply(topic, shop, now, asked = "") {
  if (topic === "prescription") {
    return text(`Medicines that need a prescription are sold only with one. Bring it to ${shopLine(shop)}. ` +
      `To check a particular medicine, ${callLine(shop)} and ask the pharmacist.`);
  }
  if (topic === "delivery") return text(`We don't deliver right now. You can buy at ${shopLine(shop)}. Send a product name and I'll check if it's in stock.`);
  if (topic === "payment") return text(`You pay at the shop when you buy. I can't take payments here. To ask which ways you can pay, ${callLine(shop)}.`);
  if (topic === "returns") return text(`For returns or exchanges, please ${callLine(shop)}, or bring the item and bill to ${shopLine(shop)}.`);
  if (topic === "person") return text(`I'm ${shop.name}'s automated assistant. I check stock and prices. To talk to a person, ${callLine(shop)}.`);
  const special = /sunday|holiday|puja|diwali|eid|christmas/i.test(asked)
    ? "I don't have separate Sunday or holiday timings, so please call before you come." : "";
  return shopInfoReply(shop, special || openLine(shop.hours, now));
}

function minorReply(shop) {
  return text(`Sorry, we can only share medicine stock with adults. Please visit ${shopLine(shop)} ` +
    `with a parent or guardian, or ask them to message us.`);
}

export function adviceReply(shop) {
  return text(`I can't give medical advice or discuss prescription medicines here. Please speak to the ` +
    `pharmacist at ${shopLine(shop)}, or ${callLine(shop)}.`);
}

function shopInfoReply(shop, first) {
  return text([first, shop.hours ? `Hours: ${shop.hours}` : "", `Address: ${shop.name}, ${shop.address || shop.place}`,
    shop.phone ? `Call: ${shop.phone}` : "Ask at the counter for our phone number."].filter(Boolean).join("\n"));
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

// Products for one thing the customer named. An empty list when nothing matches.
function lookUp(q, stock) {
  const { doc, index } = stock;
  const group = GROUPS.find(([words]) => words.test(q));
  if (group) {
    const byStock = (a, b) => doc.items[b][2] - doc.items[a][2] || a - b;
    let found = doc.items.map((_, i) => i).filter((i) => group[1].test(doc.items[i][0]));
    // Extra words such as a brand or size narrow the list, unless that would leave nothing.
    for (const w of cleanQuery(q.replace(group[0], " ")).split(" ").filter(Boolean)) {
      const fewer = found.filter((i) => norm(doc.items[i][0]).split(" ").some((t) => t.startsWith(w)));
      if (fewer.length) found = fewer;
    }
    if (found.length) return { found: found.sort(byStock), fuzzy: false };
  }
  const words = cleanQuery(q);
  if (!words) return { found: [], fuzzy: false };
  let res = search(index, words, 200);
  // A short first word must be a whole word, or "pan d" finds diaper pants.
  const first = words.split(" ")[0];
  if (/^[A-Z]{1,3}$/.test(first)) {
    res.hits = res.hits.filter((h) => norm(doc.items[h.i][0]).split(" ").includes(first));
  }
  if (!res.hits.length) {
    // "dettol bhalo ta": keep only words that are exactly a brand we can talk about.
    const brands = new Set(doc.items.map((it) => norm(it[0]).split(" ")[0]));
    const known = words.split(" ").filter((w) => w.length > 3 && brands.has(w));
    if (known.length) return { found: search(index, known[0], 200).hits.map((h) => h.i), fuzzy: false, guess: true };
  }
  return { found: res.hits.map((h) => h.i), fuzzy: res.fuzzy };
}

// stock: { doc, index } holding only what this person may see, or null if not loaded.
// priceOf(row, companies): optional, [low, high, percent] when there is a discount. The percent
// is null for a fixed rupee price.
// queries: what the customer asked, or several product names when the AI split a message.
// from: how many matches were already shown ("Show more").
export function answer(queries, stock, shop, original, priceOf, from = 0) {
  if (!stock) {
    return { replies: [text(`The stock list is updating. Please try again in a few minutes, or ${callLine(shop)}.`)] };
  }
  const items = stock.doc.items;
  const all = queries.join(", ");
  const limit = all.match(/\b(?:under|below|less than|within|up ?to|max(?:imum)?)\s*(?:rs\.?|inr|\u20B9)?\s*(\d+)/i);
  const cheap = /\b(cheap(est)?|lowest|sasta|sosta)\b/i.test(all);
  const plain = (q) => (limit ? q.replace(limit[0], " ") : q);
  const ours = (i) => (priceOf ? priceOf(items[i], stock.doc.companies) : null);
  const cost = (i) => (ours(i) || [items[i][3]])[0];
  const most = (i) => (ours(i) || [0, items[i][4]])[1]; // dearest batch, so "under 300" stays under 300

  // Several products in one message, unless the whole message is one name ("Clean & Clear").
  let asks = queries.map((q) => ({ q, ...lookUp(plain(q), stock) }));
  if (asks.length === 1 && (!asks[0].found.length || asks[0].fuzzy || asks[0].guess)) {
    const parts = plain(queries[0]).split(/,|\n|&|\+|\b(?:and|aur|ebong)\b/i).filter((q) => cleanQuery(q)).slice(0, 4);
    const split = parts.map((q) => ({ q, ...lookUp(q, stock) }));
    if (parts.length > 1 && split.some((x) => x.found.length)) asks = split;
  }
  for (const x of asks) {
    if (limit) x.found = x.found.filter((i) => items[i][2] && cost(i) > 0 && most(i) <= Number(limit[1]));
    if (cheap) x.found = x.found.filter((i) => items[i][2] && cost(i) > 0).sort((a, b) => cost(a) - cost(b));
  }

  const each = asks.length > 1 ? 2 : MAX_LIST;
  const shown = [...new Set(asks.flatMap((x) => x.found.slice(from, from + each)))];
  if (!shown.length) {
    if (!/[a-z]/i.test(original)) {
      return { notFound: true, replies: [text("Please type the product name in English letters, like Dettol.\n" +
        "\u0985\u09A8\u09C1\u0997\u09CD\u09B0\u09B9 \u0995\u09B0\u09C7 \u0987\u0982\u09B0\u09C7\u099C\u09BF \u0985\u0995\u09CD\u09B7\u09B0\u09C7 \u09A8\u09BE\u09AE \u09B2\u09BF\u0996\u09C1\u09A8, \u09AF\u09C7\u09AE\u09A8 Dettol.")] };
    }
    const about = `"${original.trim().slice(0, 60)}"`;
    return {
      replies: [text((limit ? `I couldn't find anything in stock for ${about}. Try a higher price, or `
        : `I couldn't find ${about} among the items I can check here. Check the spelling, or `) +
        `${callLine(shop)}. The pharmacist can help with everything else, including prescription medicines.`)],
      notFound: true,
    };
  }
  // One short block per product. *text* is bold in WhatsApp.
  const blocks = shown.map((i) => {
    const it = items[i];
    const name = `*${prettyName(it[0])}*\n`;
    if (!it[2]) return `${name}\u274C Out of stock`;
    if (!(it[3] > 0)) return `${name}\u2705 In stock`;
    const p = ours(i);
    return `${name}\u2705 In stock\nMRP: ${range(it[3], it[4])}` +
      (p ? `\nDiscount: ${discountText(it, p)}\nDiscounted Price: *${range(p[0], p[1])}*` : "");
  });
  if (asks.some((x) => x.fuzzy && x.found.length)) blocks.unshift("Closest matches:");
  const missing = asks.filter((x) => !x.found.length).map((x) => `"${x.q.trim().slice(0, 40)}"`);
  if (missing.length) blocks.push(`I couldn't find ${missing.join(" or ")}. Please ${callLine(shop)} about that.`);
  const when = formatAsOf(stock.doc.asOf);
  const foot = [when ? `Stock as of ${when}. It can change.` : "", `Visit: ${shopLine(shop)}`,
    shop.phone ? `Call: ${shop.phone}` : ""].filter(Boolean).join("\n");
  const total = asks.length > 1 ? 0 : asks[0].found.length;
  if (total > from + each) {
    const body = [...blocks, `Showing ${from + 1} to ${from + shown.length} of ${total}.`, foot].join("\n\n");
    // WhatsApp allows 1024 characters above buttons and 256 in a button's hidden id.
    if (body.length <= 1024 && original.length <= 200) {
      return { replies: [{ kind: "buttons", body, buttons: [{ id: `more:${from + each}:${original}`, title: "Show more" }] }] };
    }
    blocks.push(`More matches found. Send the full name, like "volini gel 30".`);
  }
  return { replies: [text([...blocks, foot].join("\n\n"))] };
}

// inbound: { type, text, buttonId }
// user: stored state { age: "yes" | "no", pending, optOut }
// Returns { replies, user (new state, or null if unchanged), query (set when the caller
//           should search, possibly with AI help) }
export function decide(inbound, user, shop, now = new Date()) {
  const before = JSON.stringify(user || {});
  const u = Object.assign({}, user || {});
  const out = (replies, query) => ({ replies, user: JSON.stringify(u) !== before ? u : null, query: query || null, from });
  const more = /^more:(\d+):([\s\S]+)$/.exec(inbound.buttonId || "");
  const from = more ? Number(more[1]) : 0;
  const t = (more ? more[2] : inbound.text || "").trim();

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
  if (EMERGENCY.test(t)) {
    return out([text(`If someone is in danger, call 112 now or go to the nearest hospital. I'm an automated ` +
      `assistant and can't help with emergencies.`)]);
  }
  const topic = topicOf(t);
  if (topic) return out([topicReply(topic, shop, now, t)]);
  if (ADVICE.test(t)) return out([adviceReply(shop)]);
  if (THANKS.test(t)) return out([text(`${/^(ok|great|nice|good|bye)/i.test(t) ? "Okay!" : "You're welcome!"} Send a product name anytime.`)]);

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
  if (MENU_WORDS.test(t)) return out([menu("Pick one, or type any product name.")]);
  if (/\b(discounts?|offers?)\b/i.test(t) && !cleanQuery(t)) {
    return out([text("Some items have a discount. Send a product name and I'll show its MRP, discount and price.")]);
  }
  if (!cleanQuery(t) && /[a-z]/i.test(t) && !GROUPS.some(([words]) => words.test(t))) {
    return out([menu("Which product are you looking for? Type its name, or pick one here.")]);
  }
  return out([], t);
}

export function makeStock(doc) {
  return { doc, index: buildIndex(doc) };
}
