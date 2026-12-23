"""Track lists for the details panel: one file per title in data/tracks/<slug>.json.

Covers every official title plus singles (A and B sides). Source is MusicBrainz: find the release
group, take the original release (earliest official physical pressing, US first), read its discs and
tracks. LPs are laid out by side. Dead songs link to their First Last Best song page and single-show
albums (or box discs) to the FLB show page, worked out here so the page never calls FLB live.

Nothing is guessed. A title is only written when the match is sure: every number in the Vault title
(volume, disc count) and the show date must agree with the MusicBrainz title. Anything less lands in
the review list for Bobby, and his answers go in tools/track_picks.json:
  {"slug": {"release": "<musicbrainz release id>"}}  use exactly this release
  {"slug": {"group": "<musicbrainz release group id>"}}  use this group, pick its original release
  {"slug": "none"}  no track list (the panel says it was not found)

  python3 tools/fetch_tracks.py            match and write everything not done yet
  python3 tools/fetch_tracks.py --redo     write every title again
  python3 tools/fetch_tracks.py SLUG ...   just these titles
Writes a report of what was written, what needs a look and what was not found to
.cache/tracks/report.json. MusicBrainz asks for one request a second; a full run takes about 25 minutes
and caches every answer in .cache/tracks, so a second run is quick.
"""
import datetime
import hashlib
import html
import json
import os
import re
import sys
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from vault import NON_OFFICIAL, ROOT, load  # noqa: E402

OUT = ROOT / 'data' / 'tracks'
CACHE = ROOT / '.cache' / 'tracks'
PICKS = ROOT / 'tools' / 'track_picks.json'
FLB = 'https://firstlastbest.com'
UA = 'TheVault/1.0 (personal record collection tracker)'
ARTIST = {'dead': '6faa7ca7-0d99-4a5e-bfa6-1fd5037520c6', 'phish': 'e01646f2-2a04-450d-8bf2-0d993082e058'}
PHYSICAL = {'CD', 'HDCD', 'SHM-CD', 'Enhanced CD', 'Vinyl', '12" Vinyl', '10" Vinyl', '7" Vinyl'}
MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december']
MONTH_RE = [m if len(m) <= 4 else f'{m[:3]}(?:{m[3:]}|{m[3]})?' if m == 'september' else f'{m[:3]}(?:{m[3:]})?' for m in MONTHS]  # "Feb", "Sept." and "February" all count
ODD = {'sampler', 'highlights', 'radio', 'spots', 'spot', 'interview', 'promo', 'documentary', 'bonus', 'outtakes', 'rehearsals'}
STOP = {'the', 'a', 'an', 'of', 'and', 'vol', 'volume', 'no', 'grateful', 'dead', 'phish', 'live', 'at', 'in', 'cd', 'lp'}

# ---------- MusicBrainz, politely, with a disk cache ----------
_last = [0.0]


def mb(path, **q):
    q['fmt'] = 'json'
    url = 'https://musicbrainz.org/ws/2/' + path + '?' + urllib.parse.urlencode(sorted(q.items()))
    f = CACHE / (hashlib.sha1(url.encode()).hexdigest() + '.json')
    if f.exists():
        return json.loads(f.read_text())
    err = None
    for i in range(40):  # MusicBrainz turns away about half the requests from a shared network: short, steady retries
        wait = 1.3 - (time.time() - _last[0])
        if wait > 0:
            time.sleep(wait)
        _last[0] = time.time()
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': UA}), timeout=40) as r:
                data = json.load(r)
            CACHE.mkdir(parents=True, exist_ok=True)
            f.write_text(json.dumps(data))
            return data
        except Exception as e:  # network hiccups and 503 rate limits: back off and retry
            err = e
            time.sleep(2.5 if '503' in str(e) else 5 + min(i, 6) * 5)
    raise err


def flb_json(name):
    f = CACHE / f'flb-{name}'
    if not f.exists() or time.time() - f.stat().st_mtime > 7 * 86400:
        CACHE.mkdir(parents=True, exist_ok=True)
        with urllib.request.urlopen(urllib.request.Request(f'{FLB}/{name}', headers={'User-Agent': UA}), timeout=40) as r:
            f.write_bytes(r.read())
    return json.loads(f.read_text())


# ---------- matching ----------
def fold(s):
    s = unicodedata.normalize('NFKD', re.sub('[\u2010\u2011\u2012\u2013\u2014]', '-', s.replace('’', "'"))).encode('ascii', 'ignore').decode().lower()
    return re.sub(r"'", '', s.replace('&', ' and '))


def dates(s):
    """Show dates written in a title, as yyyy-mm-dd, plus the text with them taken out.
    Reads "May 8, 1977", "Feb 13 to 14, 1970", "5/8/77", "2/13-14/70" and "1977-05-08"."""
    s, found = fold(s), []

    def add(y, m, d):
        y = int(y)
        y = y + (1900 if y > 60 else 2000) if y < 100 else y
        try:
            found.append(datetime.date(y, int(m), int(d)).isoformat())
            return True
        except ValueError:
            return False

    def month(name):
        return [x[:3] for x in MONTHS].index(name[:3]) + 1

    def written(m):
        for d in filter(None, (m[2], m[3])):
            add(m[4], month(m[1]), d)
        return ' '

    def short(m):
        ok = [add(m[4], m[1], d) for d in filter(None, (m[2], m[3]))]
        return ' ' if any(ok) else m[0]

    def iso(m):
        return ' ' if add(m[1], m[2], m[3]) else m[0]
    mon = '|'.join(MONTH_RE)
    s = re.sub(r'\b(' + mon + r')\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:\s*(?:to|-|and|&)\s*(\d{1,2}))?,?\s+(\d{4})\b', written, s)
    if found:  # "Aug 6, 1971, Hollywood, Aug 7, San Diego": a bare month and day takes the year before it
        s = re.sub(r'\b(' + mon + r')\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b', lambda m: ' ' if add(found[-1][:4], month(m[1]), m[2]) else m[0], s)
    s = re.sub(r'\b(19[6-9]\d|20[0-4]\d)-(\d{2})-(\d{2})\b', iso, s)
    s = re.sub(r'\b(\d{1,2})[/.](\d{1,2})(?:-(\d{1,2}))?[/.](\d{2}|\d{4})\b', short, s)
    s = re.sub(r'\b(\d{1,2})-(\d{1,2})()-(\d{2}|\d{4})\b', short, s)
    return found, s


def noparen(title):
    """Drop "(80 CD box)" style notes, unless the parenthesis is the real name: "Phish (The White Tape)"."""
    bare = re.sub(r'\([^)]*\)', ' ', title)
    return bare if set(re.findall(r'[a-z]+', fold(bare))) - STOP else title.replace('(', ' ').replace(')', ' ')


WORDNUM = {w: str(i) for i, w in enumerate(['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'], 1)}


def numwords(s):
    return re.sub(r'\b(' + '|'.join(WORDNUM) + r')\b', lambda m: WORDNUM[m[1]], s)  # "Volume One" is "Volume 1"


def parts(s):
    ds, rest = dates(s)
    rest = numwords(rest)
    nums = set(re.findall(r'\d+', rest))
    words = {w for w in re.findall(r'[a-z]+', rest) if w not in STOP}
    return set(ds), {str(int(n)) for n in nums}, words


def score(t, rg):
    """How well a release group fits a Vault title. None means it cannot be this one.
    A parenthesis can be an edition note ("(80 CD box)") or the real name ("(The White Tape)"): try both."""
    bare = re.sub(r'\([^)]*\)', ' ', t['title'])
    tries = [_score(t, rg, x) for x in dict.fromkeys([bare, t['title'].replace('(', ' ').replace(')', ' ')])]
    tries = [x for x in tries if x is not None]
    return max(tries) if tries else None


def _score(t, rg, name):
    td, tn, tw = parts(name)  # "(80 CD box)" says which edition, not part of the name
    gd, gn, gw = parts(rg['title'])
    show = set(dates(t.get('concertLabel') or '')[0])
    if tn - gn - {str(int(x)) for d in show for x in d.split('-')}:  # a volume or number in our title that theirs lacks
        if not (td and td <= gd):
            return None
    if gd and (td or show) and not gd & (td | show):  # both name a show date and they differ
        return None
    if td and not td <= gd:
        return None
    vols = {str(int(n)) for n in re.findall(r'\b(?:vol|volume|no|part)\.?\s*(\d+)\b', numwords(fold(rg['title'])))}
    if vols - tn:
        return None  # theirs is a numbered volume ours is not, or a different one
    whole = re.sub(r'[^a-z0-9]+', ' ', fold(name)).strip() == re.sub(r'[^a-z0-9]+', ' ', fold(rg['title'])).strip()
    if not tw and not td and not tn:
        return 1.3 + (0.1 if str(t.get('releaseYear') or '') == (rg.get('first-release-date') or '')[:4] else 0) if whole else None  # "The Grateful Dead", "Live/Dead": nothing but band words, so only an exact title counts
    if tw:
        hit = len(tw & gw) / len(tw)
    else:  # "Live Phish, Volume 1": only band words and a number, so weigh every word
        aw, bw = (set(re.findall(r'[a-z]+', dates(x)[1])) - {'the', 'a', 'an', 'of', 'and', 'at', 'in'} for x in (t['title'], rg['title']))
        hit = len(aw & bw) / max(1, len(aw))
    extra = len(gw - tw - parts(t.get('concertLabel') or '')[2] - parts(t.get('venue') or '')[2])  # venue words in their title are fine
    kind = rg.get('primary-type') or ''
    want_single = t.get('type') == 'single'
    if want_single != (kind == 'Single'):
        hit -= 0.3
    if kind in ('Other', 'Broadcast') or 'Compilation' in (rg.get('secondary-types') or []) and t.get('grp') not in ('compilation', 'series'):
        hit -= 0.15
    if (rg.get('secondary-types') or []) and 'Interview' in rg['secondary-types']:
        return None
    exact = tw == gw and tn == gn
    if show and not gd:
        hit -= 0.2  # we know the show date and their title names none
    if gw & ODD - tw:
        hit -= 0.5  # a sampler, highlights disc or radio spot when we want the album
    year = str(t.get('releaseYear') or '')
    near = 0.1 if year and (rg.get('first-release-date') or '')[:4] == year else 0
    return round(hit - 0.08 * extra + (0.3 if gd and gd & (td | show) else 0) + (0.3 if exact else 0) + (0.1 if whole else 0) + near, 3)


def search_title(t):
    title = t['title']
    if t.get('type') == 'single':
        title = title.split(' / ')[0]  # the A side names the single
    q = ' '.join(re.findall(r'[a-z0-9]+', fold(noparen(title))))
    return q, title


def find_group(t):
    q, title = search_title(t)
    probe = dict(t, title=title) if t.get('type') == 'single' else t
    seen = {}
    for query in (f'releasegroup:({q}) AND arid:{ARTIST[t["band"]]}', f'({q}) AND arid:{ARTIST[t["band"]]}'):
        for rg in mb('release-group/', query=query, limit=40).get('release-groups', []):
            seen[rg['id']] = rg
        if seen:
            break
    best = max((score(probe, rg) or -9 for rg in seen.values()), default=-9)
    if best < 0.75:  # the release-group index misses some albums ("Reckoning"); the release index has them
        for r in mb('release/', query=f'release:({q}) AND arid:{ARTIST[t["band"]]}', limit=25).get('releases', []):
            rg = r.get('release-group') or {}
            if rg.get('id') and rg['id'] not in seen:
                seen[rg['id']] = dict(rg, title=rg.get('title') or r['title'], **{'first-release-date': r.get('date') or ''})
    for d in sorted(set(dates(title)[0]) | set(dates(t.get('concertLabel') or '')[0]))[:4]:  # show releases are titled by date
        for rg in mb('release-group/', query=f'releasegroup:"{d.replace("-", " ")}" AND arid:{ARTIST[t["band"]]}', limit=25).get('release-groups', []):
            seen[rg['id']] = rg
    ranked = sorted(((score(probe, rg), rg) for rg in seen.values()), key=lambda x: -(x[0] if x[0] is not None else -9))
    ranked = [(s, rg) for s, rg in ranked if s is not None]
    return ranked


def bside(t, ranked):
    """Singles that share an A side ("Alabama Getaway") are told apart by the B side in our title."""
    if t.get('type') != 'single' or ' / ' not in t['title'] or not ranked:
        return ranked
    want = [w for w in re.findall(r'[a-z]+', fold(t['title'].split(' / ', 1)[1])) if w not in STOP]
    out = []
    for sc, rg in ranked:
        if sc >= ranked[0][0] - 0.15 and want:
            rel = original(rg['id'], t) or anyrelease(rg['id'])
            names = fold(' '.join(tr['title'] for m in mb(f'release/{rel["id"]}', inc='recordings')['media'] for tr in m.get('tracks', []))) if rel else ''
            sc += 0.3 if all(w in names for w in want) else -0.3
        out.append((round(sc, 3), rg))
    return sorted(out, key=lambda x: -x[0])


def has_bside(t, rel):
    want = [w for w in re.findall(r'[a-z]+', fold(t['title'].split(' / ', 1)[1])) if w not in STOP] if ' / ' in t['title'] else []
    names = fold(' '.join(tr['title'] for m in mb(f'release/{rel["id"]}', inc='recordings')['media'] for tr in m.get('tracks', [])))
    return all(w[:5] in names for w in want)  # first letters only: "Dancing" vs "Dancin'"


def single_release(rg_id, t):
    """One group can hold two pressings with different flips (Truckin' / Ripple and Truckin' / Sugar Magnolia): take the one with our B side."""
    rels = [r for r in mb('release/', **{'release-group': rg_id, 'inc': 'media', 'limit': 100}).get('releases', [])
            if r.get('status') == 'Official' and all((m.get('format') or '') in PHYSICAL for m in r.get('media', [])) and r.get('media')]
    rels.sort(key=lambda r: (r.get('country') != 'US', (r.get('date') or '9999')[:4], r.get('date') or ''))
    for r in rels[:8]:
        if has_bside(t, r):
            return r
    return None


def anyrelease(rg_id):
    """The earliest official release of any kind, for groups MusicBrainz only lists as digital."""
    rels = [r for r in mb('release/', **{'release-group': rg_id, 'inc': 'media', 'limit': 100}).get('releases', []) if r.get('status') == 'Official']
    rels.sort(key=lambda r: (r.get('date') or '9999', r.get('country') != 'US'))
    return rels[0] if rels else None


def original(rg_id, t):
    want = set(t['mediums'].split(','))
    rels = mb('release/', **{'release-group': rg_id, 'inc': 'media', 'limit': 100}).get('releases', [])
    ok = []
    for r in rels:
        fm = [m.get('format') or '' for m in r.get('media', [])]
        if r.get('status') != 'Official' or not fm or not all(f in PHYSICAL for f in fm):
            continue
        vinyl = any('Vinyl' in f for f in fm)
        if t.get('type') != 'single' and not ({'vinyl'} if vinyl else {'cd'}) & want:
            continue  # a format the Vault does not track this title on
        ok.append(r)
    if not ok:
        return None
    us = [r for r in ok if r.get('country') == 'US'] or ok
    us.sort(key=lambda r: ((r.get('date') or '9999')[:4], -len(r.get('date') or ''), r.get('date') or ''))
    return us[0]


# ---------- First Last Best links ----------
def slug(name):
    n = re.sub(r"['’.]", '', name.lower().replace('&', ' and '))
    return re.sub(r'[^a-z0-9]+', '-', n).strip('-')


def song_key(name):
    n = re.sub(r'\s*\((?:live|reprise|acoustic|take \d+|demo|single version|alternate[^)]*)\)\s*$', '', name.replace('‐', '-').replace('–', '-'), flags=re.I)
    return re.sub(r'ing\b', 'in', slug(n))


ALIAS = {  # MusicBrainz spellings for songs First Last Best files under another name
    'mississippi-half-step-uptown-toodeloo': 'mississippi-half-step', 'turn-on-your-lovelight': 'turn-on-your-love-light',
    'lovelight': 'turn-on-your-love-light', 'brown-eyed-woman': 'brown-eyed-women', 'hurts-me-too': 'it-hurts-me-too',
    'walk-me-out-in-the-mornin-dew': 'morning-dew', 'dancin-in-the-streets': 'dancing-in-the-street',
    'we-bid-you-goodnight': 'and-we-bid-you-goodnight', 'in-the-midnight-hour': 'midnight-hour',
    'caution': 'caution-do-not-stop-on-the-tracks', 'new-new-minglewood-blues': 'new-minglewood-blues', 'other-one': 'the-other-one', 'saint-stephen': 'st-stephen',
    'caution-do-not-stop-on-tracks': 'caution-do-not-stop-on-the-tracks', 'caution-do-not-step-on-tracks': 'caution-do-not-stop-on-the-tracks',
    'the-promised-land': 'promised-land', 'ive-been-all-around-this-world': 'been-all-around-this-world',
    'good-mornin-little-school-girl': 'good-morning-little-schoolgirl', 'all-new-minglewood-blues': 'new-minglewood-blues',
    'minglewood-blues': 'new-minglewood-blues', 'rosa-lee-mcfall': 'rosalie-mcfall', 'sampson-and-delilah': 'samson-and-delilah',
    'candy-man': 'candyman', 'beat-it-down-the-line': 'beat-it-on-down-the-line',
}


def song_names(name):
    """The name, then shorter forms of it that still name one song, most exact first: a trailing note dropped one at a time
    ("Althea (live at Nassau Coliseum ...)", "China Doll (studio outtake)"), a part number ("Not Fade Away, Pt. 1"),
    a suite's parts ("That's It for the Other One: I. Cryptical Envelopment ..."), then the first song of a medley
    ("China Cat Sunflower / I Know You Rider"). Never a near spelling: a guess could link the wrong song."""
    n = re.sub(r'\s*>\s*', ' ', name).strip()
    out = [n]
    while re.search(r'\)\s*$', n) and '(' in n:
        n = re.sub(r'\s*\([^()]*\)\s*$', '', n).strip()
        out.append(n)
    for x in list(out):
        out.append(re.sub(r',?\s+(?:pt\.?|part)\s+(?:\d+|[ivx]+)\s*$', '', x, flags=re.I))
        if ':' in x:
            out.append(x.split(':')[0])
        if '/' in x:
            out.append(re.sub(r'\s*\([^()]*\)\s*$', '', x.split('/')[0]).strip())
    return [x for i, x in enumerate(out) if x and x not in out[:i]]


class Links:
    def __init__(self):
        names = [s['name'] for s in flb_json('songs.json') if '→' not in s['name']]
        self.slugs = {slug(n) for n in names}
        self.songs = {song_key(n): slug(n) for n in names}
        self.shows = {s['d'] for s in flb_json('shows.json')}

    def song(self, name):
        for n in song_names(name):
            k = song_key(n)
            hit = self.songs.get(k) or (ALIAS[k] if ALIAS.get(k) in self.slugs else None)
            if hit:
                return hit
        return None

    def show(self, text):
        for d in dates(text or '')[0]:
            if d in self.shows:
                return d
        return None


# ---------- writing ----------
def tracklist(t, rel, links):
    dead = t['band'] == 'dead'
    full = mb(f'release/{rel["id"]}', inc='recordings')
    groups = []
    for m in full['media']:
        rows = []
        for tr in m.get('tracks', []):
            name = tr['title']
            seg = bool(re.search(r'\s*(?:>|→)\s*$', name))
            name = re.sub(r'\s*(?:>|→)\s*$', '', name)
            row = {'n': name}
            if tr.get('length'):
                row['s'] = round(tr['length'] / 1000)
            if seg:
                row['g'] = 1
            if dead and links.song(name):
                row['l'] = links.song(name)
            rows.append((tr.get('number') or '', row))
        vinyl = 'Vinyl' in (m.get('format') or '')
        if vinyl and rows and all(re.match(r'^[A-Z]', n) for n, _ in rows):
            for side in dict.fromkeys(n[0] for n, _ in rows):
                groups.append({'n': f'Side {side}', 't': [r for n, r in rows if n[0] == side]})
        else:
            g = {'n': f'{"LP" if vinyl else "Disc"} {m["position"]}', 't': [r for _, r in rows]}
            title = re.sub(r'\s*[-–]\s*Disc \d+\s*$', '', m.get('title') or '').strip()
            if title:
                g['title'] = title
                if dead and links.show(title):
                    g['show'] = links.show(title)
            groups.append(g)
    if len(groups) == 1 and groups[0]['n'] in ('Disc 1', 'LP 1'):
        groups[0]['n'] = 'Tracks'  # one disc, sides not marked in MusicBrainz: don't pretend it's all side A
    fmt = full['media'][0].get('format') or ''
    out = {'src': 'MusicBrainz', 'url': f'https://musicbrainz.org/release/{rel["id"]}',
           'from': f'{rel.get("country") or ""} {(rel.get("date") or "")[:4]} {"digital release" if "Digital" in fmt else "7-inch" if "7" in fmt or (t.get("type") == "single" and "Vinyl" in fmt) else "LP" if "Vinyl" in fmt else "CD"}'.strip(),
           'discs': groups}
    if dead and not any(g.get('show') for g in groups):
        d = links.show(t.get('concertLabel') or '') or links.show(t['title'])
        if d:
            out['show'] = d
    return out


# ---------- fallbacks: deaddisc.com (Dead) and phish.net (Phish) ----------
# Neither lists song lengths, so these track lists have names only. Both are fan-run reference sites:
# be polite (one page at a time, cached for a month).
DD = 'https://www.deaddisc.com/'
DD_INDEX = ['GDFD_Grateful_Dead.htm', 'GDFD_GD_Singles.htm', 'GDFD_GD_Comps.htm', 'GDFD_Promo.htm', 'GDFD_Videos.htm', 'GDFD_Movies.htm']
PN = 'https://phish.net'
PN_INDEX = [1, 2, 3, 5, 6]  # studio, LivePhish CD, archival, live albums, DVD
_web_last = [0.0]


def decode(body):
    """Wikipedia and phish.net are UTF-8; older deaddisc pages are Windows-1252."""
    for enc in ('utf-8', 'cp1252'):
        try:
            return body.decode(enc)
        except UnicodeDecodeError:
            pass
    return body.decode('latin-1')


def web(url, days=30):
    """A page from a fan reference site, cached on disk."""
    f = CACHE / 'web' / (hashlib.sha1(url.encode()).hexdigest() + '.html')
    if f.exists() and time.time() - f.stat().st_mtime < days * 86400:
        return decode(f.read_bytes())
    err = None
    for i in range(4):
        time.sleep(max(0, 0.6 - (time.time() - _web_last[0])))
        _web_last[0] = time.time()
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': UA}), timeout=30) as r:
                body = r.read()
            f.parent.mkdir(parents=True, exist_ok=True)
            f.write_bytes(body)
            return decode(body)
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return ''
            err = e
        except Exception as e:
            err = e
        time.sleep(3 + 3 * i)
    raise err


def lines(page):
    """A page as plain text lines."""
    t = re.sub(r'<(script|style)[^>]*>.*?</\1>', '', page, flags=re.S | re.I)
    t = re.sub(r'<br\s*/?>|</(tr|p|div|li|h\d|td|dt|dd)>', '\n', t, flags=re.I)
    t = html.unescape(re.sub(r'<[^>]+>', ' ', t))
    return [' '.join(x.split()) for x in t.split('\n') if x.strip()]


def page_title(page):
    m = re.search(r'<title>(.*?)</title>', page, re.S | re.I)
    return html.unescape(' '.join(m[1].split())).replace('Grateful Dead Family Discography: ', '').replace(' - Phish.net', '') if m else ''


_dd = {}


def dd_index():
    """Every deaddisc release page with its title: {path: title}."""
    if not _dd:
        for idx in DD_INDEX:
            for path in dict.fromkeys(re.findall(r'href="((?:disc|vi)/[^"#]+\.htm)"', web(DD + idx), re.I)):
                if path not in _dd:
                    _dd[path] = page_title(web(DD + path))
    return _dd


def dateline(x):
    """A short "venue, date" line that heads a show inside a video page."""
    return len(x) < 60 and bool(re.search(r'\b\d{4}$|\b\d{1,2}/\d{1,2}/\d{2}$', x)) and bool(dates(x)[0])


STOPS = ('musicians', 'credits', 'related releases', 'home', 'information', 'the band', 'the musicians', 'additional features', 'band members',
         'personnel', 'notes', 'each song', 'bonus features', 'special features', 'extras', 'the members', 'the credits', 'credits for',
         'this dvd', 'this cd', 'this album', 'this video')


def dd_tracks(path, links, dead=True, depth=0):
    """The track list on a deaddisc page, as groups. A box page that only links its albums is put together from them."""
    page = web(DD + path)
    L = lines(page)
    # The list starts after the "Tracks" heading (albums) or at the first "Set 1;" style heading (videos).
    start = next((i + 1 for i, x in enumerate(L) if x in ('Tracks', 'Tracks / Musicians', 'Tracks / Credits', 'Track Listing')), None)
    if start is None:  # videos: "Songs featured include;", "The music includes;", "The movie includes parts or all of:"
        start = next((i + 1 for i, x in enumerate(L) if len(x) < 250 and re.search(r'\b(songs?|music|movie|film|tracks?)\b[^.;:]*\b(include[sd]?|featured|are|of|is|was)\s*[;:]$', x, re.I)), None)
    if start is None:  # straight into "Set 1", maybe under a "Oakland Stadium, July 24, 1987" line
        start = next((i for i, x in enumerate(L) if re.match(r'^(set|disc|cd|dvd|side|lp)\b.{0,30}[;:]$|^set \w{1,5}$', x, re.I)), None)
        if start and dateline(L[start - 1]):
            start -= 1
    groups, cur = [], None
    body = L[start:] if start is not None else []
    for k, x in enumerate(body):
        low = x.lower()
        if len(x) > 90 and x.endswith('.') and k + 1 < len(body) and dateline(body[k + 1]):
            continue  # a note between two shows on one video ("... are omitted from the DVD.")
        if low.startswith(STOPS) or len(x) > 90:
            break
        if re.search(r'[;:]$', x) and len(x) < 70 or dateline(x) or re.match(r'^((side|lp|disc|cd|dvd|set)\s*\w{1,5}|(first|second|third|fourth) set|encores?)$', x, re.I):  # "LP 1 Side A:", "Set 2;", "Side 1"
            head = re.sub(r':(?=\S)', ': ', re.sub(r'\s*[;:]$', '', x)).split(': ', 2)  # "July 3: CD 4: Intermission music by ..."
            cut = 1 if re.match(r'^(cd|disc|dvd|lp|side)\s*\w{1,5}$', head[0], re.I) else 2  # "CD 1: State Fairgrounds, Des Moines, IA, June 16, 1974"
            cur = {'n': ': '.join(head[:cut]), 't': []}
            if head[cut:]:
                cur['title'] = ': '.join(head[cut:])
            groups.append(cur)
            continue
        if x.endswith('.') and len(x.split()) > 4 or re.match(r'^\(.*\)$', x) or re.search(r'\b(contains an etching|no music|blank side|is blank)\b', x, re.I):
            continue  # a note, not a song ("Sides A and B are identical.", "The final side contains an etching with no music")
        seg = bool(re.search(r'>\s*(\([^)]*\))?\s*$', x))
        name = re.sub(r'\s*\((?!(?i:the|live|edit|single)\b)(?:[^()]*/[^()]*|[Tt]rad[^()]*|[^()]*\barr\.[^()]*|[A-Z]\.? ?[A-Z]?[A-Za-z.\']*(?: [A-Z][A-Za-z.\']+){0,2})\)\s*$', '', x)  # writers: "(Garcia / Hunter)", "(Cash)", "(Traditional arr. Weir)"
        name = re.sub(r'\s*\([^()]*/[^()]*$', '', name)  # writers with the closing bracket missing
        name = re.sub(r'^[-\u2013•*.]\s*', '', name)
        name = re.sub(r'\s+-\s+(the )?grateful dead$', '', name, flags=re.I)
        name = re.sub(r'\s+-\s+[A-Z][a-z]+\.? \d{1,2}, \d{4}\b.*$', '', name)  # "China Cat Sunflower - October 2, 1987, Shoreline"   # "Casey Jones - Grateful Dead" in a various artists film
        name = re.sub(r'\s*>\s*(\([^)]*\))?\s*$', '', name).strip()
        name = re.sub(r'\s*-?\s*\d{1,2}:\d{2}$', '', name).strip()
        if not name or len(name) > 70:
            continue
        if cur is None:
            cur = {'n': 'Tracks', 't': []}
            groups.append(cur)
        row = {'n': name}
        if seg:
            row['g'] = 1
        if dead and links.song(name):
            row['l'] = links.song(name)
        cur['t'].append(row)
    groups = [g for g in groups if g['t']]
    sides = [re.match(r'^((?:LP \d+ )?Side )([A-Z]{1,2})$', g['n']) for g in groups]
    if len(groups) > 1 and all(sides) and sides[0][2] == 'A':  # sides run A, B, C...: mends a typo like "LP 4 Side HG"
        for i, (g, m) in enumerate(zip(groups, sides)):
            g['n'] = m[1] + chr(ord('A') + i)
    intro = ' '.join(L[:12])
    if depth == 0 and (re.search(r'comprises|brings together|included in the set', intro, re.I) or not groups and re.search(r'box|collection', intro, re.I)):
        # "Dead Zone", "View from the Vault 1-3", "All The Years Combine": a box of other releases, each one a disc
        here = path.rsplit('/', 1)[0]
        subs = [os.path.normpath(f'{here}/{h}') for h in re.findall(r'href="([^"#:]+\.htm)"', page, re.I) if not os.path.basename(h).startswith('GDFD_')]
        boxed = []
        for sub in dict.fromkeys(x for x in subs if x != path and re.match(r'(disc|vi)/', x)):
            inner = dd_tracks(sub, links, dead, 1)
            if inner:
                boxed.append({'n': f'Disc {len(boxed) + 1}', 'title': page_title(web(DD + sub)), 't': [r for g in inner for r in g['t']]})
        if len(boxed) >= 2:  # anything the box page lists itself (bonus songs) comes after
            groups = boxed + [dict(g, n='Also in the box' if g['n'] == 'Tracks' else g['n']) for g in groups]
    return groups


_pn = {}


def pn_index():
    if not _pn:
        for n in PN_INDEX:
            for slug_, name in re.findall(r"href='/album/([^']+)'>([^<]+)<", web(f'{PN}/albums/ajax/{n}', days=7)):
                _pn[slug_] = html.unescape(name).strip()
    return _pn


def pn_tracks(slug_):
    page = web(f'{PN}/album/{slug_}')
    names = [html.unescape(n).strip() for n in re.findall(r"<a href='/song/[^']+'>([^<]+)</a>", page)]
    return [{'n': 'Tracks', 't': [{'n': n} for n in names]}] if names else []


WP = 'https://en.wikipedia.org/wiki/'
NUMWORD = {w: i for i, w in enumerate('one two three four five six seven eight nine ten eleven twelve'.split(), 1)}


def wp_url(article):
    """An article, or "oldid=N" for an old version of one that has since been merged away (Live Phish 07.15.03)."""
    return f'https://en.wikipedia.org/w/index.php?{article}' if article.startswith('oldid=') else WP + urllib.parse.quote(article, safe="#_().,'")


def wp_tracks(article, links, dead):
    """The "Track listing" section of a Wikipedia album article: discs or sides, names, lengths and segues.
    Only used for an article named in track_picks.json, so nothing is matched by guesswork."""
    article, _, anchor = article.partition('#')  # "The_Baker's_Dozen_(residency)#Track_listing_2": the album's section of a bigger article
    page = web(wp_url(article))
    i = page.find(f'id="{anchor or "Track_listing"}"')
    if i < 0:
        return []
    level = re.findall(r'mw-heading(\d)', page[:i])
    level = int(level[-1]) if level else 2
    sec = page[i:]
    end = [m.start() for m in re.finditer(r'class="mw-heading mw-heading(\d)', sec) if int(m[1]) <= level]
    sec = sec[:end[0]] if end else sec
    groups, cur = [], None
    for x in lines('<p>' + sec):
        m = re.match(r'^(disc|cd|side|lp)\s+(\w+)\s*:?$', x, re.I)
        if m:
            n = NUMWORD.get(m[2].lower(), m[2].upper() if len(m[2]) == 1 else m[2])
            cur = {'n': f'{m[1].title() if m[1].lower() in ("disc", "side") else m[1].upper()} {n}', 't': []}
            groups.append(cur)
            continue
        m = re.match(r'^(?:\d+\.\s*)?"\s*(.+?)\s*"\s*(?:\(.*\))?\s*[-–]\s*(?:(\d+):)?(\d+):(\d\d)\s*(→|>)?\s*$', x)
        if not m:
            continue
        name = re.sub(r'\s+', ' ', m[1]).strip()
        row = {'n': name, 's': int(m[2] or 0) * 3600 + int(m[3]) * 60 + int(m[4])}
        if m[5]:
            row['g'] = 1
        if dead and links.song(name):
            row['l'] = links.song(name)
        if cur is None:
            cur = {'n': 'Tracks', 't': []}
            groups.append(cur)
        cur['t'].append(row)
    return [g for g in groups if g['t']]


def page_list(url, links, dead):
    """A plain numbered list on a band's own news page: "1. Time Turns Elastic (16:34) - 5/31/09 Boston, MA"."""
    rows = []
    for x in lines(web(url)):
        m = re.match(r'^(?:\d{1,2}\.\s*)?([^()]{2,70}?)\s*\((?:(\d+):)?(\d+):(\d\d)\)(?:\s*[-–].*)?$', x)
        if m:
            row = {'n': m[1].strip(), 's': int(m[2] or 0) * 3600 + int(m[3]) * 60 + int(m[4])}
            if dead and links.song(row['n']):
                row['l'] = links.song(row['n'])
            rows.append(row)
    return rows


def from_parts(t, parts, links, src=None):
    """A box put together disc by disc, from track files already written and from the band's own pages (track_picks.json).
    src ({src, url, note}) credits the page that says what is in the box when every disc comes from a track file."""
    groups, srcs = [], []
    for part in parts:
        if part.get('file'):
            d = json.loads((OUT / f'{part["file"]}.json').read_text())
            rows = [r for g in d['discs'] for r in g['t']]
            srcs.append((d['src'], d['url']))
        else:
            rows = page_list(part['page'], links, t['band'] == 'dead')
            srcs.append((urllib.parse.urlparse(part['page']).netloc.removeprefix('www.'), part['page']))
        if not rows:
            return None
        groups.append({'n': part['n'], 't': rows} if part.get('n') else {'n': f'Disc {len(groups) + 1}', 'title': part['title'], 't': rows})
        if part.get('file') and d.get('show'):
            groups[-1]['show'] = d['show']
    page = next((x for x in srcs if x[0] != 'MusicBrainz'), srcs[0])
    data = {'src': page[0], 'url': page[1], 'discs': groups}
    others = sorted({x[0] for x in srcs} - {page[0]})
    if src:
        data = {'src': src['src'], 'url': src['url'], 'discs': groups}
        if src.get('note'):
            data['note'] = src['note']
    elif others:
        data['note'] = f'Disc {next(i for i, x in enumerate(srcs, 1) if x[0] == others[0])} from {others[0]}'
    return data, ' + '.join(p.get('title') or p['n'] for p in parts)


def best(t, options, kind):
    """The one page whose title fits, or None. Same rules as MusicBrainz: sure or nothing."""
    ranked = sorted(((score(t, {'title': name, 'primary-type': kind}), key, name) for key, name in options.items()), key=lambda x: -(x[0] if x[0] is not None else -9))
    ranked = [r for r in ranked if r[0] is not None]
    if ranked and ranked[0][0] >= 0.75 and (len(ranked) < 2 or ranked[0][0] - ranked[1][0] >= 0.15):
        return ranked[0][1], ranked[0][2]
    return None


def from_fallback(t, pick, links):
    """(data, what it matched) from deaddisc.com or phish.net, or None."""
    kind = 'Single' if t.get('type') == 'single' else 'Album'
    if pick and pick.get('parts'):
        return from_parts(t, pick['parts'], links, pick.get('src'))
    if pick and pick.get('list'):  # typed in from a page that is not a list (the band's store copy), which the pick names
        L = pick['list']
        dead = t['band'] == 'dead'
        groups = []
        for g in L['discs']:
            rows = []
            for x in g['t']:
                x, length = (x, None) if isinstance(x, str) else x  # ["Song", "m:ss"] when the page gives a length
                row = {'n': x.rstrip(' >')}
                if length:
                    m, sec = length.split(':')
                    row['s'] = int(m) * 60 + int(sec)
                if x.endswith(' >'):
                    row['g'] = 1
                if dead and links.song(row['n']):
                    row['l'] = links.song(row['n'])
                rows.append(row)
            groups.append({'n': g['n'], 't': rows})
            if dead and links.show(g['n']):  # a group named for a show ("Passaic, NJ, November 24, 1978") links to it
                groups[-1]['show'] = links.show(g['n'])
        data = {'src': L['src'], 'url': L['url'], 'discs': groups}
        if L.get('note'):
            data['note'] = L['note']
        return data, L['src']
    if pick and pick.get('wikipedia'):
        hit = (pick['wikipedia'], pick['wikipedia'].replace('_', ' '))
        groups, src, url = wp_tracks(pick['wikipedia'], links, t['band'] == 'dead'), 'Wikipedia', wp_url(pick['wikipedia'])
    elif t['band'] == 'dead':
        hit = (pick['deaddisc'], dd_index().get(pick['deaddisc'], '')) if pick and pick.get('deaddisc') else best(t, dd_index(), kind)
        if not hit:
            return None
        groups, src, url = dd_tracks(hit[0], links), 'deaddisc.com', DD + hit[0]
    else:
        hit = (pick['phishnet'], pn_index().get(pick['phishnet'], '')) if pick and pick.get('phishnet') else best(t, pn_index(), kind)
        if not hit:
            return None
        groups, src, url = pn_tracks(hit[0]), 'phish.net', f'{PN}/album/{hit[0]}'
    if not sum(len(g['t']) for g in groups):
        return None
    if len(groups) == 1 and groups[0]['n'] != 'Tracks' and not re.match(r'(side|set)', groups[0]['n'], re.I):
        groups[0]['n'] = 'Tracks'
    for g in groups:  # house style: no long dashes on the site
        g['t'] = [dict(r, n=re.sub('\\s*[\u2013\u2014]\\s*', ' - ', r['n'])) for r in g['t']]
    data = {'src': src, 'url': url, 'discs': groups}  # no lengths there: the list still goes up, names only
    if pick and pick.get('rename'):  # put back what the page says and the parser drops as writer credits ("Julius" (Edit))
        for g in groups:
            g['t'] = [dict(r, n=pick['rename'].get(r['n'], r['n'])) for r in g['t']]
    if pick and pick.get('note'):
        data['note'] = pick['note']
    if t['band'] == 'dead':
        for g in groups:
            if g.get('title') and links.show(g['title']):
                g['show'] = links.show(g['title'])
        if not any(g.get('show') for g in groups):
            d = links.show(t.get('concertLabel') or '') or links.show(t['title'])
            if d:
                data['show'] = d
    return data, hit[1]


FALLBACK_KEYS = {'deaddisc', 'phishnet', 'wikipedia', 'parts', 'list', 'none'}


def from_musicbrainz(t, pick, links):
    """(data, what it matched, None) or (None, None, (report bucket, entry))."""
    if pick and pick.get('release'):
        rel, group = mb(f'release/{pick["release"]}', inc='media'), None
    else:
        if pick and pick.get('group'):
            group, ranked = {'id': pick['group'], 'title': '(picked)'}, []
        else:
            ranked = find_group(t)
            # Fan archive entries and digital-only groups can outscore the real album: keep only ones with a pressing we track
            usable = {rg['id']: original(rg['id'], t) for sc, rg in ranked[:3] if sc >= 0.5}
            kept = [(sc, rg) for sc, rg in ranked if usable.get(rg['id'], True)]
            ranked = kept if kept and kept[0][0] >= 0.5 else ranked  # nothing physical fits: the digital match stands, see below
            ranked = bside(t, ranked)
            group = ranked[0][1] if ranked else None
            top = ranked[0][0] if ranked else 0
            second = ranked[1][0] if len(ranked) > 1 else -9
            if not group:
                return None, None, ('none', {'why': 'no MusicBrainz match'})
            if not (top >= 0.75 and top - second >= 0.15):
                return None, None, ('review', {'band': t['band'], 'candidates': [
                    {'group': rg['id'], 'title': rg['title'], 'date': rg.get('first-release-date'), 'score': sc} for sc, rg in ranked[:4]]})
        if t.get('type') == 'single' and ' / ' in t['title']:
            rel = single_release(group['id'], t)
            if not rel:
                return None, None, ('none', {'why': f'no pressing of {group["title"]} with this B side', 'group': group['id']})
        else:
            rel = original(group['id'], t) or anyrelease(group['id'])  # digital only: same tracks, and the page says so
        if not rel:
            return None, None, ('none', {'why': f'{group["title"]} has no release on MusicBrainz', 'group': group['id']})
    data = tracklist(t, rel, links)
    if pick and pick.get('disc'):  # one disc of a set the Vault lists as its own title
        data['discs'] = [g for g in data['discs'] if g['n'] == f'Disc {pick["disc"]}'] or data['discs']
        data['discs'][0]['n'] = 'Tracks'
    if not sum(len(g['t']) for g in data['discs']):
        return None, None, ('none', {'why': 'release lists no tracks', 'release': rel['id']})
    return data, (group['title'] if group else rel.get('title')), None


def main(argv):
    redo = '--redo' in argv
    only = [a for a in argv if not a.startswith('--')]
    picks = json.loads(PICKS.read_text()) if PICKS.exists() else {}
    titles = [t for t in load()['titles'] if not t.get('isCustom') and (t['grp'] not in NON_OFFICIAL or t.get('type') == 'single')]
    if only:
        titles = [t for t in titles if t['slugKey'] in only]
    OUT.mkdir(parents=True, exist_ok=True)
    links = Links()
    report = {'written': [], 'review': [], 'none': [], 'errors': []}
    for i, t in enumerate(titles, 1):
        s = t['slugKey']
        f = OUT / f'{s}.json'
        pick = picks.get(s)
        pick = {'none': True} if pick == 'none' else pick
        if pick and pick.get('none'):
            f.unlink(missing_ok=True)
            report['none'].append({'slug': s, 'title': t['title'], 'why': 'marked none in track_picks.json'})
            continue
        if f.exists() and not redo and not only:
            report['written'].append({'slug': s, 'title': t['title'], 'kept': True})
            continue
        try:
            data, matched, miss = (None, None, None) if t['mediums'] == 'dvd' or (pick and set(pick) & FALLBACK_KEYS) \
                else from_musicbrainz(t, pick, links)
            if not data:  # MusicBrainz had nothing sure: deaddisc for the Dead, phish.net for Phish
                fb = from_fallback(t, pick, links)
                if fb:
                    data, matched = fb
            if not data:
                f.unlink(missing_ok=True)  # an older pick that no longer holds up goes; no guessing
                kind, entry = miss or ('none', {'why': 'DVD only, and no other source matched' if t['mediums'] == 'dvd' else 'no match'})
                report[kind].append(dict(entry, slug=s, title=t['title']))
                continue
            f.write_text(json.dumps(data, ensure_ascii=False, separators=(',', ':')))
            report['written'].append({'slug': s, 'title': t['title'], 'matched': matched, 'src': data['src'], 'from': data.get('from'),
                                      'tracks': sum(len(g['t']) for g in data['discs']), 'groups': len(data['discs'])})
        except Exception as e:  # keep going; the report says which ones to rerun
            report['errors'].append({'slug': s, 'title': t['title'], 'error': str(e)[:200]})
        if i % 25 == 0:
            print(f'{i}/{len(titles)}', flush=True)
    CACHE.mkdir(parents=True, exist_ok=True)
    old = CACHE / 'report.json'
    if only and old.exists():  # a rerun of a few titles updates their lines and keeps everyone else's
        prev = json.loads(old.read_text())
        for k in report:
            report[k] = [x for x in prev.get(k, []) if x['slug'] not in only] + report[k]
    # The app reads this list first, so a title without a track list never asks for a file that is not there
    (OUT / 'index.json').write_text(json.dumps(sorted(p.stem for p in OUT.glob('*.json') if p.stem != 'index'), separators=(',', ':')) + '\n')
    (CACHE / 'report.json').write_text(json.dumps(report, indent=1, ensure_ascii=False))
    print({k: len(v) for k, v in report.items()})


if __name__ == '__main__':
    main(sys.argv[1:])
