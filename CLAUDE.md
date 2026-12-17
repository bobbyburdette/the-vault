# The Vault

Grateful Dead and Phish collection tracker. Sibling of First Last Best: same fonts, tokens and no-build setup. Hosted on GitHub Pages from `main` at thevault.firstlastbest.com, same setup as First Last Best: a push to `main` is live in about a minute. The repo is public, so nothing personal ever goes in it. Design rules are in `DESIGN.md`.

- No build system. `index.html`, `app.js`, `style.css` and `data/` are served as-is. Asset and data paths stay root-absolute (`/app.js`, `/data/catalog.json`).
- After changing `index.html`, `app.js`, `style.css` or `data/catalog.json`, bump the `?v=` numbers.
- `data/catalog.json` is public. Never commit price paid, date acquired, condition or personal notes; build it with `python3 tools/prepare_catalog.py <full export>`, which blanks them. Full exports stay out of the repo (`private/` and `*.full.json` are ignored).
- After every data change run `python3 tools/check_counts.py`. If a number moves on purpose, update EXPECTED there and in `tools/smoke_test.js` in the same commit and say why.
- Before pushing to `main`, run `node tools/smoke_test.js` (needs Playwright). It checks the header counts and saves desktop and mobile screenshots to `screenshots/`.

## Data rules

- One record per release title, tracked per format: `cdStatus`, `vinylStatus`, and `status` for DVD. Values: have, need, ordered, skip, na. `mediums` lists the formats the title came out in.
- Official math counts a format slot only if the title came out in that format and it is not Skip. It leaves out `grp` unofficial, bootleg and circulating. Approved Dec 17, 2026: 52 of 462 (Dead 43 of 346, Phish 9 of 116). The Muse export said 472 because it counted the 10 unofficial DVDs as official; that was the bug, not the rule.
- Unofficial strip: `grp` unofficial and bootleg. Owned if any format is have, hunting if any is need or ordered. Currently 9 owned, 14 hunting.
- Circulating DVDs are a shortlist, never in completion math.
- Your finds (Add a find): titles not in the catalog, stored in browser storage `custom` with `isCustom: true` and `grp: "find"`. They get their own section and Have/Need list group and never count, in official math or the unofficial strip (approved Dec 17, 2026). They ride along in exports and imports; `prepare_catalog.py` leaves them out of the public catalog. If a find is a real official release, add it to the catalog properly instead.
- Your tracking (status per format, editions, condition, price, date, priority, notes) saves in browser storage under `vault-v1`, as changes on top of the catalog keyed by slugKey. Export writes the full catalog in the Muse export shape; import previews the count changes before it replaces anything. Browser storage is per device and can be cleared, so export after real changes.
- Covers: `data/covers.json` says where each came from and whether it is approved; only approved covers show. `tools/fetch_covers.py` finds covers for new titles, `tools/review_covers.py` builds a contact sheet to approve them.
- Left out by design: singles, promos, digital-only releases, cassettes.

## Working with the owner

- Lead with the recommendation and tradeoffs. Blunt, polished casual. No em dashes anywhere, code comments included. Avoid leverage, optimize, synergy, transformative, robust, best-in-class, journey, north star, elevate, operationalize.
- Visual board with cards and chips, never a table dump.
- Mock visual options in context before building; build only the approved piece.
- Nothing bought, published or changed in the owner's accounts without an explicit yes.
- When counts disagree across systems, explain the gap, do not smooth it over.
