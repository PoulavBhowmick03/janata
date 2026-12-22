// The owner's page (/shop): choose what customers may see on WhatsApp, and set discounts.
// Also the upload door for the shop PC (POST /stock). Each is switched off until its secret
// is set. The owner's key travels in the link after "#", which browsers do not send to the
// server, and then in a request header.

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
  if ((path === "/shop/show" || path === "/shop/discount") && method === "POST") {
    return shopStub(env).fetch("https://shop.internal" + path.slice("/shop".length),
      { method: "POST", body: await request.text() });
  }
  return json({ error: "not found" }, 404);
}

const PAGE = String.raw`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>Janata Pharmacy</title>
<style>
*{box-sizing:border-box}
body{font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;margin:0 auto;max-width:520px;padding:0 14px 90px;color:#16202a;background:#fff;font-size:17px;line-height:1.4}
h1{font-size:20px;margin:14px 0 2px}h2{font-size:18px;margin:26px 0 4px}
.muted{color:#56626e;font-size:14px}
nav{position:sticky;top:0;z-index:2;background:#fff;display:flex;gap:8px;padding:10px 0;border-bottom:1px solid #e1e6ea}
nav button{flex:1}
button{font:inherit;min-height:44px;padding:9px 14px;border:1px solid #bfc7ce;border-radius:10px;background:#f2f4f6;color:#16202a}
button.on{background:#16202a;border-color:#16202a;color:#fff}
button.yes{background:#146c2e;border-color:#146c2e;color:#fff}
button.no{background:#a4161a;border-color:#a4161a;color:#fff}
input{font:inherit;width:100%;min-height:44px;padding:9px 12px;border:1px solid #8f9ba6;border-radius:10px;margin:6px 0}
.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.row input{width:6.5em}
.item{padding:11px 0;border-bottom:1px solid #e1e6ea}
.head{cursor:pointer}
.name{font-weight:650}
.tag{display:inline-block;font-size:13px;padding:2px 9px;border-radius:20px;margin-top:4px}
.green{background:#dbf2e1;color:#0f5a27}.amber{background:#ffefc7;color:#704b00}.grey{background:#eaeef1;color:#414e59}
.editor{background:#f6f8f9;border-radius:10px;padding:10px;margin-top:8px}
.editor p{margin:8px 0 4px}
.rule{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:8px 0;border-bottom:1px solid #e1e6ea}
#toast{position:fixed;left:14px;right:14px;bottom:14px;max-width:492px;margin:auto;padding:12px 14px;border-radius:10px;background:#16202a;color:#fff}
#toast.bad{background:#a4161a}
[hidden]{display:none!important}
</style></head><body>
<h1>Janata Pharmacy</h1>
<div class="muted" id="asof">Loading...</div>
<nav id="tabs" hidden><button id="tabMed" class="on">Medicines</button><button id="tabDisc">Discounts</button></nav>

<section id="med" hidden>
<p class="muted" id="progress"></p>
<input id="q" type="search" placeholder="Type a medicine or company name" autocomplete="off">
<div class="row" id="filters">
<button data-f="check">Please check</button><button data-f="on">Customers see</button>
<button data-f="off">Hidden</button><button data-f="all">All</button>
</div>
<p class="muted" id="count"></p>
<div id="bulk"></div>
<div id="list"></div>
</section>

<section id="disc" hidden>
<h2>All medicines</h2>
<div class="muted">Taken off the MRP for everything, unless a rule below says something else.</div>
<div class="row"><input id="allPct" type="number" inputmode="decimal" min="0"> % off <button id="allSave">Save</button></div>
<h2>One company</h2>
<input id="coName" list="companies" placeholder="Start typing the company name" autocomplete="off"><datalist id="companies"></datalist>
<div class="row"><input id="coPct" type="number" inputmode="decimal" min="0"> % off <button id="coSave">Add</button></div>
<div id="coList"></div>
<h2>One brand</h2>
<div class="muted">Every medicine whose name starts with this word, for example CALPOL.</div>
<input id="brName" placeholder="Brand name" autocomplete="off">
<div class="row"><input id="brPct" type="number" inputmode="decimal" min="0"> % off <button id="brSave">Add</button></div>
<div id="brList"></div>
<h2>Single medicines</h2>
<div class="muted">To add one, tap the medicine on the Medicines page.</div>
<div id="itList"></div>
<p class="muted">If two rules fit a medicine, its own rule is used first, then the brand, then the company, then all medicines. Baby milk, baby food and feeding bottles never get a discount, because the law does not allow offers on them.</p>
</section>
<div id="toast" hidden></div>

<script>
var $ = function (id) { return document.getElementById(id); };
var key = new URLSearchParams(location.hash.slice(1)).get("key");
try { if (key) localStorage.setItem("shopKey", key); else key = localStorage.getItem("shopKey"); } catch (e) {}
if (location.hash) history.replaceState(null, "", location.pathname);

var D = null, filter = "check", listed = [], openName = null, busy = false, toastTimer;
var LIMIT = 50, BULK_LIMIT = 30;

function el(tag, cls, text) {
  var e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
function button(text, cls, onClick) {
  var b = el("button", cls, text);
  b.onclick = onClick;
  return b;
}
function money(n) { return "\u20B9" + Number(n).toFixed(2).replace(".00", ""); }
function range(lo, hi) { return lo === hi ? money(lo) : money(lo) + " to " + money(hi); }
function toast(text, bad) {
  var t = $("toast");
  t.textContent = text;
  t.className = bad ? "bad" : "";
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { t.hidden = true; }, bad ? 6000 : 1800);
}

function api(path, body) {
  var opts = { headers: { "x-admin-key": key || "" } };
  if (body) { opts.method = "POST"; opts.body = JSON.stringify(body); }
  return fetch(path, opts).then(function (r) {
    return r.json().catch(function () { return {}; }).then(function (d) {
      if (!r.ok) { var e = new Error(d.error || "error " + r.status); e.status = r.status; throw e; }
      return d;
    });
  });
}
function save(path, body, apply) {
  if (busy) return;
  busy = true;
  api(path, body).then(function (d) { apply(d); toast("Saved"); render(); })
    .catch(function (e) { toast("Not saved: " + (e.status ? e.message : "check the internet and try again"), true); })
    .then(function () { busy = false; });
}
function setShown(names, show) {
  save("/shop/show", { names: names, show: show }, function (d) { D.approvals = d.approvals; });
}
function setDiscount(body, done) {
  save("/shop/discount", body, function (d) { D.discounts = d.discounts; D.ours = d.ours; if (done) done(); });
}

function choice(name) { return Object.prototype.hasOwnProperty.call(D.approvals, name) ? D.approvals[name] : null; }
function isShown(i) { var c = choice(D.items[i][0]); return c !== null ? c : D.showSuggested && D.suggested.has(i); }
function needsCheck(i) { return choice(D.items[i][0]) === null && D.suggested.has(i); }
function tag(i) {
  var c = choice(D.items[i][0]);
  if (c === true) return ["green", "Customers can see this"];
  if (c === false) return ["grey", "Hidden (your choice)"];
  if (D.suggested.has(i)) {
    return ["amber", D.showSuggested ? "Customers can see this. Please check" : "Hidden until you check it"];
  }
  if (D.injection.has(i)) return ["grey", "Hidden: injection"];
  return ["grey", "Hidden: not checked yet"];
}
function info(i) {
  var it = D.items[i], parts = [];
  if (it[1] >= 0) parts.push(D.companies[it[1]]);
  if (it[3] > 0) parts.push("MRP " + range(it[3], it[4]));
  parts.push(it[2] ? "in stock" : "out of stock");
  return parts.join(" | ");
}

function numberIn(input) {
  var v = input.value.trim();
  if (v === "") return null;
  var n = Number(v);
  if (!isFinite(n) || n < 0) { toast("Check the number", true); return undefined; }
  return n;
}

function editor(i) {
  var it = D.items[i], name = it[0], box = el("div", "editor");
  box.appendChild(el("p", "", "Can customers see this on WhatsApp?"));
  var row = el("div", "row");
  row.appendChild(button("Yes, no prescription needed", choice(name) === true ? "yes" : "", function () { setShown([name], true); }));
  row.appendChild(button("No, hide it", choice(name) === false ? "no" : "", function () { setShown([name], false); }));
  box.appendChild(row);
  if (D.injection.has(i)) box.appendChild(el("p", "muted", "This looks like an injection. Keep it hidden."));
  if (D.infant.has(i)) {
    box.appendChild(el("p", "muted", "Baby milk, baby food or feeding bottle. No discount is allowed on these."));
    return box;
  }

  var rule = D.discounts.item[name] || {};
  box.appendChild(el("p", "", "Discount for this medicine only"));
  var line = el("div", "row");
  var pct = el("input");
  pct.type = "number"; pct.inputMode = "decimal"; pct.value = rule.pct === undefined ? "" : rule.pct;
  var price = el("input");
  price.type = "number"; price.inputMode = "decimal"; price.value = rule.price === undefined ? "" : rule.price;
  line.appendChild(pct); line.appendChild(el("span", "", "% off"));
  box.appendChild(line);
  var other = el("div", "row");
  other.appendChild(el("span", "", "or a fixed price \u20B9")); other.appendChild(price);
  box.appendChild(other);
  var actions = el("div", "row");
  actions.appendChild(button("Save discount", "", function () {
    var a = numberIn(pct), b = numberIn(price);
    if (a === undefined || b === undefined) return;
    if (a === null && b === null) { toast("Type a percentage or a price", true); return; }
    if (a !== null && b !== null) { toast("Use the percentage or the price, not both", true); return; }
    setDiscount({ scope: "item", key: name, pct: a, price: b });
  }));
  if (D.discounts.item[name]) {
    actions.appendChild(button("Remove", "", function () { setDiscount({ scope: "item", key: name }); }));
  }
  box.appendChild(actions);
  if (it[3] > 0) {
    var ours = D.ours[i];
    box.appendChild(el("p", "muted", "Customers are told: MRP " + range(it[3], it[4]) +
      (ours ? ", our price " + range(ours[0], ours[1]) : "")));
  }
  return box;
}

function rowFor(i) {
  var name = D.items[i][0], item = el("div", "item"), head = el("div", "head");
  head.appendChild(el("div", "name", name));
  head.appendChild(el("div", "muted", info(i)));
  var t = tag(i);
  head.appendChild(el("span", "tag " + t[0], t[1]));
  head.onclick = function () { openName = openName === name ? null : name; renderList(); };
  item.appendChild(head);
  if (openName === name) item.appendChild(editor(i));
  return item;
}

// Two taps instead of a popup: the first arms the button, the second does it.
function twoTap(text, again, cls, action) {
  var armed = false;
  var b = button(text, "", function () {
    if (armed) { action(); return; }
    armed = true; b.textContent = again; b.className = cls;
    setTimeout(function () { armed = false; b.textContent = text; b.className = ""; }, 4000);
  });
  return b;
}

function renderList() {
  var list = $("list");
  list.textContent = "";
  listed.slice(0, LIMIT).forEach(function (i) { list.appendChild(rowFor(i)); });
  $("count").textContent = !listed.length
    ? (filter === "check" ? "Nothing left to check here." : "No medicine found.")
    : listed.length > LIMIT ? "Showing " + LIMIT + " of " + listed.length + ". Type more letters to narrow it down."
    : listed.length + (listed.length === 1 ? " medicine" : " medicines") + ". Tap one to change it.";

  var bulk = $("bulk");
  bulk.textContent = "";
  if ($("q").value.trim() && listed.length > 1 && listed.length <= BULK_LIMIT) {
    var names = listed.map(function (i) { return D.items[i][0]; });
    bulk.appendChild(el("p", "muted", "To change all of these together, first read every name. Anything that needs a prescription must stay hidden."));
    var row = el("div", "row");
    row.appendChild(twoTap("Show all " + names.length, "Tap again to show all " + names.length, "yes", function () { setShown(names, true); }));
    row.appendChild(twoTap("Hide all " + names.length, "Tap again to hide all " + names.length, "no", function () { setShown(names, false); }));
    bulk.appendChild(row);
  }
}

// The list is rebuilt only when the search or filter changes, so a row stays put after saving.
function refilter() {
  var words = $("q").value.toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean);
  listed = [];
  for (var i = 0; i < D.items.length; i++) {
    if (filter === "check" && !needsCheck(i)) continue;
    if (filter === "on" && !isShown(i)) continue;
    if (filter === "off" && isShown(i)) continue;
    if (words.length && !words.every(function (w) { return D.text[i].indexOf(w) !== -1; })) continue;
    listed.push(i);
  }
  if (words.length) {
    var first = function (i) { return D.items[i][0].indexOf(words[0]) === 0 ? 0 : 1; };
    listed.sort(function (a, b) { return first(a) - first(b) || a - b; });
  }
  Array.prototype.forEach.call($("filters").children, function (b) {
    b.className = b.getAttribute("data-f") === filter ? "on" : "";
  });
  openName = null;
  renderList();
}

function ruleList(box, rules, label, remove) {
  box.textContent = "";
  Object.keys(rules).sort().forEach(function (k) {
    var line = el("div", "rule");
    line.appendChild(el("span", "", k + ": " + label(rules[k])));
    line.appendChild(button("Remove", "", function () { remove(k); }));
    box.appendChild(line);
  });
}

function render() {
  var shown = 0, waiting = 0;
  for (var i = 0; i < D.items.length; i++) {
    if (isShown(i)) shown++;
    if (needsCheck(i)) waiting++;
  }
  $("progress").textContent = "Customers can ask about " + shown + " medicines. " + waiting + " are waiting for your check.";
  renderList();

  var d = D.discounts;
  $("allPct").value = d.all || "";
  ruleList($("coList"), d.company, function (v) { return v + "% off"; }, function (k) { setDiscount({ scope: "company", key: k }); });
  ruleList($("brList"), d.brand, function (v) { return v + "% off"; }, function (k) { setDiscount({ scope: "brand", key: k }); });
  ruleList($("itList"), d.item, function (v) { return v.price !== undefined ? "price " + money(v.price) : v.pct + "% off"; },
    function (k) { setDiscount({ scope: "item", key: k }); });
}

function tab(name) {
  $("med").hidden = name !== "med";
  $("disc").hidden = name !== "disc";
  $("tabMed").className = name === "med" ? "on" : "";
  $("tabDisc").className = name === "disc" ? "on" : "";
}

function addRule(scope, nameInput, pctInput) {
  var k = nameInput.value.trim().toUpperCase(), pct = numberIn(pctInput);
  if (pct === undefined) return;
  if (!k || pct === null) { toast("Fill in the name and the percentage", true); return; }
  setDiscount({ scope: scope, key: k, pct: pct }, function () { nameInput.value = ""; pctInput.value = ""; });
}

$("tabMed").onclick = function () { tab("med"); };
$("tabDisc").onclick = function () { tab("disc"); };
$("q").oninput = function () {
  if ($("q").value.trim() && filter === "check") filter = "all";
  refilter();
};
Array.prototype.forEach.call($("filters").children, function (b) {
  b.onclick = function () { filter = b.getAttribute("data-f"); refilter(); };
});
$("allSave").onclick = function () {
  var pct = numberIn($("allPct"));
  if (pct !== undefined) setDiscount({ scope: "all", pct: pct === null ? 0 : pct });
};
$("coSave").onclick = function () { addRule("company", $("coName"), $("coPct")); };
$("brSave").onclick = function () { addRule("brand", $("brName"), $("brPct")); };

api("/shop/data").then(function (d) {
  D = d;
  ["suggested", "injection", "infant"].forEach(function (f) { D[f] = new Set(d[f]); });
  D.text = d.items.map(function (it) { return it[0] + " " + (it[1] >= 0 ? d.companies[it[1]] : ""); });
  d.companies.forEach(function (c) { var o = el("option"); o.value = c; $("companies").appendChild(o); });
  $("asof").textContent = "Stock as of " + new Date(d.asOf).toLocaleString("en-IN",
    { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  $("tabs").hidden = false;
  tab("med");
  refilter();
  render();
}).catch(function (e) {
  $("asof").textContent = e.status === 401 ? "This link does not work. Please ask Poulav for a new one."
    : e.status === 503 ? "This page is not switched on yet. Please ask Poulav."
    : "Could not load. Check the internet and open the link again.";
});
</script></body></html>`;
