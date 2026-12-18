"""Check the public catalog's shape and print the board's numbers.

    python3 tools/check_counts.py            # checks, then counts
    python3 tools/check_counts.py --json     # counts only, as JSON (the smoke test reads this)

The owner's Have/Need edits publish straight to data/catalog.json from the app, so the have counts
move on purpose and are not pinned here. What must never drift without a reason:
- the number of titles (399, approved Dec 17, 2026);
- the official slot rule: grp unofficial, bootleg and circulating, and the owner's finds, never count.
  The Muse export claimed 472 official slots because it counted 10 grp "unofficial" Dead DVDs;
  the rule gave 462; on Dec 18, 2026 the first source check added LP slots the official store sells
  (Dave's Picks 2, 5 and 11, The Best of the Grateful Dead Live), making 466. Only a Skip edit,
  a new title or an approved format change moves it;
- every status is a known value and every released format has one;
- nothing personal (price paid, date acquired, condition, owner notes) is in the public file.

Before changing catalog data with a tool, pull main (the app commits status edits), run --json,
make the change, run it again, and explain every number that moved.
"""
import json
import sys

from vault import NON_OFFICIAL, PERSONAL, counts, formats, load, status

TITLES = 399
OFFICIAL_SLOTS = 466  # before any Skip
STATUS_VALUES = {'have', 'need', 'ordered', 'skip', 'na'}

data = load()
titles = data['titles']
c = counts(titles)
got = {
    'titles': len(titles),
    'slots': c['slots'], 'have': c['have'],
    'unofficial_have': c['unofficial_have'], 'unofficial_hunting': c['unofficial_hunting'],
}
for band, v in c['band'].items():
    got[band] = [v['have'], v['slots']]
for key, v in c['format'].items():
    got[key] = [v['have'], v['slots']]

if '--json' in sys.argv:
    print(json.dumps(got))
    sys.exit(0)

problems = []
if len(titles) != TITLES:
    problems.append(f'{len(titles)} titles, expected {TITLES}')
for t in titles:
    if t.get('isCustom'):
        problems.append(f'{t["slugKey"]}: a find is in the public catalog')
    for f in formats(t):
        if status(t, f) not in STATUS_VALUES - {'na'}:
            problems.append(f'{t["slugKey"]}: {f} status is {status(t, f)!r}')
    for f in ('cdStatus', 'vinylStatus', 'status'):
        if t.get(f) and t[f] not in STATUS_VALUES:
            problems.append(f'{t["slugKey"]}: {f} is {t[f]!r}')
    for f in PERSONAL:
        if t.get(f):
            problems.append(f'{t["slugKey"]}: personal field {f} is filled in')
skips = sum(1 for t in titles if t['grp'] not in NON_OFFICIAL and not t.get('isCustom') for f in formats(t) if status(t, f) == 'skip')
if c['slots'] + skips != OFFICIAL_SLOTS:
    problems.append(f'official slots {c["slots"]} plus {skips} skipped is {c["slots"] + skips}, expected {OFFICIAL_SLOTS}')

for p in problems:
    print('FAIL', p)
for key, v in got.items():
    print(f'     {key}: {v}')
print('all ok' if not problems else f'{len(problems)} problem(s)')
sys.exit(1 if problems else 0)
