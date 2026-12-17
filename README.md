# The Vault

Grateful Dead and Phish collection tracker. One card per title, per-format status for CD, vinyl and DVD.

Live at https://thevault.firstlastbest.com (GitHub Pages from `main`).

Run it locally from the repo root:

    python3 -m http.server 8000

then open http://localhost:8000.

Checks:

    python3 tools/check_counts.py
    node tools/smoke_test.js
