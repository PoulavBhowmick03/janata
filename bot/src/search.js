// Search logic shared with the website (generated from tools/search.js; keep in sync).


  function norm(s) {
    return String(s).toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();
  }

  // Levenshtein distance with an early exit once it exceeds `max`.
  function lev(a, b, max) {
    if (Math.abs(a.length - b.length) > max) return max + 1;
    var prev = new Array(b.length + 1), cur = new Array(b.length + 1), i, j;
    for (j = 0; j <= b.length; j++) prev[j] = j;
    for (i = 1; i <= a.length; i++) {
      cur[0] = i;
      var rowMin = cur[0];
      for (j = 1; j <= b.length; j++) {
        var cost = a.charCodeAt(i - 1) === b.charCodeAt(j - 1) ? 0 : 1;
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
        if (cur[j] < rowMin) rowMin = cur[j];
      }
      if (rowMin > max) return max + 1;
      var t = prev; prev = cur; cur = t;
    }
    return prev[b.length];
  }

  // items: [[name, companyIndex, inStock(0|1), mrpLow, mrpHigh], ...]
  function buildIndex(doc) {
    var companyToks = doc.companies.map(function (c) { return norm(c).split(" ").filter(Boolean); });
    var idx = doc.items.map(function (it, i) {
      var n = norm(it[0]);
      return {
        i: i,
        toks: n.split(" ").filter(Boolean),
        dense: n.replace(/ /g, ""),
        ctoks: it[1] >= 0 ? companyToks[it[1]] : [],
        stock: it[2],
        len: it[0].length
      };
    });
    return { doc: doc, idx: idx };
  }

  // Score one query token against one item. Returns 0 when it does not match.
  function tokenScore(q, e, allowFuzzy) {
    var best = 0, k, t;
    for (k = 0; k < e.toks.length; k++) {
      t = e.toks[k];
      if (t === q) { best = Math.max(best, 3); break; }
      if (t.indexOf(q) === 0) best = Math.max(best, 2.5);
    }
    if (best >= 2.5) return best;
    if (q.length >= 3 && e.dense.indexOf(q) !== -1) best = Math.max(best, 2);
    for (k = 0; k < e.ctoks.length; k++) {
      if (e.ctoks[k].indexOf(q) === 0 && q.length >= 3) best = Math.max(best, 1.5);
    }
    if (best > 0 || !allowFuzzy || q.length < 4) return best;
    var maxEd = q.length >= 7 ? 2 : 1;
    for (k = 0; k < e.toks.length; k++) {
      t = e.toks[k];
      if (t.length < 3) continue;
      var d = Math.min(lev(q, t, maxEd), lev(q, t.slice(0, q.length), maxEd));
      if (d <= maxEd) { best = Math.max(best, 1); break; }
    }
    return best;
  }

  function run(index, qToks, allowFuzzy) {
    var out = [], n = index.idx.length, e, s, total, j, sc;
    for (var i = 0; i < n; i++) {
      e = index.idx[i];
      total = 0;
      for (j = 0; j < qToks.length; j++) {
        sc = tokenScore(qToks[j], e, allowFuzzy);
        if (sc === 0) { total = -1; break; }
        total += sc;
      }
      if (total < 0) continue;
      if (e.toks[0] && qToks[0] && e.toks[0].indexOf(qToks[0]) === 0) total += 2;
      out.push({ i: e.i, score: total * 10 + (e.stock ? 3 : 0) - e.len * 0.01 });
    }
    out.sort(function (a, b) { return b.score - a.score; });
    return out;
  }

  function search(index, query, limit) {
    var qToks = norm(query).split(" ").filter(Boolean);
    if (!qToks.length) return { hits: [], total: 0, fuzzy: false };
    var res = run(index, qToks, false), fuzzy = false;
    if (res.length < 3) {
      var loose = run(index, qToks, true);
      if (loose.length > res.length) { res = loose; fuzzy = true; }
    }
    return { hits: res.slice(0, limit || 40), total: res.length, fuzzy: fuzzy };
  }

export { norm, lev, buildIndex, search };
