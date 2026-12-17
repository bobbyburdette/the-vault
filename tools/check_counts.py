"""Fail loudly if the board's numbers drift from the last approved snapshot.

    python3 tools/check_counts.py

Run after every data change. If a change is supposed to move a number (you bought something),
update EXPECTED in the same commit and say why in the message.

Approved Dec 17, 2026. The Muse export claimed 472 official slots because it counted the 10
grp "unofficial" Dead DVDs as official. The rule says they never are, so the real number is 462.
"""
import sys

from vault import counts, load

EXPECTED = {
    'titles': 399,
    'slots': 462, 'have': 52,
    'dead': (43, 346), 'phish': (9, 116),
    'dead-cd': (7, 225), 'dead-vinyl': (33, 96), 'dead-dvd': (3, 25),
    'phish-cd': (3, 69), 'phish-vinyl': (3, 34), 'phish-dvd': (3, 13),
    'unofficial_have': 9, 'unofficial_hunting': 14,
}

data = load()
c = counts(data['titles'])
got = {
    'titles': len(data['titles']),
    'slots': c['slots'], 'have': c['have'],
    'unofficial_have': c['unofficial_have'], 'unofficial_hunting': c['unofficial_hunting'],
}
for band, v in c['band'].items():
    got[band] = (v['have'], v['slots'])
for key, v in c['format'].items():
    got[key] = (v['have'], v['slots'])

bad = 0
for key, want in EXPECTED.items():
    ok = got.get(key) == want
    bad += not ok
    print(f'{"ok  " if ok else "FAIL"} {key}: {got.get(key)}' + ('' if ok else f' (expected {want})'))
sys.exit(1 if bad else 0)
