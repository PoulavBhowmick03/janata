// End-to-end tests for the bot: real worker code, fake WhatsApp, fake catalogue host, fake AI.
//   node test/run.js [path/to/catalogue.json]
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import worker from "../src/worker.js";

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
};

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

// 3. Cron builds the OTC-only stock list
{
  const { ctx, done } = makeCtx();
  await worker.scheduled({}, env, ctx);
  await done();
  const stock = JSON.parse(kv.get("otc_stock") || "{}");
  const names = (stock.items || []).map((i) => i[0]);
  const rx = names.filter((nm) => /AZITHRAL|RANTAC|DOLO|PANTOP|SYP/.test(nm));
  check("cron stored only allowlisted items", names.length > 20 && names.length <= 119 && !names.some((n) => /CALPOL T TAB|VAGINAL/.test(n)) && rx.length === 0, `${names.length} items, asOf ${stock.asOf}`);
}

// 4. New person asks for a product: age check first, then the answer
{
  const r1 = await say("911111111111", "do you have dettol?");
  const gate = r1[0];
  check("first message gets the 18+ question with two buttons",
    r1.length === 1 && gate.body.type === "interactive" && gate.body.interactive.action.buttons.length === 2, bodyOf(gate));
  const r2 = await tap("911111111111", "age_yes", "Yes, I'm 18+");
  check("after Yes, the pending question is answered", r2.length === 1 && /DETTOL LIQUID/.test(bodyOf(r2[0])) && /in stock/.test(bodyOf(r2[0])), bodyOf(r2[0]));
}

// 5. Confirmed adult, typo and units
{
  const r = await say("911111111111", "vicks vaporab 25gm");
  check("typo still finds Vicks VapoRub 25gm", /VICKS VAPORUB 25GM/.test(bodyOf(r[0])), bodyOf(r[0]));
  const r2 = await say("911111111111", "volini gel 30 ache?");
  check("Banglish filler words ignored", /VOLINI GEL 30GM/.test(bodyOf(r2[0])), bodyOf(r2[0]));
}

// 6. Prescription item never discussed
{
  const r = await say("911111111111", "azithral 500 available?");
  const b = bodyOf(r[0]);
  check("prescription item: no stock or price given", /couldn't find/.test(b) && !/in stock|MRP/.test(b), b);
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
    /only share medicine stock with adults/.test(bodyOf(r2[0])) && !/DETTOL/.test(bodyOf(r2[0])), bodyOf(r2[0]));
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
  check("AI reads Bengali script and the bot answers from stock", /DETTOL LIQUID/.test(bodyOf(r[0])) && aiCalls === 1, bodyOf(r[0]));
  const r2 = await say("911111111111", "জ্বর হলে কি খাব?");
  check("AI flags an advice question in Bengali", /can't give medical advice/.test(bodyOf(r2[0])), bodyOf(r2[0]));
  delete env.ANTHROPIC_API_KEY;
}

// 15. CPU per message (Workers Free allows 10 ms)
{
  const times = [];
  for (const q of ["dettol", "volini gel 30", "electral", "azithral 500", "vicks vaporab", "zandu balm"]) {
    const t0 = process.cpuUsage();
    await say("944444444444", q);
    const d = process.cpuUsage(t0);
    times.push((d.user + d.system) / 1000);
  }
  const warm = times.slice(1);
  check("CPU per message stays well under 10 ms once warm", Math.max(...warm) < 10,
    times.map((t) => t.toFixed(2) + " ms").join(", "));
}

const failed = results.filter(([, ok]) => !ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
