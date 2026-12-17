"""Build the public data/catalog.json from a full Vault export (the Muse handoff or the app's own export).

    python3 tools/prepare_catalog.py <full-export.json>

Keeps catalog facts and per-format status. Blanks the personal fields (price paid, date acquired,
condition, your notes) and leaves out your finds, so they never land in the repo or on the public site. Import the full file
in the app to get them back in your browser.
"""
import json
import sys

from vault import CATALOG, PERSONAL

src = json.load(open(sys.argv[1]))
# Your finds are personal: they stay in the browser and your own exports, never in the public catalog.
finds = [t for t in src['titles'] if t.get('isCustom')]
src['titles'] = [t for t in src['titles'] if not t.get('isCustom')]
stripped = 0
for t in src['titles']:
    for f in PERSONAL:
        if t.get(f):
            stripped += 1
        t[f] = ''
CATALOG.write_text(json.dumps(src, indent=1, ensure_ascii=False) + '\n')
print(f'{len(src["titles"])} titles written to {CATALOG.name}, {stripped} personal values blanked, {len(finds)} finds left out')
