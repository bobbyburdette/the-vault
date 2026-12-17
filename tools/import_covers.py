"""Import a cover export (the Muse zip, unpacked) as the base cover set.

    python3 tools/import_covers.py <unpacked-export-dir>

Copies every exported cover to covers/<slugKey>.webp and rewrites data/covers.json. Before
overwriting, it compares each imported cover with the one tools/fetch_covers.py found for the same
title. Where the two images match, the fetched source (Cover Art Archive or Apple) is recorded as
corroboration, which gives covers with no recorded source a known one.

Review state: covers you approved in the export, or that a known source corroborates, are
"approved". Marketplace listing photos (eBay, Etsy, marketplace CDNs) are "pending" until you say so,
because they are not verified label or retailer listings.
"""
import json
import sys
from pathlib import Path

from PIL import Image

from vault import ROOT, load

COVERS = ROOT / 'covers'
INDEX = ROOT / 'data' / 'covers.json'
SIZE = 500
SAME = 0.22  # dhash distance under which two covers are the same art


def dhash(path, n=16):
    im = Image.open(path).convert('L').resize((n + 1, n), Image.LANCZOS)
    px = im.load()
    return [px[c, r] > px[c + 1, r] for r in range(n) for c in range(n)]


def main():
    src = Path(sys.argv[1])
    export = json.loads((src / 'covers.json').read_text())
    covers = export['covers']
    slugs = {t['slugKey'] for t in load()['titles']}
    fetched = json.loads(INDEX.read_text()) if INDEX.exists() else {}

    index, stats = {}, {'approved': 0, 'pending': 0, 'corroborated': 0}
    for slug, c in sorted(covers.items()):
        if slug not in slugs:
            print('skip, not in catalog:', slug)
            continue
        path = src / c['file']
        entry = {'file': f'/covers/{slug}.webp', 'source': 'muse', 'museSource': c.get('source'),
                 'museSourceUrl': c.get('sourceUrl'), 'museApproved': c.get('approved')}
        f = fetched.get(slug, {})
        if f.get('file') and (ROOT / f['file'].lstrip('/')).exists():
            a, b = dhash(path), dhash(ROOT / f['file'].lstrip('/'))
            d = sum(x != y for x, y in zip(a, b)) / len(a)
            if d < SAME:
                entry['corroborated'] = {'source': f['source'], 'sourceUrl': f['sourceUrl'], 'distance': round(d, 3)}
                stats['corroborated'] += 1
        marketplace = 'marketplace' in (c.get('source') or '')
        entry['review'] = 'pending' if marketplace else ('approved' if c.get('approved') or entry.get('corroborated') or c.get('sourceUrl') or 'Cover Art Archive' in (c.get('source') or '') else 'pending')
        stats[entry['review']] += 1
        index[slug] = entry

    # Replace fetched files with the imported set.
    COVERS.mkdir(exist_ok=True)
    for old in COVERS.glob('*.webp'):
        old.unlink()
    for slug in index:
        im = Image.open(src / covers[slug]['file']).convert('RGB')
        if max(im.size) > SIZE:
            im.thumbnail((SIZE, SIZE), Image.LANCZOS)
        im.save(COVERS / f'{slug}.webp', 'WEBP', quality=82, method=6)
    for slug in sorted(slugs - set(index)):
        index[slug] = {'review': 'none'}
    INDEX.write_text(json.dumps(dict(sorted(index.items())), indent=1, ensure_ascii=False) + '\n')
    print(f'{len(covers)} imported: {stats}')


if __name__ == '__main__':
    main()
