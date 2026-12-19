# Source check

`python3 tools/source_check.py` compares the catalog with the bands' official stores. It only reads; it never changes the catalog.

## Where it looks

- store.dead.net: the Grateful Dead store (Rhino)
- drygoods.phish.com: the Phish store (Dry Goods)

Both are Shopify stores, so `/products.json` lists every product. dead.net, rhino.com and phish.com turn away automated visitors, so the stores stand in for them.

## What it reports

- **New release**: a physical Dead or Phish album in a store that matches no catalog title.
- **New format**: a store sells a catalog title in a format the catalog does not track yet. The official store wins, so this is proposed as a fix. It adds a slot, so the report shows the count change.
- **Question**: something a person has to decide (an audio-only Blu-ray, for example).
- **New single or bonus disc**: a 7-inch single or bonus disc in a store that is not in Extras yet. Replica 7" volumes match by volume number. Anything else matches when every real word of an Extras title is in the store title. Extras never count toward official math.
- **Could not tell which album**: a store item that could be more than one catalog title.
- **Left out on purpose**: side projects, digital, bundles and merch, listed once so nothing hides.

A title missing from a store is never reported. Stores drop sold-out items, and that proves nothing.

When there is nothing to act on, the report says "Nothing new" and the scheduled run stays quiet.

## Answers

`tools/source_decisions.json` holds Bobby's answers, keyed by store product link, so each question is asked only once:

- `out`: leave it out of the catalog
- `same`: this store item is that catalog title (`slug`), and its format is already handled
- `hold`: wait for the monthly deep check

Each answer has a `why` and a `date`.

## The weekly run

A scheduled session runs this every Sunday evening, Eastern time.

1. Run the check on the latest `main`.
2. If it says "Nothing new", stop. Change nothing.
3. Otherwise, change nothing yet. Send Bobby a short summary: what the store sells, the store link, the proposed fix, and what it does to the counts. Then wait for his reply.
4. Only after he says yes: edit `data/catalog.json` and `tools/source_decisions.json` to match his answers. Then run `python3 tools/check_counts.py` and the smoke tests, update the baselines in `check_counts.py` and `CLAUDE.md` if a slot or title was added, commit, and push to `main`.

Rules:

- Nothing changes without his explicit yes.
- Never read or use the private repo `the-vault-data`.
- No em dashes.

## Monthly deep check

`python3 tools/deep_check.py --out report.md` runs on the first Sunday of each month, after the weekly check. It reads only and never changes the catalog. It takes about 4 minutes, most of it waiting on MusicBrainz.

Sources, all reference lists that only flag:
- deaddisc.com: Grateful Dead albums, compilations, Record Store Day, videos, singles, and promo and bonus discs.
- phish.net: Phish studio, live, LivePhish and DVD releases.
- MusicBrainz: both bands' official releases, physical formats only. It throttles cloud machines, so it is read slowly; if it still fails, the report says it was skipped and next month tries again.

Wikipedia is not read: it rate-limits cloud machines. dead.net, rhino.com, phish.com and the Discogs website block bots.

Left out without asking (counted in the report): other artists, digital-only, samplers, promo copies of albums, single shows from a box the catalog tracks as one title (Europe '72, Spring 1990), pressings released only outside the US, and Phish show CDs or tapes.

Answers go in `tools/source_decisions.json` like the weekly ones. A list page with several releases on it (the deaddisc videos page) keys each one as `link#title`.
