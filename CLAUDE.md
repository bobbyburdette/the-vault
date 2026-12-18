# The Vault

Grateful Dead and Phish collection tracker. Sibling of First Last Best: same fonts, tokens and no-build setup. Hosted on GitHub Pages from `main` at thevault.firstlastbest.com, same setup as First Last Best: a push to `main` is live in about a minute. The repo is public, so nothing personal ever goes in it. Design rules are in `DESIGN.md`.

- No build system. `index.html`, `app.js`, `style.css` and `data/` are served as-is. Asset and data paths stay root-absolute (`/app.js`, `/data/catalog.json`).
- After changing `index.html`, `app.js`, `style.css` or `data/catalog.json`, bump the `?v=` numbers.
- `data/catalog.json` is public. Never commit price paid, date acquired, condition or personal notes; build it with `python3 tools/prepare_catalog.py <full export>`, which blanks them. Full exports stay out of the repo (`private/` and `*.full.json` are ignored).
- The live app commits to this repo: once a device is connected (see Sync), every status change is a commit to `main` that rewrites `data/catalog.json`. Always `git pull` before touching data or pushing, or you will push over his edits.
- After every data change run `python3 tools/check_counts.py`. It checks structure (399 titles, valid statuses, no finds, no personal fields, 462 official slots plus skips), not fixed have counts, because those move every time he marks something. `--json` prints the current counts. Explain any number that moves.
- Before pushing to `main`, run `NODE_PATH=$(npm root -g) node tools/smoke_test.js` (needs Playwright). Board checks run on the frozen copy in `tools/fixtures/catalog.json` so his edits never break them; the live header is checked against `check_counts.py --json`; sync runs against a fake GitHub. Screenshots go to `screenshots/`.

## Data rules

- One record per release title, tracked per format: `cdStatus`, `vinylStatus`, and `status` for DVD. Values: have, need, ordered, skip, na. `mediums` lists the formats the title came out in.
- Official math counts a format slot only if the title came out in that format and it is not Skip. It leaves out `grp` unofficial, bootleg and circulating. Approved Dec 17, 2026: 52 of 462 (Dead 43 of 346, Phish 9 of 116). The Muse export said 472 because it counted the 10 unofficial DVDs as official; that was the bug, not the rule.
- Unofficial strip: `grp` unofficial and bootleg. Owned if any format is have, hunting if any is need or ordered. Currently 9 owned, 14 hunting.
- Circulating DVDs are a shortlist, never in completion math.
- Your finds (Add a find): titles not in the catalog, stored in browser storage `custom` with `isCustom: true` and `grp: "find"`. They get their own section and Have/Need list group and never count, in official math or the unofficial strip (approved Dec 17, 2026). They ride along in exports and imports; `prepare_catalog.py` leaves them out of the public catalog. If a find is a real official release, add it to the catalog properly instead.
- Your tracking (status per format, editions, condition, price, date, priority, notes) saves in browser storage under `vault-v1`, as changes on top of the catalog keyed by slugKey. Export writes the full catalog in the Muse export shape; import previews the count changes before it replaces anything. Browser storage is per device and can be cleared, so export after real changes.
- Sync (setup link): opening `https://thevault.firstlastbest.com/#k=<token>` stores a GitHub fine-grained token (Contents read/write on `the-vault` and `the-vault-data` only) in browser storage `vault-key` and strips it from the address bar. Status per format and priority publish to public `data/catalog.json`; editions, condition, price, date, notes and finds go to private repo `bobbyburdette/the-vault-data` as `vault.json`. Sync runs 20 seconds after an edit, on load, when the tab comes back and when the device goes online. A device that has never synced takes the synced copy if `vault.json` exists. Disconnect clears the key and keeps local data. Never put the token in the repo, a commit message or chat.
- Log in with a password: a connected device can set one password (12+ characters). The token is locked with it (PBKDF2-SHA256, 600k rounds, then AES-GCM, in the browser) and saved as public `data/vault-lock.json`; any other device types the password once to unlock it. Same password everywhere. The lock is public, so a weak password could be guessed offline; the token only reaches the two Vault repos. When the token expires or is replaced: open the setup link with the new token on one device, then Change password there (same password is fine) to relock the new token. Log out clears the key and keeps local data.
- Discogs (read only): a logged-in device can Connect Discogs with a Discogs personal token. It is saved in private `vault.json` under `discogs` ({token, user, links, picks}) so every logged-in device has it; never put it anywhere public. On load the app reads the collection (`/users/<user>/collection/folders/0/releases`, header `Authorization: Discogs token=...`) and raises a notice; nothing changes until Bobby applies it on the review screen. Matches use catalog Discogs links, saved picks, then title words. Dates only fill blanks. Vault haves missing from Discogs are flagged, never removed. Items he ignores stay ignored. Owned albums link to the exact Discogs release; others link to the catalog's Discogs master page or a Discogs search. The app never writes to Discogs.
- Covers: `data/covers.json` says where each came from and whether it is approved; only approved covers show. `tools/fetch_covers.py` finds covers for new titles, `tools/review_covers.py` builds a contact sheet to approve them.
- Left out by design: singles, promos, digital-only releases, cassettes.

## Working with the owner

- Lead with the recommendation and tradeoffs. Blunt, polished casual. No em dashes anywhere, code comments included. Avoid leverage, optimize, synergy, transformative, robust, best-in-class, journey, north star, elevate, operationalize.
- Visual board with cards and chips, never a table dump.
- Mock visual options in context before building; build only the approved piece.
- Nothing bought, published or changed in the owner's accounts without an explicit yes.
- When counts disagree across systems, explain the gap, do not smooth it over.
