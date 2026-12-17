"""Build a contact sheet of fetched covers for review.

    python3 tools/review_covers.py [out.html]
    python3 tools/review_covers.py --approve 1-40 --reject 7,12 [--sheet out.html]

Every tile gets a number. Approve or reject by number, then rebuild. Numbers follow the sheet's
order (owned first, then Dead, then Phish), so rebuild the sheet before using new numbers.
Only approved covers show on the board.
"""
import html
import json
import re
import sys

from vault import ROOT, load

INDEX = ROOT / 'data' / 'covers.json'
SUSPECT = re.compile(r'deluxe|anniversary|expanded|remaster|bonus|edition', re.I)


def ordered(index, titles):
    rows = [t for t in titles if t['grp'] != 'circulating']
    rows.sort(key=lambda t: (not index.get(t['slugKey'], {}).get('owned'), t['band'] != 'dead', t['grp'] in ('unofficial', 'bootleg'), t['title'].lower()))
    return rows


def parse(spec, n):
    out = set()
    for part in filter(None, spec.split(',')):
        a, _, b = part.partition('-')
        out.update(range(int(a), int(b or a) + 1))
    return {i for i in out if 1 <= i <= n}


def main():
    index = json.loads(INDEX.read_text())
    rows = ordered(index, load()['titles'])
    argv = sys.argv[1:]
    marks = {}
    for flag, value in (('--approve', 'approved'), ('--reject', 'rejected')):
        if flag in argv:
            for i in parse(argv[argv.index(flag) + 1], len(rows)):
                marks[i] = value
    if marks:
        for i, value in marks.items():
            entry = index.get(rows[i - 1]['slugKey'])
            if entry and entry.get('file'):
                entry['review'] = value
        INDEX.write_text(json.dumps(dict(sorted(index.items())), indent=1, ensure_ascii=False) + '\n')
        print(f'{sum(v == "approved" for v in marks.values())} approved, {sum(v == "rejected" for v in marks.values())} rejected')
    out = argv[argv.index('--sheet') + 1] if '--sheet' in argv else next((a for a in argv if a.endswith('.html')), str(ROOT / 'screenshots' / 'covers.html'))

    tiles, found = [], 0
    for i, t in enumerate(rows, 1):
        e = index.get(t['slugKey'], {})
        has = bool(e.get('file'))
        found += has
        flag = has and (SUSPECT.search(e.get('matched', '')) or (e.get('score') or 1) < 0.95)
        art = f'<img src="{ROOT.as_uri()}{e["file"]}" alt="">' if has else '<div class="none">no cover found</div>'
        tiles.append(f'''<figure class="{t['band']} {e.get('review', 'none')}{' flag' if flag else ''}">
<span class="n">{i}</span>{art}<figcaption><b>{html.escape(t['title'])}</b>
<span>{'OWNED · ' if e.get('owned') else ''}{t['band'].upper()} · {t['releaseYear']}</span>
{f'<span>{e["source"]}: {html.escape(e.get("matched", ""))}{f" ({e["score"]})" if e.get("score") else ""}</span>' if has else ''}
</figcaption></figure>''')
    page = f'''<!doctype html><meta charset="utf-8"><title>Vault covers review</title>
<style>
body{{background:#050505;color:#f7f1e1;font:13px/1.35 'DM Sans',system-ui,sans-serif;margin:24px}}
h1{{font:600 26px Georgia,serif;margin:0 0 4px}} p{{color:#c0c2c4;margin:0 0 18px}}
main{{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:14px}}
figure{{margin:0;position:relative;background:#141414;border:1px solid #3b3c3e;border-radius:3px;overflow:hidden}}
figure.dead{{border-top:3px solid #f5222d}} figure.phish{{border-top:3px solid #7b2ff7}}
figure.flag{{outline:2px solid #ffd166}} figure.approved{{outline:2px solid #6ee7a0}} figure.rejected img{{opacity:.25}}
img,.none{{display:block;width:100%;aspect-ratio:1;object-fit:cover}}
.none{{display:flex;align-items:center;justify-content:center;color:#6b6d6f;font:11px monospace;text-transform:uppercase}}
.n{{position:absolute;top:6px;left:6px;background:#050505;color:#f7f1e1;font:600 12px monospace;padding:2px 6px;border-radius:3px}}
figcaption{{padding:7px 8px 9px}} figcaption span{{display:block;color:#a9abad;font-size:11px;margin-top:2px}}
</style>
<h1>Vault covers review</h1>
<p>{found} of {len(rows)} titles have a cover (circulating DVDs left out). Yellow outline: check this one, the match is loose or a deluxe or anniversary edition. Green: approved.</p>
<main>{''.join(tiles)}</main>'''
    with open(out, 'w') as f:
        f.write(page)
    print(f'{found} of {len(rows)} with covers, sheet at {out}')


if __name__ == '__main__':
    main()
