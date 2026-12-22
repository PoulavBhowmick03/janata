// End-to-end tests for the bot: real worker code, fake WhatsApp, fake catalogue host, fake AI.
//   node test/run.js [path/to/catalogue.json]
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import worker, { Shop } from "../src/worker.js";
import { openLine, prettyName } from "../src/bot.js";
import { blockedReason, isEveryday, isInfantProduct, shopPrices, emptyDiscounts } from "../src/rules.js";

const CATALOGUE = readFileSync(process.argv[2] || new URL("../../catalogue.json", import.meta.url), "utf8");
const SECRET = "test-app-secret";

const kv = new Map();
const sent = [];
let aiCalls = 0;

const env = {
  STATE: {
    async get(k) { return kv.has(k) ? kv.get(k) : null; },
    async put(k, v) { kv.set(k, v); },
  },
  WHATSAPP_TOKEN: "test-token",
  APP_SECRET: SECRET,
  VERIFY_TOKEN: "verify-me",
  PHONE_NUMBER_ID: "PNID",
  CATALOGUE_URL: "https://catalogue.test/catalogue.json",
  GRAPH_BASE: "https://graph.test",
  GRAPH_VERSION: "v23.0",
  SHOP_NAME: "Janata Pharmacy",
  SHOP_PLACE: "Sonarpur Bazar, Kolkata",
  SHOP_PHONE: "+91 98300 00000",
  SHOP_HOURS: "9 am to 10 pm",
  SHOW_SUGGESTED: "1",
};

// A stand-in for the Durable Object: same class, storage kept in memory.
const stored = new Map();
let shopObject;
const newShopObject = () => (shopObject = new Shop({ storage: {
  async get(k) { return stored.has(k) ? structuredClone(stored.get(k)) : undefined; },
  async put(k, v) {
    if (typeof k === "object") for (const [name, value] of Object.entries(k)) stored.set(name, structuredClone(value));
    else stored.set(k, structuredClone(v));
  },
} }, env));
newShopObject();
env.SHOP = { idFromName: (n) => n, get: () => ({ fetch: (url, opts) => shopObject.fetch(new Request(url, opts)) }) };

globalThis.fetch = async (url, opts = {}) => {
  url = String(url);
  if (url.startsWith("https://catalogue.test/")) return new Response(CATALOGUE, { headers: { "content-type": "application/json" } });
  if (url.startsWith("https://graph.test/")) {
    const body = JSON.parse(opts.body);
    if (opts.headers.Authorization !== "Bearer test-token") return new Response("{}", { status: 401 });
    sent.push({ url, body });
    return new Response(JSON.stringify({ messages: [{ id: "wamid.out" + sent.length }] }));
  }
  if (url.startsWith("https://anthropic.test/")) {
    aiCalls++;
    const msg = JSON.parse(opts.body).messages[0].content;
    const reply = /ডেটল/.test(msg) ? { products: ["Dettol"], advice: false }
      : /জ্বর/.test(msg) ? { products: [], advice: true } : { products: [], advice: false };
    return new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify(reply) }] }));
  }
  throw new Error("unexpected fetch " + url);
};

let n = 0;
function makeCtx() {
  const jobs = [];
  return { ctx: { waitUntil: (p) => jobs.push(p) }, done: () => Promise.all(jobs) };
}

async function post(bodyObj, { sign = true } = {}) {
  const raw = JSON.stringify(bodyObj);
  const sig = "sha256=" + createHmac("sha256", sign ? SECRET : "wrong").update(raw).digest("hex");
  const { ctx, done } = makeCtx();
  const res = await worker.fetch(new Request("https://bot.test/webhook", {
    method: "POST", headers: { "x-hub-signature-256": sig, "content-type": "application/json" }, body: raw,
  }), env, ctx);
  await done();
  return res;
}

function wrap(messages, phoneId = "PNID") {
  return { object: "whatsapp_business_account", entry: [{ id: "WABA", changes: [{ field: "messages",
    value: { messaging_product: "whatsapp", metadata: { display_phone_number: "15550000000", phone_number_id: phoneId },
      contacts: [{ profile: { name: "Test" }, wa_id: messages[0].from }], messages } }] }] };
}
const textMsg = (from, body, id) => ({ from, id: id || "wamid.in" + (++n), timestamp: "1", type: "text", text: { body } });
const buttonMsg = (from, id, title) => ({ from, id: "wamid.in" + (++n), timestamp: "1", type: "interactive",
  interactive: { type: "button_reply", button_reply: { id, title } } });

async function say(from, body) {
  const before = sent.length;
  await post(wrap([textMsg(from, body)]));
  return sent.slice(before).filter((s) => s.body.to === from);
}
async function tap(from, id, title) {
  const before = sent.length;
  await post(wrap([buttonMsg(from, id, title)]));
  return sent.slice(before).filter((s) => s.body.to === from);
}
const bodyOf = (s) => (s.body.type === "text" ? s.body.text.body : s.body.interactive.body.text);

// The part of a reply about one product, or undefined.
// Works for the single-product layout, the one-line-each layout and the out-of-stock line.
const block = (reply, name) => {
  const full = prettyName(name);
  const single = reply.split("\n\n").find((b) => b.startsWith(`*${full}*`));
  if (single) return single;
  let brand = "";
  for (const line of reply.split("\n")) {
    const head = /^✅ \*(?:(.+), )?in stock\*$/i.exec(line);
    if (head) brand = head[1] ? head[1] + " " : "";
    if (line.startsWith("• ") && (line + ":").startsWith("• " + (full.startsWith(brand) ? full.slice(brand.length) : full) + ":")) return "In stock " + line;
    if (line.startsWith("❌ Out of stock: ") && line.includes(full)) return "Out of stock";
  }
};

const results = [];
function check(name, cond, detail) {
  results.push([name, !!cond]);
  console.log((cond ? "PASS " : "FAIL ") + name + (detail ? "\n     " + String(detail).replace(/\n/g, "\n     ") : ""));
}

// 1. Meta's webhook subscription check
{
  const { ctx } = makeCtx();
  const ok = await worker.fetch(new Request("https://bot.test/webhook?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=12345"), env, ctx);
  const bad = await worker.fetch(new Request("https://bot.test/webhook?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=12345"), env, ctx);
  check("webhook verify: right token echoes challenge, wrong token 403", ok.status === 200 && (await ok.text()) === "12345" && bad.status === 403);
}

// 2. Forged request is rejected and nothing is sent
{
  const before = sent.length;
  const res = await post(wrap([textMsg("911111111111", "dettol")]), { sign: false });
  check("bad signature rejected (401), no reply sent", res.status === 401 && sent.length === before);
}

// 3. No owner page or upload until the keys are set
{
  const call = (path, init) => worker.fetch(new Request("https://bot.test" + path, init), env, makeCtx().ctx);
  const page = await call("/shop");
  const data = await call("/shop/data");
  const up = await call("/stock", { method: "POST", body: "{}" });
  check("owner page and upload are off until ADMIN_KEY and SYNC_KEY exist",
    page.status === 200 && data.status === 503 && up.status === 503);
}

// 4. New person asks for a product: age check first, then the answer
{
  const r1 = await say("911111111111", "do you have dettol?");
  const gate = r1[0];
  check("first message gets the 18+ question with two buttons",
    r1.length === 1 && gate.body.type === "interactive" && gate.body.interactive.action.buttons.length === 2, bodyOf(gate));
  const r2 = await tap("911111111111", "age_yes", "Yes, I'm 18+");
  check("after Yes, the pending question is answered", r2.length === 1 && /In stock/.test(block(bodyOf(r2[0]), "DETTOL LIQUID 60ML 1")), bodyOf(r2[0]));
}

// 5. Confirmed adult, typo and units
{
  const r = await say("911111111111", "vicks vaporab 25gm");
  check("typo still finds Vicks VapoRub 25gm", !!block(bodyOf(r[0]), "VICKS VAPORUB 25GM 1"), bodyOf(r[0]));
  const r2 = await say("911111111111", "volini gel 30 ache?");
  check("Banglish filler words ignored", /Volini Gel 30gm/.test(bodyOf(r2[0])), bodyOf(r2[0]));
}

// 6. Prescription item never discussed
{
  const r = await say("911111111111", "azithral 500 available?");
  const b = bodyOf(r[0]);
  check("prescription item: no stock or price given", /couldn't find/.test(b) && !/In stock|MRP/.test(b), b);
}

// 7. Medical advice refused
{
  const r = await say("911111111111", "can I take volini for back pain, what dose?");
  check("advice question goes to the pharmacist", /can't give medical advice/.test(bodyOf(r[0])) && !/VOLINI/.test(bodyOf(r[0])), bodyOf(r[0]));
}

// 8. Photo (likely a prescription) not processed
{
  const before = sent.length;
  await post(wrap([{ from: "911111111111", id: "wamid.img1", timestamp: "1", type: "image", image: { id: "MEDIA1", mime_type: "image/jpeg" } }]));
  const r = sent.slice(before);
  check("photo gets 'don't send prescriptions here'", r.length === 1 && /don't send prescriptions/.test(bodyOf(r[0])), bodyOf(r[0]));
}

// 9. Under 18
{
  await say("922222222222", "hi");
  const r = await tap("922222222222", "age_no", "No, under 18");
  const r2 = await say("922222222222", "dettol");
  check("under-18: no stock shown, now or later", /only share medicine stock with adults/.test(bodyOf(r[0])) &&
    /only share medicine stock with adults/.test(bodyOf(r2[0])) && !/In stock/.test(bodyOf(r2[0])), bodyOf(r2[0]));
}

// 10. Shop info needs no age check
{
  const r = await say("933333333333", "what time do you open? address?");
  check("shop info answered for anyone", /9 am to 10 pm/.test(bodyOf(r[0])) && /\+91 98300 00000/.test(bodyOf(r[0])), bodyOf(r[0]));
}

// 11. Same message delivered twice by Meta: one reply
{
  const before = sent.length;
  const m = textMsg("911111111111", "eno", "wamid.dup1");
  await post(wrap([m]));
  await post(wrap([m]));
  check("duplicate delivery answered once", sent.length - before === 1);
}

// 12. Other number's messages ignored
{
  const before = sent.length;
  await post(wrap([textMsg("911111111111", "dettol")], "OTHER_PNID"));
  check("message to a different phone number ID ignored", sent.length === before);
}

// 13. STOP
{
  const r = await say("911111111111", "STOP");
  check("STOP acknowledged", /unsubscribed/.test(bodyOf(r[0])), bodyOf(r[0]));
}

// 14. Optional AI: Bengali script
{
  env.ANTHROPIC_API_KEY = "test-key";
  env.ANTHROPIC_BASE = "https://anthropic.test";
  const r = await say("911111111111", "ডেটল আছে?");
  check("AI reads Bengali script and the bot answers from stock", !!block(bodyOf(r[0]), "DETTOL LIQUID 60ML 1") && aiCalls === 1, bodyOf(r[0]));
  const r2 = await say("911111111111", "জ্বর হলে কি খাব?");
  check("AI flags an advice question in Bengali", /can't give medical advice/.test(bodyOf(r2[0])), bodyOf(r2[0]));
  delete env.ANTHROPIC_API_KEY;
}

// The owner's page and the shop PC upload
env.ADMIN_KEY = "owner-key-0123456789";
env.SYNC_KEY = "shop-pc-key-0123456789";
const call = (path, init) => worker.fetch(new Request("https://bot.test" + path, init), env, makeCtx().ctx);
const owner = (path, body, key = env.ADMIN_KEY) => call(path, body
  ? { method: "POST", headers: { "x-admin-key": key }, body: JSON.stringify(body) }
  : { headers: { "x-admin-key": key } });
const adult = "955555555555";
await say(adult, "hi");
await tap(adult, "age_yes", "Yes, I'm 18+");
const ask = async (q, from = adult) => bodyOf((await say(from, q))[0]);
const catalogue = JSON.parse(CATALOGUE);
const row = (name) => catalogue.items.find((i) => i[0] === name);

{
  const wrong = await owner("/shop/data", null, "owner-key-0123456788");
  const right = await owner("/shop/data");
  const d = await right.json();
  check("owner data needs the right key and lists every product",
    wrong.status === 401 && right.status === 200 && d.items.length === catalogue.items.length && d.suggested.length === 119 &&
    Object.keys(d.blocked).length > 150 && d.infant.length > 30, `${d.items.length} products, ${Object.keys(d.blocked).length} never shown, ${d.infant.length} baby items`);
}

{
  const before = await ask("dettol liquid");
  const names = catalogue.items.map((i) => i[0]).filter((n) => block(before, n));
  const res = await owner("/shop/show", { names, show: false });
  const after = await ask("dettol liquid");
  check("owner hides a medicine and customers stop seeing it at once",
    res.status === 200 && names.length > 0 && !names.some((n) => block(after, n)), after);
  await owner("/shop/show", { names, show: true });
  check("and can show it again", !!block(await ask("dettol liquid"), names[0]));
}

{
  const hidden = await ask("pan 40");
  await owner("/shop/show", { names: ["PAN 40MG TAB 20"], show: true, packChecked: true });
  const shown = await ask("pan 40");
  check("a medicine outside the suggestions is hidden until the owner allows it",
    !block(hidden, "PAN 40MG TAB 20") && block(shown, "PAN 40MG TAB 20") === "*Pan 40mg Tab 20*\n✅ In stock\nMRP: ₹257.05", shown);
  const unknown = await owner("/shop/show", { names: ["NOT A REAL ITEM"], show: true });
  check("unknown names are refused", unknown.status === 400);
}

{
  const line = async () => block(await ask("pan 40"), "PAN 40MG TAB 20");
  const set = (b) => owner("/shop/discount", b);
  await set({ scope: "all", pct: 10 });
  const all = await line();
  const company = catalogue.companies[row("PAN 40MG TAB 20")[1]];
  await set({ scope: "company", key: company, pct: 12 });
  const co = await line();
  await set({ scope: "brand", key: "pan", pct: 15 });
  const brand = await line();
  await set({ scope: "item", key: "PAN 40MG TAB 20", price: 200 });
  const item = await line();
  check("discount order: all, then company, then brand, then the medicine itself",
    all.includes("Discounted Price: *₹231.35") && co.includes("Discounted Price: *₹226.2") && brand.includes("Discounted Price: *₹218.49") && item.includes("Discounted Price: *₹200"),
    [all, co, brand, item].join("\n"));
  await set({ scope: "item", key: "PAN 40MG TAB 20", pct: 0 });
  check("reply lists MRP, discount and discounted price", brand === "*Pan 40mg Tab 20*\n✅ In stock\nMRP: ₹257.05\nDiscount: 15%\nDiscounted Price: *₹218.49*" &&
    item.includes("Discount: 22.1%"), brand + "\n" + item);
  check("0% on one medicine means plain MRP for it", !(await line()).includes("Discounted Price"));
  for (const b of [{ scope: "item", key: "PAN 40MG TAB 20" }, { scope: "brand", key: "PAN" }, { scope: "company", key: company }]) await set(b);
  check("removing rules falls back to the shop discount", (await line()).includes("Discounted Price: *₹231.35"));
  const refused = await Promise.all([
    set({ scope: "item", key: "PAN 40MG TAB 20", price: 300 }),
    set({ scope: "all", pct: 95 }),
    set({ scope: "company", key: "NO SUCH CO", pct: 5 }),
    set({ scope: "brand", key: "ZZQQ", pct: 5 }),
  ]);
  check("above-MRP price, huge discount, unknown company and unknown brand refused", refused.every((r) => r.status === 400));
}

{
  const set = (b) => owner("/shop/discount", b);
  const name = "PAN 40MG TAB 20";
  const i = catalogue.items.findIndex((x) => x[0] === name);
  const company = catalogue.companies[row(name)[1]];
  const steps = [];
  for (const b of [{ scope: "type", key: "Tablets", pct: 11 }, { scope: "company", key: company, pct: 12 },
    { scope: "combo", key: company + "|Tablets", pct: 13 }, { scope: "items", names: [name, "LACTOGEN 1 400GM REFIL 1"], pct: 20 }]) {
    steps.push((await (await set(b)).json()).ours[i]);
  }
  check("type, company, type+company and selected medicines each beat the wider rule",
    steps.map((s) => s[2]).join() === "type,company,combo,item" && steps[0][0] === 228.77 && steps[3][0] === 205.64, JSON.stringify(steps));
  const d = (await (await set({ scope: "items", names: [name] })).json()).discounts;
  check("bulk discount skips baby milk and bulk remove works", !Object.keys(d.item).length);
  for (const b of [{ scope: "type", key: "Tablets" }, { scope: "company", key: company }, { scope: "combo", key: company + "|Tablets" }]) await set(b);
  const names = catalogue.items.map((x) => x[0]);
  const many = await owner("/shop/show", { names: names.slice(0, 101), show: true });
  const inj = await owner("/shop/show", { names: ["PAN 40MG TAB 20", names.find((x) => / INJ /.test(x))], show: true });
  const badType = await set({ scope: "type", key: "Nope", pct: 5 });
  check("showing over 100 at once, injections in bulk and unknown types are refused", [many, inj, badType].every((r) => r.status === 400));
  const undo = await (await owner("/shop/show", { names: [name], show: null })).json();
  check("undo returns a medicine to not chosen", !(name in undo.approvals));
  await owner("/shop/show", { names: [name], show: true, packChecked: true });
}

{
  const baby = "LACTOGEN 1 400GM REFIL 1";
  const refused = await owner("/shop/show", { names: [baby], show: true, packChecked: true });
  const reply = await ask("lactogen 1");
  const direct = await owner("/shop/discount", { scope: "item", key: baby, pct: 5 });
  const b = block(reply, baby);
  check("baby milk can never be shown or discounted", refused.status === 400 && !b && direct.status === 400);
  check("bandages, thermometers, insulin and test kits can never be shown; look-alike names can",
    ["DETTOL PLASTER WASHPROOF 110", "HICKS DIGITAL THERMOMETER 1", "HUMAN MIXTARD 30/70 40U 10ML 1", "PREGA NEWS 1", "VOVERAN INJECTION 1ML 1"].every(blockedReason) &&
    !["PREGALIN 50MG CAP 10", "JOHNSONS COTTON BUDS 30P 1", "HAIR 4U 2% LOTION 1", "LANCET TAB 10", "PAN 40MG TAB 20"].some(blockedReason));
  check("baby items recognised, ordinary ones not",
    ["CERELAC STAGE 1 RICE 1", "NANPRO 2 400GM REFIL 1", "NESTLE PRENAN 400GM JAR 1", "NAN LO LAC INFANT FORMULA 1", "MORISON FEEDER 125ML 1"].every(isInfantProduct) &&
    !["CALSTAGE TAB 10", "NANDROLONE TAB", "DETTOL LIQUID 60ML 1", "PAN 40MG TAB 20"].some(isInfantProduct));
}

{
  const d = emptyDiscounts();
  d.item.X = { price: 170 };
  check("a fixed price is never above a batch's MRP", JSON.stringify(shopPrices("X", "", 165, 181, d)) === "[165,170]");
}

{
  env.TESTER_NUMBERS = "+91 96666 66666";
  await say("919666666666", "hi");
  await tap("919666666666", "age_yes", "Yes, I'm 18+");
  const t = await ask("azithral 500", "919666666666");
  const c = await ask("azithral 500");
  check("tester searches everything, customer does not", /Azithral 500/.test(t) && !/Azithral/.test(c), t);
  delete env.TESTER_NUMBERS;
}

{
  env.SHOW_SUGGESTED = "0";
  newShopObject(); // as after a redeploy
  const b = await ask("volini gel 30");
  const kept = await ask("pan 40");
  check("with suggestions off, only what the owner ticked shows (and his choices survive a redeploy)",
    !block(b, "VOLINI GEL 30GM 1") && /In stock/.test(block(kept, "PAN 40MG TAB 20")), b);
  const soap = "JOHNSONS BABY SOAP 100GM 1";
  const before = block(await ask("johnsons baby soap 100"), soap);
  await owner("/shop/show", { names: [soap], show: false });
  const after = block(await ask("johnsons baby soap 100"), soap);
  check("everyday goods show without being ticked, until the owner hides them", before && !after, before);
  check("no medicine, medicated soap, condom, device or baby food counts as everyday",
    !["PAN 40MG TAB 20", "KETO SOAP 100GM 1", "CANDID SOAP 75GM 1", "DUREX CONDOM 3PC 1", "HICKS DIGITAL THERMOMETER 1",
      "NESTLE PRENAN 400GM JAR 1", "JUNIOR HORLICKS 500GM JAR 1", "HIMALAYA BABY RUB 15ML 1", "DERMADEW ACNE SOAP 75GM 1"].some(isEveryday));
  env.SHOW_SUGGESTED = "1";
  newShopObject();
}

{
  const upload = (body, key = env.SYNC_KEY) => call("/stock", { method: "POST", headers: { "x-sync-key": key }, body });
  const fresh = JSON.parse(CATALOGUE);
  fresh.asOf = "2026-12-23T09:15:00+05:30";
  row("PAN 40MG TAB 20");
  fresh.items.find((i) => i[0] === "PAN 40MG TAB 20").splice(2, 3, 0, 0, 0);
  const wrong = await upload(JSON.stringify(fresh), "nope-nope-nope-nope");
  const ownerKey = await upload(JSON.stringify(fresh), env.ADMIN_KEY);
  const leak = JSON.parse(JSON.stringify(fresh));
  leak.items[0].push(12.5); // a sixth column, as if cost had slipped in
  const extra = await upload(JSON.stringify(leak));
  const good = await upload(JSON.stringify(fresh));
  const again = await (await upload(JSON.stringify(fresh))).json();
  check("upload needs the shop PC key and refuses extra columns",
    wrong.status === 401 && ownerKey.status === 401 && extra.status === 400 && good.status === 200 && again.same === true);
  const b = await ask("pan 40");
  check("the bot answers from the uploaded stock, keeping the owner's choices",
    /Out of stock/.test(block(b, "PAN 40MG TAB 20")) && /23 Dec/.test(b), b);
}

check("product names are readable", ["4 QUIN BROM EYE DROP 1", "TELMA AM TAB 15", "EOFIL FORTE TAB X 10`S", "ELECTRAL POWDER 21.8GM X 30"].map(prettyName).join("|") ===
  "4 Quin Brom Eye Drop|Telma AM Tab 15|Eofil Forte Tab X 10'S|Electral Powder 21.8gm X 30");

{
  const who = "977777777777";
  await say(who, "hi");
  const hello = (await tap(who, "age_yes", "Yes, I'm 18+"))[0];
  check("welcome comes with a list of everyday items", hello.body.interactive.type === "list" &&
    hello.body.interactive.action.sections[0].rows.length === 10 && hello.body.interactive.action.button.length <= 20 &&
    hello.body.interactive.action.sections[0].rows.every((r) => r.title.length <= 24));
  const a = async (q) => {
    const { body } = (await say(who, q))[0];
    const rows = body.type === "interactive" && body.interactive.type === "list" ? body.interactive.action.sections[0].rows : [];
    return [bodyOf({ body }), ...rows.map((x) => x.title)].join("\n");
  };
  const two = await a("dettol and boroline");
  check("two products in one message are both answered", /Dettol/.test(two) && /Boroline/.test(two), two);
  const mixed = await a("dettol, azithral 500");
  check("a product we can't discuss is named as not found, without stock or price", /Dettol/.test(mixed) && /couldn't find "azithral 500"/.test(mixed));
  check("words customers use find the right products", /Whisper|Stayfree|Sofy|Carefree/.test(await a("sanitary pads")) &&
    /Pampers/.test(await a("baby diapers size L")) && /Sensodyne/.test(await a("toothpaste")) && /Ensure|Horlicks/.test(await a("health drinks")));
  const under = [...(await a("horlicks under 300")).matchAll(/off: \*.*?₹([\d.]+)\*/g)].map((m) => Number(m[1]));
  check("a price limit is respected, even for the dearest batch", under.length > 0 && under.every((n) => n <= 300), under.join());
  const talk = [["how much is dettol", /in stock/], ["how much crocin should i take", /medical advice/], ["medicine for fever", /medical advice/],
    ["do you deliver?", /don't deliver/], ["can i pay by upi", /at the shop/], ["can i return it", /returns/], ["who are you", /automated/],
    ["thank you", /welcome/], ["painkillers", /Our pharmacist can tell/], ["any cough syrup?", /Our pharmacist can tell/], ["any discount?", /MRP, discount/], ["do i need a prescription for pan 40", /ask the pharmacist/],
    ["he took an overdose", /112/], ["are you open on sunday", /call before you come/], ["ডেটল", /English letters/], ["pan d under 500", /couldn't find/],
    ["vim", /Vim Dish/i], ["eno", /Eno/i]];
  const wrong = [];
  for (const [q, want] of talk) { const got = await a(q); if (!want.test(got)) wrong.push(q + " -> " + got); }
  check("everyday questions get the right kind of answer", !wrong.length, wrong.join("\n"));
  const first = (await say(who, "whisper"))[0].body.interactive;
  const id = first.action.buttons[0].reply.id;
  const next = bodyOf((await tap(who, id, "Show more"))[0]);
  check("Show more gives the next eight", /Showing 1 to 8/.test(first.body.text) && /Showing 9 to 16/.test(next) && first.body.text.length <= 1024 && id.length <= 256);
  const at = (utc) => openLine("10:30 am to 2:30 pm and 4:30 pm to 11 pm", new Date("2026-12-22T" + utc + ":00Z"));
  check("open or closed is worked out in Indian time", /open now, until 2:30 pm/.test(at("06:00")) && /open at 4:30 pm/.test(at("10:00")) &&
    /open now, until 11 pm/.test(at("17:29")) && /10:30 am tomorrow/.test(at("17:30")) && /open at 10:30 am\./.test(at("20:00")));
}

{
  const who = "977777777777";
  const pads = (await say(who, "sanitary pads"))[0].body.interactive;
  const rows = pads.action.sections[0].rows;
  const whisper = rows.find((x) => x.title === "Whisper");
  const got = (await tap(who, whisper.id, whisper.title))[0].body;
  const text = got.interactive.body.text;
  const nextId = got.interactive.action.buttons[0].reply.id;
  const more = bodyOf((await tap(who, nextId, "Show more"))[0]);
  check("many matches: asks for the brand, then shows only that brand, page by page", pads.type === "list" && rows.length <= 10 &&
    rows.every((x) => x.id.length <= 200 && x.title.length <= 24) && /^✅ \*Whisper, in stock\*/.test(text) &&
    !/Stayfree|Out of stock/.test(text) && /^✅ \*Whisper, in stock\*/.test(more), text);
  const all = rows.find((x) => x.title === "All brands");
  check("All brands lists everything", /Showing 1 to 8/.test(bodyOf((await tap(who, all.id, all.title))[0])));
  check("browsing hides what is out of stock, asking by name does not", !/Out of stock/.test(await ask("toothbrush", who)) && /Out of stock/.test(await ask("vim", who)));
}

{
  const name = "AZITHRAL 500MG TAB 5";
  const real = catalogue.items.map((x) => x[0]).find((n) => n.startsWith("AZITHRAL 500")) || name;
  const without = await owner("/shop/show", { names: [real], show: true });
  // As saved before the pack check existed: shown, but never checked.
  stored.set("approvals", { ...stored.get("approvals"), [real]: true });
  newShopObject();
  const old = block(await ask("azithral 500"), real);
  const ok = await owner("/shop/show", { names: [real], show: true, packChecked: true });
  const now = block(await ask("azithral 500"), real);
  check("a medicine outside the safe lists needs the pack check, also if it was shown before the check existed",
    without.status === 400 && !old && ok.status === 200 && !!now);
  await owner("/shop/show", { names: [real], show: false });
}

{
  stored.delete("missed");
  await ask("azithral 500");
  await ask("azithral 500 ache?");
  await ask("my number is 9876543210 call me about azithral");
  await ask("pan d and dettol");
  const { missed } = await (await owner("/shop/data")).json();
  check("missed searches are counted, without phone numbers", missed["AZITHRAL 500"].n === 2 && missed["PAN D"].n === 1 &&
    !/98765|977777|955555/.test(JSON.stringify(missed)), JSON.stringify(missed));
  const after = await (await owner("/shop/missed", { key: "PAN D" })).json();
  check("the owner can remove one", !("PAN D" in after.missed) && "AZITHRAL 500" in after.missed && (await owner("/shop/missed", { key: "X" }, "wrong-key-000000")).status === 401);
}

const failed = results.filter(([, ok]) => !ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
