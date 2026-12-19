"""Monthly cover pass: looks for real art for every card that does not have its own yet. Reads only.

    python3 tools/cover_check.py [--out report.md]
    python3 tools/cover_check.py --decline SLUG SOURCE_URL   # record Bobby's no, so it is not asked again

Checked: titles showing a drawn cover (tools/generate_covers.js), titles with no cover, and bonus discs
showing their album's cover (coverFrom) instead of their own sleeve. Circulating shows are skipped: there
is no commercial cover. It uses the same search as tools/fetch_covers.py (MusicBrainz and the Cover Art
Archive, then Phish Dry Goods for Phish) but saves nothing. Each find is listed with the MusicBrainz page
and a link to the art.

Bobby's standing rule: a real find goes in without asking, once someone has looked at it and it is clearly
the right release. python3 tools/fetch_covers.py SLUG ... saves the art as "auto"; look at it, then set its
review to "approved" in data/covers.json and bump covers.json?v in app.js and app.js?v in index.html.
Art that is not the right release: --decline records it in data/covers.json, and it is never offered again.
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fetch_covers as fc  # noqa: E402
from vault import load  # noqa: E402

INDEX = Path(__file__).resolve().parent.parent / 'data' / 'covers.json'


def real(entry):
    return bool(entry) and entry.get('review') == 'approved' and entry.get('source') != 'generated'


def declined(entry):
    """Source links Bobby already said no to for this title."""
    entry = entry or {}
    links = set(entry.get('declined', []))
    for key in ('triedSource', 'sourceUrl'):
        if entry.get('review') == 'rejected' and entry.get(key):
            links.add(entry[key])
    if entry.get('rejectedReal', {}).get('triedSource'):
        links.add(entry['rejectedReal']['triedSource'])
    return links


def todo(index):
    out = []
    for t in load()['titles']:
        if t['grp'] == 'circulating' or t.get('isCustom'):
            continue
        entry = index.get(t['slugKey'])
        if real(entry):
            continue
        why = ('drawn cover' if (entry or {}).get('source') == 'generated'
               else "album's cover" if t.get('coverFrom') and real(index.get(t['coverFrom']))
               else 'no cover')
        out.append((t, why))
    return out


def decline(slug, link):
    index = json.loads(INDEX.read_text())
    entry = index.setdefault(slug, {'review': 'none'})
    entry['declined'] = sorted(set(entry.get('declined', [])) | {link})
    INDEX.write_text(json.dumps(dict(sorted(index.items())), indent=1, ensure_ascii=False) + '\n')
    print(f'recorded: no to {link} for {slug}')


def main():
    if '--decline' in sys.argv:
        i = sys.argv.index('--decline')
        return decline(sys.argv[i + 1], sys.argv[i + 2])
    index = json.loads(INDEX.read_text())
    titles = todo(index)
    finds, seen = [], 0
    for t, why in titles:
        found = fc.from_caa(t) or (t['band'] == 'phish' and fc.from_drygoods(t))
        seen += 1
        if found and found[0]['sourceUrl'] not in declined(index.get(t['slugKey'])):
            finds.append((t, why, found[0]))
        print(f'[{seen}/{len(titles)}] {"FIND" if found else "none"} {t["title"]}', file=sys.stderr, flush=True)

    lines = ['# Cover pass', '',
             f'Checked {len(titles)} cards without their own real cover (drawn, none, or showing their album\'s cover).', '']
    if fc.FAILED:
        lines += [f'Could not reach: {", ".join(f"{k} ({n} lookups)" for k, n in sorted(fc.FAILED.items()))}. '
                  'Those titles count as not found this month.', '']
    if finds:
        lines += ['## Real covers found', 'Look at each; use the ones that are clearly the right release.', '']
        for t, why, meta in finds:
            art = meta.get('art') or meta['sourceUrl'].replace('https://musicbrainz.org/', 'https://coverartarchive.org/') + '/front-500'
            score = f' (score {meta["score"]})' if meta.get('score') is not None else ''
            lines.append(f'- {t["title"]} ({t["slugKey"]}), now showing {why}: matched "{meta["matched"]}"{score}. '
                         f'Page: {meta["sourceUrl"]} Art: {art}')
        lines.append('')
    else:
        lines += ['No new real covers.', '']
    text = '\n'.join(lines)
    print(text)
    if '--out' in sys.argv:
        Path(sys.argv[sys.argv.index('--out') + 1]).write_text(text)


if __name__ == '__main__':
    main()
