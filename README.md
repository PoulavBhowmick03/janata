# Janata Pharmacy stock search

A one-page search for Janata Pharmacy, Sonarpur Bazar, Kolkata: customers check whether a medicine is in stock before visiting.

- `index.html`: the page.
- `catalogue.json`: a snapshot of 21 Dec 2026. The shop PC now sends fresh stock straight to the bot (see `shop-pc/SETUP.txt`), so this file is only used until the first upload.

The stock list holds only product names, companies, in-stock flags and MRPs. It never contains costs, suppliers, quantities or customer data.

- `bot/`: the WhatsApp bot (Cloudflare Worker). It only talks about over-the-counter items. See `bot/README.md`.
