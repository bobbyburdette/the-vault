"""Check the catalog against the bands' official stores. Reads only; never changes the catalog.

    python3 tools/source_check.py [--out report.md] [--json]

Sources (see tools/SOURCE_CHECK.md for the rules):
  store.dead.net      Grateful Dead official store (Rhino). Shopify, so /products.json lists every product.
  drygoods.phish.com  Phish official store (Dry Goods). Same.
dead.net, rhino.com and phish.com themselves turn away automated visitors, so the stores stand in for them.

What it reports:
  new       a physical Dead or Phish release in a store that matches no catalog title
  format    a store sells a title in a format the catalog does not track for it (official source wins:
            proposed as a fix, but it adds a slot, so the count change is shown)
  question  something a person has to rule on (an audio Blu-ray, for example)
  extra     a 7-inch single or bonus disc in a store that matches nothing in Extras (singles and bonus discs)
  skipped   side projects, digital, bundles and merch, listed once so nothing hides
A title missing from a store is never reported: stores drop sold-out items, and that proves nothing.
"""
import json
import re
import sys
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import vault  # noqa: E402

STORES = {'dead': 'store.dead.net', 'phish': 'drygoods.phish.com'}
DECISIONS = Path(__file__).resolve().parent / 'source_decisions.json'
UA = {'User-Agent': 'Mozilla/5.0 (compatible; vault-source-check)'}

# Each store tags the artist in the product's vendor field. Anything else is a side project; the Vault tracks
# the two bands only. SIDE catches the odd band-tagged item named for a member's own record.
BAND_VENDOR = {'dead': ('grateful dead',), 'phish': ('phish', 'phishassoc', 'phish dry goods')}  # member labels (RUBBER, KEYRECORDS, MEGAPLUM...) are out
SIDE = re.compile(r'^(?:unsigned |signed )?(mike gordon|page mcconnell|trey anastasio|jennifer hartswick|vida blue|leo kottke|robert hunter|'
                  r'kingfish|circles around the sun|jerry garcia|bob weir|phil lesh|dead ?& ?company|joe russo)', re.I)
NOT_MUSIC = re.compile(r'\b(tee|t-shirt|hoodie|slip ?mat|tote|poster|ornament|subscription|sticker|socks|coaster)\b', re.I)
SINGLE = re.compile(r'7["\u201d]? singles|\b7["\u201d] |\b7 bonus\b|\b7-inch\b|\b7 inch\b', re.I)
BUNDLE = re.compile(r'\bbundle\b|\s\+\s\d', re.I)
EDITION = re.compile(r'edition|remaster|anniversary|deluxe|expanded|reissue|version|mix|\blp\b|\bcd\b|vinyl', re.I)
DIGITAL = re.compile(r'digital|download', re.I)

MONTHS = {m: i + 1 for i, m in enumerate('jan feb mar apr may jun jul aug sep oct nov dec'.split())}
NUMWORDS = {w: str(i + 1) for i, w in enumerate('one two three four five six seven eight nine ten eleven twelve thirteen '
                                                 'fourteen fifteen sixteen seventeen eighteen nineteen twenty'.split())}
BANDS = (('grateful', 'dead'), ('phish',))
FILLER = {'the', 'a', 'at', 'of', 'and', 'in', 'on', 'live', 'from', 'to'}


def fetch(host):
    out = []
    for page in range(1, 60):
        req = urllib.request.Request(f'https://{host}/products.json?limit=250&page={page}', headers=UA)
        with urllib.request.urlopen(req, timeout=60) as r:
            ps = json.load(r)['products']
        if not ps:
            return out
        out += ps
    return out


def store_formats(p):
    """Formats a store product is, from its type or, at Dry Goods where types are mostly blank, its title."""
    kind, title = p.get('product_type') or '', p['title']
    if re.search(r'blu-?ray|dvd', kind, re.I) or re.search(r'blu-?ray|\bdvd\b', title, re.I):
        f = {'dvd'}
        if re.search(r'\bcd\b', kind + ' ' + title, re.I):
            f.add('cd')
        return f
    if re.search(r'vinyl', kind, re.I) or re.search(r'\bvinyl\b|\b\d*-?lp\b|\blp\b', title, re.I):
        return {'vinyl'}
    if re.search(r'\bcd\b', kind, re.I) or re.search(r'\b\d*-?cd\b', title, re.I):
        return {'cd'}
    return set()


def words(s):
    s = str(s or '').lower()
    s = re.sub(r'&', ' and ', s).replace('\u2019', '').replace("'", '')
    w = [x for x in re.sub(r'[^a-z0-9]+', ' ', s).split()]
    w = ['vol' if x == 'volume' else 'no' if x == 'number' else NUMWORDS.get(x, x) for x in w]
    return w[1:] if w[:1] == ['the'] and len(w) > 1 else w


def unband(w):
    for b in BANDS:
        if tuple(w[:len(b)]) == b and len(w) > len(b):
            w = w[len(b):]
            return w[1:] if w[:1] == ['the'] and len(w) > 1 else w
    return w


def only_band(w):
    return any(tuple(w) == b for b in BANDS)


def forms(title):
    """Ways to read a title: as written, without brackets, without the band name, and for "Phish (The White Tape)"
    the bracketed name itself."""
    t = str(title or '')
    bare = re.sub(r'\([^)]*\)|\[[^\]]*\]', ' ', t)
    out = [words(t), words(bare), unband(words(t)), unband(words(bare))]
    for x in re.findall(r'\(([^)]*)\)', t):
        # "Grateful Dead (Skull and Roses)", "History of the Grateful Dead, Volume One (Bear's Choice)": the
        # bracketed name is what people call the album. Edition notes in brackets are not names.
        if (only_band(words(bare)) or len(words(x)) >= 2) and not EDITION.search(x):
            out.append(words(x))
    seen, keep = set(), []
    for w in out:
        if w and ' '.join(w) not in seen:
            seen.add(' '.join(w))
            keep.append(w)
    return keep


def dates(text):
    out, s = set(), str(text or '').lower()

    def add(y, m, d):
        y, m, d = int(y), int(m), int(d)
        if y < 100:
            y += 1900 if y >= 60 else 2000
        if 1960 <= y <= 2035 and 1 <= m <= 12 and 1 <= d <= 31:
            out.add(f'{y}-{m:02d}-{d:02d}')
    for m in re.finditer(r'(?:^|[^\d])(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})(?!\d)', s):
        add(m[3], m[1], m[2])
    mon = '|'.join(MONTHS)
    for m in re.finditer(rf'\b({mon})[a-z]*\.?\s+(\d{{1,2}})(?:st|nd|rd|th)?(?:\s*(?:-|to|and|&)\s*\d{{1,2}})?,?\s+(\d{{4}})\b', s):
        add(m[3], MONTHS[m[1]], m[2])
    for m in re.finditer(rf'\b(\d{{1,2}})(?:st|nd|rd|th)?\s+({mon})[a-z]*\.?,?\s+(\d{{4}})\b', s):
        add(m[3], MONTHS[m[2]], m[1])
    return out


def clean_store_title(title):
    """Drop what a store adds to a title: formats, pressings, bundles."""
    t = re.sub(r'\s*\+\s.*$', '', title)  # "Undermind 2-LP Vinyl + Tomorrow's Song Tee"
    t = re.sub(r'[\'"]?\bLP ON LP\b[\'"]?', 'LPONLP', t, flags=re.I)  # a series name, not a format
    t = re.sub(r'\[[^\]]*\]?|\{[^}]*\}?', ' ', t)  # [6LP], [Pillow Jets Edition], "[2LP}"
    t = re.sub(r'\((?=[^)]*(lp|cd|vinyl|color|exclusive|remaster|anniversary|edition|picture|atmos|blu-?ray|dvd|'
               r'rebrand|black|blue|deluxe|expanded|fidelity))[^)]*\)', ' ', t, flags=re.I)
    t = re.sub(r'\b\d+-?(lp|cd|dvd)\b|\b(lp|cd|vinyl|box ?set|black vinyl|colored vinyl|picture disc|180g)\b', ' ', t, flags=re.I)
    t = re.sub(r'\d+-cd/\d+-dvd', ' ', t, flags=re.I)
    t = re.sub(r'\b\d+(st|nd|rd|th) anniversary( (deluxe|expanded))?( edition)?\b|\b(deluxe|expanded) edition\b', ' ', t, flags=re.I)
    t = re.sub(r'["\u201c\u201d]', ' ', t).replace('LPONLP', 'LP on LP')
    return re.sub(r'\s+', ' ', t).strip(' -:,')


def lead(a, b):
    k = 0
    while k < len(a) and k < len(b) and a[k] == b[k]:
        k += 1
    return k


def match(title, band, fmts, index):
    """Same order as the app's Discogs matcher. Returns (slug or None, sure, candidates)."""
    mine = [x for x in index if x['t']['band'] == band]
    d = forms(title)
    if not d:
        return None, False, []
    fits = lambda x: any(f in vault.formats(x['t']) for f in fmts) if fmts else True  # noqa: E731

    def choose(lst, sure):
        fit = [x for x in lst if fits(x)] or lst
        return fit[0]['t']['slugKey'], sure and len(fit) == 1, [x['t']['slugKey'] for x in fit[:6]]
    if only_band(d[0]):
        selfs = [x for x in mine if any(only_band(v) for v in x['forms'])]
        if selfs:
            return choose(selfs, len(selfs) == 1)
    same = lambda a, b: a == b or unband(a) == unband(b)  # noqa: E731
    whole = [x for x in mine if same(x['forms'][0], d[0])]
    if whole:
        return choose(whole, True)
    exact = [x for x in mine if any(v == w for v in x['forms'] for w in d)]
    if exact:
        return choose(exact, True)
    days = dates(title)
    if days:
        same_day = [x for x in mine if x['dates'] & days]
        if same_day:
            # One catalog album from that day: any shared word settles it (same rule as the app's Discogs matcher).
            mine_words = {y for w in d for y in w if not y.isdigit() and y not in FILLER and y not in ('grateful', 'dead', 'phish')}
            if len(same_day) == 1:
                named = [x for x in same_day if mine_words & {y for v in x['forms'] for y in v}]
            else:
                named = [x for x in same_day if max(lead(v, w) for v in x['forms'] for w in d) >= 2]
            return choose(named, True) if named else choose(same_day, False)
    num = lambda w: bool(re.fullmatch(r'\d+', w or ''))  # noqa: E731
    cands = []
    for x in mine:
        best = None
        for v in x['forms']:
            for w in d:
                k = lead(v, w)
                whole_ = k == min(len(v), len(w))
                digit = any(re.search(r'\d', y) for y in v[:k])
                if k < len(v) and k < len(w) and num(v[k]) and num(w[k]):
                    continue
                if not (k >= 2 if whole_ else k >= 4 and digit):
                    continue
                # The whole catalog title, then something more ("The Best of Fare Thee Well" + "July 3, 4 & 5"),
                # is the same album unless the more is a volume ("... Live" + "Vol. 1" could be a sequel).
                more = w[k] if k == len(v) and k < len(w) else None
                held = more is not None and k >= 3 and more not in ('vol', 'part', 'no', 'disc') and not num(more)
                if not best or k > best[0]:
                    best = (k, digit or held)
        if best:
            cands.append((best[0], best[1], x))
    if not cands:
        return None, False, []
    cands.sort(key=lambda c: -c[0])
    top = [c[2] for c in cands if c[0] == cands[0][0]]
    return choose(top, cands[0][0] >= 3 and cands[0][1])


REPLICA = re.compile(r'7["\u201d]? singles(?: collection)? vol\.? ?(\d+)', re.I)


def extra_match(title, band, extras):
    """Is this store single or bonus 7-inch already in Extras? The 7" Singles Collection matches by volume number."""
    m = REPLICA.search(title)
    if m:
        want = f'7" Singles Collection Vol. {int(m[1])}'
        return any(t[f'{f}Label'] == want for t in extras for f in vault.formats(t))
    # Otherwise every real word of an Extras title must be in the store title ("Farmhouse Japanese Bonus 7"
    # is the store's "Farmhouse Japanese 7 Bonus Vinyl"). Format words and band names don't count.
    plain = lambda s: {w for w in re.findall(r"[a-z0-9']+", s.lower().replace('\u2019', "'"))  # noqa: E731
                       if w not in FILLER and w not in ('bonus', '7', 'inch', 'vinyl', 'single', 'singles', 'cd', 'lp', 'grateful', 'dead', 'phish')}
    have = plain(title)
    return any(len(plain(t['title'])) >= 2 and plain(t['title']) <= have for t in extras)


def check(catalog, products, decided=None):
    decided = decided or {}
    titles = [t for t in catalog['titles'] if not t.get('isCustom') and t['grp'] != 'extra']
    extras = [t for t in catalog['titles'] if t['grp'] == 'extra']
    index = [{'t': t, 'forms': forms(t['title']), 'dates': dates(f"{t['title']} {t.get('concertLabel') or ''}")} for t in titles]
    by = {t['slugKey']: t for t in titles}
    rep = {'new': [], 'format': [], 'question': [], 'unsure': [], 'extra': [], 'skipped': [], 'decided': [], 'matched': 0, 'extras_matched': 0}
    seen_fmt = set()
    for band, items in products.items():
        for p in items:
            title, kind = p['title'], p.get('product_type') or ''
            link = f"https://{STORES[band]}/products/{p['handle']}"
            fmts = store_formats(p)
            vendor = (p.get('vendor') or '').strip().lower()
            why = ('side project' if vendor not in BAND_VENDOR[band] or SIDE.search(title) else 'bundle' if BUNDLE.search(title) else 'single' if SINGLE.search(title)
                   else 'digital' if DIGITAL.search(title + ' ' + kind) else 'bundle' if kind == 'Bundle'
                   else 'merch' if NOT_MUSIC.search(title) or not fmts else '')
            if why == 'single' and link not in decided:  # singles live in Extras now: flag only the ones it lacks
                if extra_match(title, band, [t for t in extras if t['band'] == band]):
                    rep['extras_matched'] += 1
                else:
                    rep['extra'].append({'band': band, 'store': title, 'link': link, 'listed': (p.get('published_at') or '')[:10]})
                continue
            if why:
                if fmts or kind in ('Bundle', 'Digital Album'):
                    rep['skipped'].append({'title': title, 'why': why, 'link': link})
                continue
            if link in decided:  # answered before: report it once, quietly, and ask nothing
                rep['decided'].append({'title': title, **decided[link]})
                continue
            name = clean_store_title(title)
            slug, sure, cands = match(name, band, fmts, index)
            row = {'band': band, 'store': title, 'name': name, 'formats': sorted(fmts), 'link': link,
                   'listed': (p.get('published_at') or '')[:10]}
            if not slug:
                rep['new'].append(row)
                continue
            if not sure:
                rep['unsure'].append({**row, 'candidates': [by[s]['title'] for s in cands]})
                continue
            rep['matched'] += 1
            t = by[slug]
            audio_bluray = 'dvd' in fmts and re.search(r'atmos|blu-?ray audio', title, re.I)
            if audio_bluray and 'dvd' not in vault.formats(t):
                rep['question'].append({**row, 'slug': slug, 'title': t['title'],
                                        'ask': 'Audio-only Blu-ray (Dolby Atmos). Track it as this album\'s DVD/Blu-ray slot, or leave it out?'})
                continue
            for f in sorted(fmts - set(vault.formats(t))):
                if (slug, f) in seen_fmt:
                    continue
                seen_fmt.add((slug, f))
                rep['format'].append({**row, 'slug': slug, 'title': t['title'], 'add': f, 'grp': t['grp'],
                                      'counts': t['grp'] not in vault.NON_OFFICIAL})
    return rep


FMT = {'cd': 'CD', 'vinyl': 'LP', 'dvd': 'DVD/Blu-ray'}


def markdown(rep, catalog):
    c = vault.counts(catalog['titles'])
    add_slots = sum(1 for r in rep['format'] if r['counts'])
    lines = ['# Vault source check', '',
             f"Official stores read: {', '.join(STORES.values())}. {rep['matched']} store items matched catalog titles, "
             f"{rep['extras_matched']} singles matched Extras.", '']
    if not (rep['new'] or rep['format'] or rep['question'] or rep['unsure'] or rep['extra']):  # the scheduled run stays quiet then
        lines += ['Nothing new. The catalog matches both stores.', '']
    if rep['new']:
        lines += ['## Not in the catalog', 'Official store items that match no catalog title. Propose adding each one.', '']
        lines += [f"- **{r['name']}** ({r['band'].title()}, {', '.join(FMT[f] for f in r['formats'])}). Store: [{r['store']}]({r['link']})" for r in rep['new']]
        lines.append('')
    if rep['format']:
        lines += ['## Formats the catalog is missing',
                  f"The official store sells these in a format the catalog does not track. Official source wins, so each is a proposed fix. "
                  f"Adding them changes official math from {c['have']} of {c['slots']} to {c['have']} of {c['slots'] + add_slots} "
                  f"({add_slots} new slots, all Need until you mark them).", '']
        lines += [f"- **{r['title']}**: add {FMT[r['add']]}{'' if r['counts'] else ' (not counted, ' + r['grp'] + ')'}. Store: [{r['store']}]({r['link']})" for r in rep['format']]
        lines.append('')
    if rep['question']:
        lines += ['## Needs your call', '']
        lines += [f"- **{r['title']}**: {r['ask']} Store: [{r['store']}]({r['link']})" for r in rep['question']]
        lines.append('')
    if rep['extra']:
        lines += ['## New single or bonus disc for Extras', 'Never counts toward official math. Add it to Extras?', '']
        lines += [f"- **{r['store']}** ({r['band'].title()}). Store: [{r['store']}]({r['link']})" for r in rep['extra']]
        lines.append('')
    if rep['unsure']:
        lines += ['## Could not tell which album', '']
        lines += [f"- [{r['store']}]({r['link']}) could be: {', '.join(r['candidates'])}" for r in rep['unsure']]
        lines.append('')
    if rep['decided']:
        lines += ['## Already answered', 'Asked before (tools/source_decisions.json), so not asked again.', '']
        lines += [f"- {r['title']}: {r['verdict']}. {r['why']}" for r in rep['decided']]
        lines.append('')
    if rep['skipped']:
        lines += ['## Left out on purpose', 'Side projects, digital and bundles. Listed so nothing hides.', '']
        lines += [f"- {r['title']} ({r['why']})" for r in rep['skipped']]
        lines.append('')
    return '\n'.join(lines)


def main():
    catalog = vault.load()
    products = {band: fetch(host) for band, host in STORES.items()}
    decided = {k: v for k, v in json.loads(DECISIONS.read_text()).items() if not k.startswith('_')}
    rep = check(catalog, products, decided)
    if '--json' in sys.argv:
        print(json.dumps(rep, indent=1))
        return
    text = markdown(rep, catalog)
    if '--out' in sys.argv:
        Path(sys.argv[sys.argv.index('--out') + 1]).write_text(text)
    print(text)


if __name__ == '__main__':
    main()
