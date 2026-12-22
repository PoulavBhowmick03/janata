"""Turn a Marg batch-wise stock CSV into the compact stock list the bot uses.

Keeps only: product name, company, in-stock flag, MRP range of sellable batches.
Never copies cost, purchase rate, supplier, invoice, batch number or quantity.

Works on Python 3.8 (the last version that runs on Windows 7).

Command line:
    python prep.py STOCK_CSV OUT_JSON [AS_OF]
AS_OF is optional: 2026-12-21 or 2026-12-21T14:43. Default is the CSV file's
modified time.
"""
import collections
import csv
import json
import os
import re
import sys
from datetime import date, datetime, timedelta, timezone

IST = timezone(timedelta(hours=5, minutes=30))
REQUIRED_COLUMNS = ("name", "company", "stock", "mrp", "exp")


class ExportError(Exception):
    """The CSV is not the closing stock export we expect."""


def num(x):
    try:
        return float(x)
    except Exception:
        return 0.0


def parse_exp(s):
    s = (s or "").strip()
    m = re.fullmatch(r"(\d{2})-(\d{2})-(\d{4})", s)
    if not m:
        return None
    return (int(m.group(3)), int(m.group(2)))


def is_junk(name, company):
    n = name.upper()
    if n.startswith("00") or n.startswith("ZZ"):
        return True
    if company.upper().startswith("ZZZ"):
        return True
    if not re.search(r"[A-Z]", n):
        return True
    return False


def build_catalogue(src, as_of):
    """Read the Marg CSV at `src`. `as_of` is a date or an aware datetime.

    Returns (doc, stats). doc is the public catalogue:
      {"asOf": str, "companies": [str], "items": [[name, companyIdx, inStock, mrpLo, mrpHi]]}
    """
    if isinstance(as_of, datetime):
        as_of_date = as_of.date()
        as_of_str = as_of.isoformat(timespec="seconds")
    else:
        as_of_date = as_of
        as_of_str = as_of.isoformat()

    prods = collections.OrderedDict()
    stats = collections.Counter()
    junk_in_stock = []

    with open(src, newline="", encoding="utf-8-sig", errors="replace") as f:
        reader = csv.DictReader(f)
        header = [(h or "").strip().lower() for h in (reader.fieldnames or [])]
        missing = [c for c in REQUIRED_COLUMNS if c not in header]
        if missing:
            raise ExportError(
                "The CSV is missing the column(s): " + ", ".join(missing)
                + ". Export the closing stock list again with the usual columns."
            )
        reader.fieldnames = header
        for r in reader:
            stats["rows"] += 1
            name = " ".join((r.get("name") or "").upper().split())
            if not name:
                stats["blank_name_rows"] += 1
                continue
            company = " ".join((r.get("company") or "").upper().split())
            stock = num(r.get("stock"))
            if is_junk(name, company):
                stats["junk_rows"] += 1
                if stock > 0:
                    junk_in_stock.append(name)
                continue
            p = prods.setdefault(name, {"companies": collections.Counter(), "mrps": [], "sellable": False})
            if company:
                p["companies"][company] += 1
            if stock > 0:
                exp = parse_exp(r.get("exp"))
                expired = exp is not None and exp < (as_of_date.year, as_of_date.month)
                if expired:
                    stats["in_stock_but_expired_rows"] += 1
                elif exp is None:
                    # Unknown expiry. Devices and consumables legitimately have none.
                    # Count as sellable only when the row carries a real MRP; rows with
                    # MRP 0 are legacy opening balances and stay hidden.
                    mrp = num(r.get("mrp"))
                    if mrp > 0:
                        p["sellable"] = True
                        p["mrps"].append(round(mrp, 2))
                        stats["no_expiry_included_rows"] += 1
                    else:
                        stats["no_expiry_hidden_rows"] += 1
                else:
                    p["sellable"] = True
                    mrp = num(r.get("mrp"))
                    if mrp > 0:
                        p["mrps"].append(round(mrp, 2))
                    stats["sellable_rows"] += 1
            elif stock < 0:
                stats["negative_rows"] += 1

    companies = sorted({c for p in prods.values() for c in p["companies"]})
    cidx = {c: i for i, c in enumerate(companies)}

    rows = []
    for name, p in prods.items():
        comp = p["companies"].most_common(1)[0][0] if p["companies"] else ""
        ci = cidx.get(comp, -1)
        if p["sellable"]:
            lo = min(p["mrps"]) if p["mrps"] else 0
            hi = max(p["mrps"]) if p["mrps"] else 0
            rows.append([name, ci, 1, lo, hi])
        else:
            rows.append([name, ci, 0, 0, 0])
    rows.sort(key=lambda r: r[0])

    doc = {"asOf": as_of_str, "companies": companies, "items": rows}
    stats["products"] = len(rows)
    stats["in_stock"] = sum(1 for r in rows if r[2])
    stats["junk_in_stock_hidden"] = len(junk_in_stock)
    return doc, dict(stats)


def dumps(doc):
    """Compact JSON bytes, the exact form that gets published."""
    return json.dumps(doc, separators=(",", ":"), ensure_ascii=False).encode("utf-8")


def file_time(path):
    return datetime.fromtimestamp(os.stat(path).st_mtime, tz=IST)


def parse_as_of(text):
    if "T" in text:
        dt = datetime.fromisoformat(text)
        return dt if dt.tzinfo else dt.replace(tzinfo=IST)
    return date.fromisoformat(text)


def main(argv):
    if len(argv) < 3:
        print(__doc__)
        return 2
    src, out = argv[1], argv[2]
    as_of = parse_as_of(argv[3]) if len(argv) > 3 else file_time(src)
    doc, stats = build_catalogue(src, as_of)
    with open(out, "wb") as f:
        f.write(dumps(doc))
    print("products:", stats["products"], "| in stock:", stats["in_stock"],
          "| out of stock:", stats["products"] - stats["in_stock"])
    print("stats:", stats)
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
