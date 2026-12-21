# Janata Pharmacy stock search

A one-page search for Janata Pharmacy, Sonarpur Bazar, Kolkata: customers check whether a medicine is in stock before visiting.

- `index.html`: the page.
- `catalogue.json`: the stock list, replaced automatically from the shop PC.

The stock list holds only product names, companies, in-stock flags and MRPs. It never contains costs, suppliers, quantities or customer data.

- `bot/`: the WhatsApp bot (Cloudflare Worker). It only talks about over-the-counter items. See `bot/README.md`.
