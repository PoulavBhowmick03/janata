"""Janata Pharmacy stock sync. Runs on the shop PC (Windows 7, Python 3.8).

Each run:
  1. Finds the newest Marg stock CSV in the drop folder.
  2. Stops if that file has not changed since the last run.
  3. Cleans it with prep.py (keeps name, company, in-stock, MRP only).
  4. Checks the result against the last list sent, so a wrong or
     partial export is held back instead of reaching customers.
  5. Uploads that cleaned list to the WhatsApp bot.

The raw CSV never leaves this PC. Only the cleaned list is uploaded.

    pythonw sync.py            what the scheduled task runs (no window)
    python sync.py --verbose   manual run, prints what happens
    python sync.py --force     send even if a safety check holds it back
    python sync.py --dry-run   do everything except the upload
"""
import argparse
import configparser
import glob
import hashlib
import json
import os
import ssl
import sys
import time
import traceback
import urllib.error
import urllib.request
from datetime import datetime

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
import prep  # noqa: E402

STATE_FILE = os.path.join(HERE, "state.json")
LOG_FILE = os.path.join(HERE, "sync.log")
STATUS_FILE = os.path.join(HERE, "LAST-SYNC.txt")
LOCAL_COPY = os.path.join(HERE, "catalogue.json")

VERBOSE = False


class SyncError(Exception):
    pass


class Held(Exception):
    pass


# ---------- small helpers ----------

def now_ist():
    return datetime.now(prep.IST)


def nice_time(dt):
    return "%d %s %d, %d:%02d %s" % (dt.day, dt.strftime("%b"), dt.year, (dt.hour % 12) or 12,
                                     dt.minute, "am" if dt.hour < 12 else "pm")


def log(msg):
    line = now_ist().strftime("%Y-%m-%d %H:%M:%S") + "  " + msg
    if VERBOSE:
        print(msg)
    try:
        if os.path.exists(LOG_FILE) and os.path.getsize(LOG_FILE) > 512 * 1024:
            os.replace(LOG_FILE, LOG_FILE + ".1")
        with open(LOG_FILE, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except OSError:
        pass


def write_status(text):
    body = (text + "\n\nChecked at " + nice_time(now_ist()) + ".\n"
            "If this time is more than a day old, the sync has stopped. Tell Poulav.\n")
    try:
        with open(STATUS_FILE, "w", encoding="utf-8") as f:
            f.write(body)
    except OSError:
        pass


def load_state():
    try:
        with open(STATE_FILE, encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def save_state(state):
    tmp = STATE_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(state, f, indent=1)
    os.replace(tmp, STATE_FILE)


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def load_config():
    cfg = configparser.ConfigParser(interpolation=None)
    path = os.path.join(HERE, "config.ini")
    if not cfg.read(path, encoding="utf-8"):
        raise SyncError("config.ini not found next to sync.py.")
    return cfg


# ---------- finding and checking the export ----------

def newest_csv(folder, pattern):
    files = [p for p in glob.glob(os.path.join(folder, pattern)) if os.path.isfile(p)]
    if not files:
        return None
    return max(files, key=lambda p: os.stat(p).st_mtime)


def wait_until_written(path):
    """Skip a file Marg is still writing: wait if it changed in the last 20 s."""
    st = os.stat(path)
    if time.time() - st.st_mtime < 20:
        time.sleep(20)
        st2 = os.stat(path)
        if (st2.st_size, st2.st_mtime) != (st.st_size, st.st_mtime):
            return False
    return True


def check_shape(doc):
    """The published file must hold only names, company names, flags and MRPs."""
    if set(doc) != {"asOf", "companies", "items"}:
        raise SyncError("Unexpected fields in the cleaned list: %s" % sorted(doc))
    if not all(isinstance(c, str) for c in doc["companies"]):
        raise SyncError("Company list is not plain text.")
    n_comp = len(doc["companies"])
    for it in doc["items"]:
        ok = (isinstance(it, list) and len(it) == 5 and isinstance(it[0], str)
              and isinstance(it[1], int) and -1 <= it[1] < n_comp
              and it[2] in (0, 1)
              and all(isinstance(v, (int, float)) for v in it[3:]))
        if not ok:
            raise SyncError("Unexpected item in the cleaned list: %r" % (it,))


def check_against_last(doc, state, g):
    n = len(doc["items"])
    ins = sum(1 for it in doc["items"] if it[2])
    prev = state.get("published")
    if not prev:
        if n < g["min_products"]:
            raise Held("Only %d products in this export (expected at least %d). "
                       "Check that the full closing stock list was exported." % (n, g["min_products"]))
        return
    if n < prev["products"] * (1 - g["max_product_drop"]):
        raise Held("Product count fell from %d to %d. This looks like a filtered or partial export. "
                   "Export the whole closing stock list again." % (prev["products"], n))
    if ins < prev["in_stock"] * g["min_in_stock_ratio"]:
        raise Held("In-stock products dropped from %d to %d. Check the export before publishing."
                   % (prev["in_stock"], ins))


# ---------- upload to the bot ----------

def tls_context():
    cafile = os.path.join(HERE, "cacert.pem")
    if os.path.exists(cafile):
        return ssl.create_default_context(cafile=cafile)
    return ssl.create_default_context()


def publish(data, cfg, key):
    """Send the cleaned list to the bot. Returns "published" or "same"."""
    url = cfg.get("bot", "url")
    ctx = tls_context() if url.startswith("https://") else None
    last = None
    for attempt in range(3):
        req = urllib.request.Request(url, data=data, method="POST")
        req.add_header("x-sync-key", key)
        req.add_header("Content-Type", "application/json")
        # Name ourselves; some servers reject Python's default user agent.
        req.add_header("User-Agent", "janata-stock-sync")
        try:
            with urllib.request.urlopen(req, timeout=60, context=ctx) as resp:
                answer = json.loads(resp.read().decode("utf-8"))
                return "same" if answer.get("same") else "published"
        except urllib.error.HTTPError as e:
            raw = e.read().decode("utf-8", "replace")[:300]
            try:
                reason = json.loads(raw).get("error", raw)
            except (ValueError, AttributeError):
                reason = raw
            if e.code == 401:
                raise SyncError("The bot refused the key. key.txt must match SYNC_KEY in Cloudflare.")
            if e.code >= 500 and e.code != 503 and attempt < 2:
                last = "server error %d" % e.code
                time.sleep(10 * (attempt + 1))
                continue
            raise SyncError("The bot did not take the list (%d): %s" % (e.code, reason))
        except (urllib.error.URLError, OSError, ValueError) as e:
            last = str(getattr(e, "reason", e))
            if attempt < 2:
                time.sleep(10 * (attempt + 1))
                continue
    raise SyncError("Could not reach the bot (%s). Is the internet on?" % last)


# ---------- main ----------

def run(force=False, dry_run=False):
    cfg = load_config()
    drop = cfg.get("paths", "drop_folder")
    pattern = cfg.get("paths", "pattern", fallback="*.csv")
    g = {
        "min_products": cfg.getint("guards", "min_products", fallback=1000),
        "max_product_drop": cfg.getfloat("guards", "max_product_drop", fallback=0.30),
        "min_in_stock_ratio": cfg.getfloat("guards", "min_in_stock_ratio", fallback=0.50),
    }

    csv_path = newest_csv(drop, pattern)
    if not csv_path:
        log("No CSV found in %s" % drop)
        write_status("Waiting: no stock CSV in %s yet." % drop)
        return 0
    if not wait_until_written(csv_path):
        log("CSV is still being written; will try next run.")
        return 0

    state = load_state()
    csv_hash = sha256_file(csv_path)
    if csv_hash == state.get("csv_sha256") and not force:
        if VERBOSE:
            print("No new export since the last run. Nothing to do.")
        return 0

    as_of = prep.file_time(csv_path)
    doc, stats = prep.build_catalogue(csv_path, as_of)
    check_shape(doc)
    data = prep.dumps(doc)
    with open(LOCAL_COPY, "wb") as f:
        f.write(data)
    n, ins = stats["products"], stats["in_stock"]
    summary = "%s products, %s in stock, stock time %s" % (format(n, ","), format(ins, ","), nice_time(as_of))

    try:
        if not force:
            check_against_last(doc, state, g)
    except Held as h:
        state["csv_sha256"] = csv_hash  # don't re-check the same file every run
        save_state(state)
        log("HELD: %s (%s)" % (h, os.path.basename(csv_path)))
        write_status("NOT SENT. " + str(h) + "\nFile: " + csv_path +
                     "\nTo send it anyway after checking, run: run-now.bat --force")
        return 2

    json_hash = hashlib.sha256(data).hexdigest()
    if dry_run:
        log("Dry run, not uploaded: " + summary)
        return 0

    key_file = os.path.join(HERE, cfg.get("bot", "key_file", fallback="key.txt"))
    try:
        with open(key_file, encoding="utf-8-sig") as f:
            key = f.read().strip()
    except OSError:
        raise SyncError("Key file not found: %s" % key_file)
    if not key:
        raise SyncError("Key file is empty: %s" % key_file)

    result = publish(data, cfg, key)
    state.update({
        "csv_sha256": csv_hash,
        "published": {"products": n, "in_stock": ins, "asOf": doc["asOf"], "json_sha256": json_hash},
        "last_publish": now_ist().isoformat(timespec="seconds"),
    })
    save_state(state)
    if result == "same":
        log("The bot already had this list: " + summary)
    else:
        log("Sent to the bot: " + summary)
    write_status("OK. The bot has: " + summary + ".")
    return 0


def main():
    global VERBOSE
    ap = argparse.ArgumentParser(description="Send the cleaned stock list to the WhatsApp bot.")
    ap.add_argument("--verbose", action="store_true")
    ap.add_argument("--force", action="store_true", help="send even if a safety check holds it back")
    ap.add_argument("--dry-run", action="store_true", help="build and check, but do not upload")
    a = ap.parse_args()
    VERBOSE = a.verbose
    try:
        return run(force=a.force, dry_run=a.dry_run)
    except (SyncError, prep.ExportError) as e:
        log("ERROR: %s" % e)
        write_status("ERROR. " + str(e))
        return 1
    except Exception:
        log("CRASH:\n" + traceback.format_exc())
        write_status("ERROR. Unexpected problem; details are in sync.log.")
        return 1


if __name__ == "__main__":
    sys.exit(main())
