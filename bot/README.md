# Janata Pharmacy WhatsApp bot

A Cloudflare Worker that answers "is X in stock?" on WhatsApp for over-the-counter items only.

What it does:
- Asks every new person to confirm they are 18 or older before naming any medicine.
- Searches only the items in `otc.js`. Prescription items are never in its data.
- Sends questions about doses, symptoms, safety and prescriptions to the pharmacist (phone or visit).
- Refuses photos (often prescriptions) and never takes orders or payments.
- Optional AI step (Claude) to read Bengali or Hindi script. It only pulls out product names; it never writes replies.

`otc.js` is a TEST list. The licence holder must approve the real one before the shop's number goes live.

## Setup (once)

1. **Cloudflare**: sign up at https://dash.cloudflare.com (free plan).
   Workers & Pages > Create application > Import a repository > GitHub > `PoulavBhowmick03/janata`.
   - Project name: `janata-bot` (must match `name` in `wrangler.jsonc`)
   - Root directory: `bot`
   - Deploy command: `npx wrangler deploy`
   - After it deploys: Settings > Build > Build watch paths: include `bot/*`, so stock updates from the shop PC don't rebuild the bot.
   The KV namespace is created on the first deploy.
2. **Secrets** (Worker > Settings > Variables and Secrets, type Secret):
   - `WHATSAPP_TOKEN`: system user token (Meta Business Settings > System users, permissions `whatsapp_business_messaging`, `whatsapp_business_management`, `business_management`)
   - `APP_SECRET`: Meta app > App settings > Basic > App secret
   - `VERIFY_TOKEN`: any long random string
   - `PHONE_NUMBER_ID`: the test number's Phone number ID (optional but recommended)
   - `ANTHROPIC_API_KEY`: optional
3. **Meta webhook**: app dashboard > WhatsApp > Configuration > Webhook.
   Callback URL: `https://janata-bot.<your-subdomain>.workers.dev/webhook`, Verify token: the same `VERIFY_TOKEN`.
   Then subscribe to the `messages` field.
4. Fill `SHOP_PHONE`, `SHOP_HOURS` and `SHOP_ADDRESS` in `wrangler.jsonc` (or as dashboard variables).

## Test locally

    node test/run.js ../catalogue.json
