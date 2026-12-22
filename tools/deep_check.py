"""Monthly deep check: the catalog against the reference discographies. Reads only; never changes the catalog.

    python3 tools/deep_check.py [--out report.md] [--json]

Sources (see tools/SOURCE_CHECK.md for the rules):
  deaddisc.com  Grateful Dead albums, compilations, videos, singles and promo/bonus pages.
  phish.net     Phish studio, live, LivePhish and DVD releases.
  musicbrainz   Both bands' official releases with their formats (physical ones only). It throttles shared
                cloud machines, so it is read slowly; if it still fails, the report says it was skipped.
Reference sources only flag. The official stores (tools/source_check.py) win on any conflict.
Wikipedia is not used: it rate-limits the cloud machines this runs on, which would make the monthly run flaky.

What it reports:
  missing   a release on a reference list that matches no catalog title
  unsure    a release that could be more than one catalog title
  extra     a single or bonus disc that matches nothing in Extras
  ruled     counted only: digital-only, samplers, promo albums, other artists (rules Bobby set);
            shows from a box the catalog tracks as one title; MusicBrainz foreign-only pressings and
            Phish show CDs or tapes (phish.net lists those shows as downloads)
"""
import html
import json
import re
import sys
import time
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import source_check as sc  # noqa: E402
import vault  # noqa: E402

DD = 'https://www.deaddisc.com/'
PNET = 'https://phish.net/albums/ajax/'
MB = 'https://musicbrainz.org/ws/2/release?artist={}&status=official&inc=media+release-groups&limit=100&offset={}&fmt=json'
MB_ARTIST = {'dead': '6faa7ca7-0d99-4a5e-bfa6-1fd5037520c6', 'phish': 'e01646f2-2a04-450d-8bf2-0d993082e058'}
MB_UA = {'User-Agent': 'VaultSourceCheck/1.0 (personal record collection tracker)'}
US = {'US', 'XW', '?', ''}  # released in the US, worldwide, or unknown
DECISIONS = Path(__file__).resolve().parent / 'source_decisions.json'
UA = {'User-Agent': 'Mozilla/5.0 (compatible; vault-source-check)'}

# deaddisc pages and what they hold. Videos only counts its first section (the band's own videos).
DEAD_PAGES = {'GDFD_Grateful_Dead.htm': 'album', 'GDFD_GD_Comps.htm': 'album', 'GDFD_Record_Store_Day.htm': 'album',
              'GDFD_Videos.htm': 'video', 'GDFD_GD_Singles.htm': 'single', 'GDFD_Promo.htm': 'promo'}
VIDEO_SECTION = 'Grateful Dead video and DVD releases'
PROMO_SECTION = 'Grateful Dead promotional releases'
# phish.net tabs: 1 studio, 2 LivePhish CD, 3 LivePhish archival, 5 live albums, 6 DVD.
PHISH_TABS = {1: 'album', 2: 'album', 3: 'album', 5: 'album', 6: 'video'}

DIGITAL = re.compile(r'\bdownload|digital release|digital only|digitally|streaming|30 days of dead|download series', re.I)
SAMPLER = re.compile(r'\bsampler\b', re.I)
BONUS = re.compile(r'\bbonus\b', re.I)
SINGLE_ISH = re.compile(r'\bsingle\b|7["\u201d]|\b7-inch\b|\b7 inch\b|\bcd single\b', re.I)


def fetch(url):
    for attempt in range(3):
        try:
            req = urllib.request.Request(url, headers=UA)
            with urllib.request.urlopen(req, timeout=60) as r:
                return r.read().decode('latin-1' if 'deaddisc' in url else 'utf-8', 'replace')
        except Exception:  # noqa: BLE001
            if attempt == 2:
                raise
            time.sleep(5 * (attempt + 1))


def clean(s):
    return re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', ' ', s))).strip()


def dead_rows(page, text):
    """Each release on a deaddisc page: section, title, artist, year, description, link."""
    heads = [(m.start(), clean(m.group(1))) for m in re.finditer(r'class="td1"><strong>(.*?)</strong>', text)]
    names = [h for _, h in heads if h]
    item = re.compile(r'<b>(.*?)</b>\s*<P>(.*?)(?:<a href="(disc/[^"]+)">See more details[^<]*</a>|</td>)', re.S | re.I)
    out = []
    for m in item.finditer(text):
        sec = None
        for p, name in heads:
            if p < m.start() and name:
                sec = name
        head = clean(m.group(1))
        for name in names:  # the first item on a page swallows the page's navigation; keep what follows its section name
            if name in head:
                head = head.rsplit(name, 1)[1].strip()
        mm = re.match(r'(.*), ([^,]+), (\d{4})\??(?:/\d)?$', head)
        if not mm:
            continue
        out.append({'sec': sec or '', 'title': mm.group(1), 'artist': mm.group(2), 'year': mm.group(3), 'desc': clean(m.group(2)),
                    'link': DD + (m.group(3) or page)})
    return out


def phish_rows(tab, text):
    rows = re.findall(r"<td><a href='(/album/[^']+)'>([^<]+)</a></td>\s*<td>([^<]*)</td>", text)
    return [{'sec': str(tab), 'title': html.unescape(t), 'artist': 'Phish', 'year': d[:4], 'desc': '', 'link': 'https://phish.net' + link}
            for link, t, d in rows]


def canon(title):
    """Spell series numbers one way on both sides: 'Number 1' and 'No. 1', 'Volume 1' and 'Vol. 1', 'Live Phish 01'."""
    s = title
    s = re.sub(r'\bNumber\s+(\d+)', r'No. \1', s, flags=re.I)
    s = re.sub(r'\bVol(?:ume)?\.?\s*0*(\d+)', r'Vol. \1', s, flags=re.I)
    s = re.sub(r'^(Live Phish),?\s+0?(\d{1,2})$', r'\1 Vol. \2', s, flags=re.I)
    s = re.sub(r':?,?\s*(?=Vol\. \d)', ' ', s)           # "Road Trips: Vol 1, Number 1" reads as "Road Trips Vol. 1 No. 1"
    s = re.sub(r'(Vol\. \d+),\s*(?=No\.)', r'\1 ', s)
    s = re.sub(r'\s*\((?:\d\s*)?LP\)', '', s, flags=re.I)  # "(LP)", "(2 LP)": a format, not a name
    s = re.sub(r':?\s*50th Anniversary.*$', '', s, flags=re.I)
    s = re.sub(r"'([6-9]\d)\b", r'\1', s)  # years one way on both sides: '79, 79 and 1979 all read 79
    s = re.sub(r'\b19([6-9]\d)\b', r'\1', s)
    return re.sub(r'\s+', ' ', s).strip()


def build_index(titles):
    return [{'t': t, 'forms': sc.forms(sc.clean_store_title(canon(t['title']))), 'dates': sc.dates(f"{t['title']} {t.get('concertLabel') or ''}")} for t in titles]


def words(s):
    return {w for w in re.findall(r"[a-z0-9']+", s.lower().replace('\u2019', "'")) if w not in sc.FILLER}


def match_release(title, band, fmts, index, official_by_day, desc='', year=''):
    # One official catalog title from that date: it is that show, whatever the release calls it.
    days = sc.dates(title)
    if days:
        hits = {s for d in days for s in official_by_day.get(d, ())}
        if len(hits) == 1:
            return next(iter(hits)), True, list(hits)
    elif desc:
        # No date in the name: the description's date counts if the title shares a word with that one album.
        by = {x['t']['slugKey']: x['t'] for x in index}
        hits = {s for d in sc.dates(desc) for s in official_by_day.get(d, ()) if s in by}
        if len(hits) == 1 and words(canon(title)) & words(canon(by[next(iter(hits))]['title'])):
            return next(iter(hits)), True, list(hits)
    name = sc.clean_store_title(canon(title))
    slug, sure, cands = sc.match(name, band, fmts, index)
    if slug and not sure:
        by = {x['t']['slugKey']: x['t'] for x in index}
        # The exact title wins ("The Grateful Dead" is not "Grateful Dead (Skull and Roses)").
        exact = [c for c in cands if canon(by[c]['title']).lower() == name.lower()]
        if len(exact) == 1:
            return exact[0], True, exact
        # One candidate, and every word of the release is in its title ("Skeletons From The Closet").
        mine = words(name)
        if len(cands) == 1 and len(mine) >= 2 and mine <= words(canon(by[cands[0]]['title'])):
            return cands[0], True, cands
        same_year = [c for c in cands if year and str(by[c].get('releaseYear') or '') == year]
        if len(same_year) == 1:
            return same_year[0], True, same_year
    if not slug:
        # Same words, or all of the release's words inside one catalog title
        # ("The Very Best Of The Grateful Dead", "Live At Hampton Coliseum, 1979").
        mine = words(name)
        same = [x['t']['slugKey'] for x in index if words(canon(x['t']['title'])) == mine]
        inside = [x['t']['slugKey'] for x in index if len(mine) >= 3 and mine <= words(canon(x['t']['title']))]
        for hits in (same, inside):
            if len(hits) == 1:
                return hits[0], True, hits
        # A short name and one catalog title with those words from the same year ("Winterland", 2012).
        short = [x['t']['slugKey'] for x in index if year and mine and mine <= words(canon(x['t']['title']))
                 and str(x['t'].get('releaseYear') or '') == year]
        if len(short) == 1:
            return short[0], True, short
    return slug, sure, cands


def lead(title):
    """The name before the first comma, colon or bracket, in words: "Europe '72: The Complete Recordings" reads "europe 72"."""
    return ' '.join(re.findall(r'[a-z0-9]+', re.split(r'[,:(]|\bVol\.', canon(title).replace('\u2019', "'"))[0].lower()))


def bonus_named(title, year, extras):
    """Every word of the release (3 or more) is in one bonus disc's title, released the same year."""
    mine = words(canon(title))
    hits = [t for t in extras if t['series'] == 'Bonus discs' and len(mine) >= 3 and str(t.get('releaseYear') or '') == year
            and mine <= words(canon(t['title']))]
    return len(hits) == 1


SONG_ING = re.compile(r"in'(?=\s|$)", re.I)


def song_key(s):
    return re.sub(r'[^a-z0-9]', '', SONG_ING.sub('ing', s.replace('\u2019', "'")).lower())


def in_extras(r, band, extras):
    """Is this single or bonus disc already in Extras?"""
    title = r['title']
    m = re.match(r'^Vol\.?\s*(\d+):', title)  # the singles page lists the 7" Singles Collection volumes as "Vol. 4: ..."
    if m:
        want = f'7" Singles Collection Vol. {int(m[1])}'
        return any(t[f'{f}Label'] == want for t in extras for f in vault.formats(t))
    if re.search(r'promotional', title, re.I):  # "Touch Of Grey / Touch Of Grey promotional 7" single": a Promo slot
        side = re.sub(r'\s*\((?:mono|stereo)\)|\s*(?:\d+["\u201d]\s*)?promotional.*$', '', title.split(' / ')[0], flags=re.I)
        song = song_key(side)
        fmt = '12"' if '12"' in title else 'CD' if re.search(r'\bCD\b', title) else '7"'
        return bool(song) and any(song_key(t['title']).startswith(song) and any(t[f'{f}Label'] == f'Promo {fmt}' for f in vault.formats(t))
                                  for t in extras)
    if sc.extra_match(title, band, extras):
        return True
    side = song_key(title.split(' / ')[0].split(' (')[0])
    if len(side) >= 5 and any(song_key(t['title']).startswith(side) for t in extras):
        return True
    # Every word of an Extras title but at most one is here, counting the year ("Side By Side: Records Store Day single").
    have = sc_plain(f"{title} {r['year']}")
    for t in extras:
        need = sc_plain(f"{t['title']} {t.get('releaseYear') or ''}")
        if need and (need == have or (len(need) >= 4 and len(need - have) <= 1)):
            return True
    return False


def sc_plain(s):
    return {w for w in re.findall(r"[a-z0-9']+", s.lower().replace('\u2019', "'"))
            if w not in sc.FILLER and w not in ('7', 'inch', 'vinyl', 'single', 'singles', 'cd', 'lp', 'grateful', 'phish')}


def rule(r, kind):
    """A rule Bobby set that leaves this out without asking, or ''."""
    text = f"{r['title']} {r['desc']}"
    if r['artist'] not in ('Grateful Dead', 'Phish') and 'Grateful Dead' not in r['artist']:
        return 'other artist'
    if DIGITAL.search(text):
        return 'digital only'
    if SAMPLER.search(text):
        return 'sampler'
    if kind == 'promo' and not (BONUS.search(text) or SINGLE_ISH.search(text)):
        return 'promo album'
    return ''


def check(catalog, pages, decided=None):
    decided = decided or {}
    titles = [t for t in catalog['titles'] if not t.get('isCustom') and t['grp'] != 'extra']
    extras = [t for t in catalog['titles'] if t['grp'] == 'extra']
    index = build_index(titles)
    by = {t['slugKey']: t for t in titles}
    official_by_day = {}
    for x in index:
        if x['t']['grp'] not in vault.NON_OFFICIAL:
            for d in x['dates']:
                official_by_day.setdefault(d, set()).add(x['t']['slugKey'])
    any_by_day = {}
    for x in index:
        for d in x['dates']:
            any_by_day.setdefault(d, set()).add(x['t']['slugKey'])
    # Shows from a box the catalog tracks as one title ("Europe '72, Vol. 4: Tivoli...", "Spring 1990 (1990-03-16...)").
    boxes = {}
    for t in titles:
        if t['grp'] == 'compilation':
            boxes.setdefault(t['band'], set()).add(lead(t['title']))
    rep = {'missing': [], 'unsure': [], 'extra': [], 'ruled': {}, 'decided': [], 'matched': 0, 'extras_matched': 0, 'read': [], 'skipped_sources': []}
    seen = set()
    for (band, kind, source), rows in pages:
        if rows is None:
            rep['skipped_sources'].append(source)
            continue
        rep['read'].append(source)
        for r in rows:
            if kind == 'video' and band == 'dead' and r['sec'] != VIDEO_SECTION:
                continue
            if kind == 'promo' and r['sec'] != PROMO_SECTION:
                continue
            key = (band, r['title'].lower(), r['year'])
            if key in seen:
                continue
            seen.add(key)
            why = r.get('rule') or rule(r, kind)
            if why:
                rep['ruled'][why] = rep['ruled'].get(why, 0) + 1
                continue
            answer = decided.get(f"{r['link']}#{r['title']}") or decided.get(r['link'])  # list pages key by link#title
            if answer:
                rep['decided'].append({'title': r['title'], **answer})
                continue
            if sc.dates(r['title']) and lead(r['title']) in boxes.get(band, ()):
                rep['ruled']['show from a box set'] = rep['ruled'].get('show from a box set', 0) + 1
                continue
            row = {'band': band, 'title': r['title'], 'year': r['year'], 'desc': r['desc'][:160], 'link': r['link'], 'kind': kind}
            if kind in ('single', 'promo') or BONUS.search(r['title']):
                if in_extras(r, band, [t for t in extras if t['band'] == band]):
                    rep['extras_matched'] += 1
                    continue
                slug, sure, _ = match_release(r['title'], band, set(), [x for x in index if x['t']['band'] == band], official_by_day)
                if slug and sure:  # some bonus records and singles are catalog titles (Grateful Dead Origins, LP on LP)
                    rep['matched'] += 1
                else:
                    rep['extra'].append(row)
                continue
            slug, sure, cands = match_release(r['title'], band, {'dvd'} if kind == 'video' else set(), [x for x in index if x['t']['band'] == band],
                                              official_by_day, r['desc'], r['year'])
            if not slug and bonus_named(r['title'], r['year'], [t for t in extras if t['band'] == band]):
                rep['extras_matched'] += 1  # "Academy of Music, NY City March 1972" is the Rockin' The Rhein bonus CD
                continue
            if not slug:
                same_day = {s for d in sc.dates(r['title']) for s in any_by_day.get(d, ())}
                if same_day & set(by):  # a show the catalog tracks already, as circulating or unofficial
                    rep['matched'] += 1
                    continue
                rep['missing'].append(row)
            elif not sure:
                rep['unsure'].append({**row, 'candidates': [by[s]['title'] for s in cands[:4]]})
            else:
                rep['matched'] += 1
    return rep


def mb_rows(band):
    """MusicBrainz: one row per release group with a physical official release. None if it can't be read."""
    groups, off, total = {}, 0, 1
    try:
        while off < total:
            for attempt in range(6):
                try:
                    with urllib.request.urlopen(urllib.request.Request(MB.format(MB_ARTIST[band], off), headers=MB_UA), timeout=60) as r:
                        d = json.load(r)
                    break
                except Exception:  # noqa: BLE001
                    if attempt == 5:
                        raise
                    time.sleep(6 * (attempt + 1))
            total = d['release-count']
            off += 100
            time.sleep(3)
            for rel in d['releases']:
                fmts = {(m.get('format') or '') for m in rel.get('media', [])} - {'Digital Media', ''}
                if not fmts:
                    continue
                g = rel['release-group']
                e = groups.setdefault(g['id'], {'title': g['title'], 'type': g.get('primary-type') or '', 'sec': g.get('secondary-types') or [],
                                                'year': (g.get('first-release-date') or '')[:4], 'countries': set()})
                e['countries'].add(rel.get('country') or '')
                e.setdefault('fmts', set()).update(fmts)
    except Exception:  # noqa: BLE001
        return None
    rows = []
    for gid, g in groups.items():
        r = {'sec': 'musicbrainz', 'title': g['title'].replace('\u2010', '-').replace('\u2012', '-'), 'artist': 'Grateful Dead' if band == 'dead' else 'Phish',
             'year': g['year'], 'desc': '', 'link': f'https://musicbrainz.org/release-group/{gid}', 'mbtype': g['type']}
        if not g['countries'] & US:
            r['rule'] = 'foreign only'
        elif g['type'] == 'Other' or 'Interview' in g['sec']:
            r['rule'] = 'interview or other'
        elif band == 'phish' and re.match(r'\d{4}-\d\d-\d\d', r['title']) and g['fmts'] <= {'CD', 'CD-R', 'HDCD', 'DAT', 'Cassette'}:
            r['rule'] = 'Phish show CD or tape'

        rows.append(r)
    return rows


def read_sources():
    pages = []
    for page, kind in DEAD_PAGES.items():
        pages.append((('dead', kind, 'deaddisc ' + page), dead_rows(page, fetch(DD + page))))
    for tab, kind in PHISH_TABS.items():
        pages.append((('phish', kind, f'phish.net albums tab {tab}'), phish_rows(tab, fetch(PNET + str(tab)))))
        time.sleep(1)
    for band in ('dead', 'phish'):
        rows = mb_rows(band)
        if rows is not None:
            singles = [r for r in rows if r['mbtype'] in ('Single', 'EP')]
            pages.append(((band, 'single', f'musicbrainz {band} singles'), singles))
            rows = [r for r in rows if r['mbtype'] not in ('Single', 'EP')]
        pages.append(((band, 'album', f'musicbrainz {band} albums'), rows))
    return pages


def markdown(rep):
    lines = ['# Vault deep check', '',
             f"Read {len(rep['read'])} reference lists (deaddisc.com, phish.net, MusicBrainz). {rep['matched']} releases matched catalog titles, "
             f"{rep['extras_matched']} singles and bonus discs matched Extras.", '']
    if rep['skipped_sources']:
        lines += [f"Could not read this month: {', '.join(rep['skipped_sources'])}. Next month's run tries again.", '']
    if not (rep['missing'] or rep['unsure'] or rep['extra']):
        lines += ['Nothing new. The catalog matches the reference lists.', '']
    if rep['missing']:
        lines += ['## Not in the catalog', 'Reference lists only flag. Add it, or leave it out?', '']
        lines += [f"- **{r['title']}** ({r['band'].title()}, {r['year']}). {r['desc']} [source]({r['link']})" for r in rep['missing']]
        lines.append('')
    if rep['unsure']:
        lines += ['## Could be one of these', '']
        lines += [f"- **{r['title']}** ({r['year']}) could be: {', '.join(r['candidates'])}. [source]({r['link']})" for r in rep['unsure']]
        lines.append('')
    if rep['extra']:
        lines += ['## Not in Extras', 'Singles and bonus discs. Never in official math.', '']
        lines += [f"- **{r['title']}** ({r['band'].title()}, {r['year']}). {r['desc']} [source]({r['link']})" for r in rep['extra']]
        lines.append('')
    if rep['ruled']:
        lines += ['## Left out by rule', ', '.join(f'{n} {k}' for k, n in sorted(rep['ruled'].items())) + '.', '']
    if rep['decided']:
        lines += ['## Already answered', f"{len(rep['decided'])} releases answered before (tools/source_decisions.json).", '']
    return '\n'.join(lines)


def main():
    catalog = vault.load()
    decided = {k: v for k, v in json.loads(DECISIONS.read_text()).items() if not k.startswith('_')}
    rep = check(catalog, read_sources(), decided)
    if '--json' in sys.argv:
        print(json.dumps(rep, indent=1))
        return
    text = markdown(rep)
    if '--out' in sys.argv:
        Path(sys.argv[sys.argv.index('--out') + 1]).write_text(text)
    print(text)


if __name__ == '__main__':
    main()
