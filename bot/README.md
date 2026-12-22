# Janata Pharmacy WhatsApp bot

A Cloudflare Worker that answers "is X in stock?" on WhatsApp, for the items the owner allows.

What it does:
- Asks every new person to confirm they are 18 or older before naming any medicine.
- Tells customers only about everyday goods and items the owner showed on `/shop` (while `SHOW_SUGGESTED` is `"1"`, the unchecked test list in `otc.js` shows too).
- Never shows baby food, feeding bottles, injections, bandages or devices, whatever is ticked (`blockedReason` in `rules.js`). Anything else outside the safe lists needs the owner to confirm the pack has no Rx or Schedule H, H1 or X mark.
- Asks for the brand when there are many matches, and lists several products in one line each.
- Keeps product words that found nothing (no phone number, 90 days) for the owner's "Asked for" page.
- Shows MRP, plus the shop price when the owner has set a discount. Never on baby milk, baby food or feeding bottles (IMS Act 1992).
- Answers questions about timings (open now or not), address, delivery, payment, returns and discounts with fixed text. No AI writes replies.
- Understands several products in one message, groups ("sanitary pads"), price limits ("under 300"), "cheapest", and Show more.
- Sends questions about doses, symptoms, safety and prescriptions to the pharmacist (phone or visit).
- Refuses photos (often prescriptions) and never takes orders or payments.
- Optional AI step (Claude) to read Bengali or Hindi script. It only pulls out product names; it never writes replies.

`otc.js` is a TEST list. Set `SHOW_SUGGESTED` to `"0"` before the shop's number goes live.

Pieces:
- `src/worker.js` WhatsApp webhook.
- `src/store.js` one Durable Object holding the stock list, the owner's choices and discounts.
- `src/dashboard.js` routes and key check for the owner's dashboard at `/shop#key=<ADMIN_KEY>`; `src/page.js` is the page itself.
- `src/rules.js` who sees what, medicine types (read from the name) and discount order: medicine, brand, type+company, company, type, all.
- `../shop-pc/` sends the cleaned Marg stock list from the shop PC to `POST /stock` (`SYNC_KEY`).

## Setup (once)

1. **Cloudflare**: sign up at https://dash.cloudflare.com (free plan).
   Workers & Pages > Create application > Import a repository > GitHub > `PoulavBhowmick03/janata`.
   - Project name: `janata` (must match `name` in `wrangler.jsonc`)
   - Root directory: `bot`
   - Deploy command: `npx wrangler deploy`
   The KV namespace is created on the first deploy.
2. **Secrets** (Worker > Settings > Variables and Secrets, type Secret):
   - `WHATSAPP_TOKEN`: system user token (Meta Business Settings > System users, permissions `whatsapp_business_messaging`, `whatsapp_business_management`, `business_management`)
   - `APP_SECRET`: Meta app > App settings > Basic > App secret
   - `VERIFY_TOKEN`: any long random string
   - `ADMIN_KEY`: long random string, opens `/shop#key=...`
   - `SYNC_KEY`: a different long random string, also saved on the shop PC in `key.txt`
   - `TESTER_NUMBERS`: optional, numbers that may search the whole stock (`91...`, comma separated)
   - `PHONE_NUMBER_ID`: the test number's Phone number ID (optional but recommended)
   - `ANTHROPIC_API_KEY`: optional
3. **Meta webhook**: app dashboard > WhatsApp > Configuration > Webhook.
   Callback URL: `https://janata.bpoulav.workers.dev/webhook`, Verify token: the same `VERIFY_TOKEN`.
   Then subscribe to the `messages` field.
4. `SHOP_PHONE`, `SHOP_HOURS` and `SHOP_ADDRESS` are in `wrangler.jsonc`.

## Test locally

    node test/run.js ../catalogue.json
