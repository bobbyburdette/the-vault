"""Find and self-host cover art for every title.

    python3 tools/fetch_covers.py            # titles without a cover yet, owned first
    python3 tools/fetch_covers.py --redo     # try every title again, except approved ones
    python3 tools/fetch_covers.py SLUG ...   # just these titles

Sources, in order: MusicBrainz Cover Art Archive (usually the original release art), Apple Music
artwork, then the Phish Dry Goods product page cited in the title's sources. Never Discogs, never a
hotlinked or signed URL: every image is downloaded, resized and saved as covers/<slugKey>.webp.

Each hit is recorded in data/covers.json with where it came from and how close the match was.
New hits are "auto" until reviewed; the board only shows "approved" covers. Circulating DVDs are
skipped: there is no commercial cover to find. Extras singles only take single art from the cover
archive; a bonus disc looks for its own sleeve and shows its album's cover (coverFrom) until then. Titles with
no real art get a drawn cover from tools/generate_covers.js; this tool keeps looking and replaces it.
"""
import html as htmllib
import io
import json
import threading
from concurrent.futures import ThreadPoolExecutor
import re
import sys
import time
import unicodedata
import urllib.error
import urllib.parse
import urllib.request
from difflib import SequenceMatcher

from PIL import Image

from vault import ROOT, formats, load, status

COVERS = ROOT / 'covers'
INDEX = ROOT / 'data' / 'covers.json'
UA = 'TheVaultCollectionTracker/0.1 (personal project)'
SIZE = 500
ACCEPT = 0.86
EDITION_WORDS = r'remaster\w*|deluxe|anniversary|expanded|edition|bonus|reissue|live|mono|stereo|\d+(st|nd|rd|th)'
ARTISTS = {'dead': ('grateful dead',), 'phish': ('phish',)}
_last = {}
FAILED = {}  # source -> lookups that gave up (rate limits, timeouts), so a report can say what it missed
_pace = threading.Lock()
_write = threading.Lock()


def get(url, kind, gap, raw=False):
    """Polite GET: at most one request per `gap` seconds per source, a few retries on rate limits."""
    for attempt in range(4):
        with _pace:
            slot = max(time.time(), _last.get(kind, 0) + gap)
            _last[kind] = slot
        if slot > time.time():
            time.sleep(slot - time.time())
        try:
            req = urllib.request.Request(url, headers={'User-Agent': UA, 'Accept': '*/*'})
            with urllib.request.urlopen(req, timeout=30) as r:
                body = r.read()
            return body if raw else json.loads(body)
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            if e.code in (403, 429, 503):
                time.sleep(10 * (attempt + 1))
                continue
            return None
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError):
            time.sleep(3)
    FAILED[kind] = FAILED.get(kind, 0) + 1
    return None


def norm(s):
    s = unicodedata.normalize('NFKD', s).encode('ascii', 'ignore').decode().lower()
    s = s.replace('&', ' and ')
    s = re.sub(r'[\(\[][^\)\]]*(' + EDITION_WORDS + r')[^\)\]]*[\)\]]', ' ', s)
    s = re.sub(r'\bvolume\b|\bvol\b\.?', ' vol ', s)
    s = re.sub(r'\bno\.|\bnumber\b', ' no ', s)
    s = re.sub(r'\bcd\b', 'disc', s)  # "Bonus CD" here is "Bonus Disc" on MusicBrainz
    s = re.sub(r"[^a-z0-9 ]+", ' ', s.replace("'", ''))
    return ' '.join(s.split())


def numbers(s):
    return set(re.findall(r'\d+', norm(s)))


def score(want, got):
    """Similarity of two titles, 0 to 1. Numbers in the wanted title must all appear in the candidate,
    so Dave's Picks Vol. 4 never matches Vol. 48."""
    if not numbers(want) <= numbers(got):
        return 0.0
    a, b = norm(want), norm(got)
    if ('bonus' in a.split()) != ('bonus' in b.split()):
        return 0.0  # a bonus disc never takes its album's cover, and an album never takes a bonus disc's
    r = SequenceMatcher(None, a, b).ratio()
    r = max(r, SequenceMatcher(None, ' '.join(sorted(a.split())), ' '.join(sorted(b.split()))).ratio())  # same words, other order
    if b.startswith(a) and len(a) >= 6:
        r = max(r, 0.9)
    return r


def artist_ok(t, name):
    name = name.lower()
    if t['slugKey'] == 'dylan-and-the-dead':
        return 'dylan' in name
    return any(a in name for a in ARTISTS[t['band']])


def from_caa(t):
    band = 'Grateful Dead' if t['band'] == 'dead' else 'Phish'
    if t['slugKey'] == 'dylan-and-the-dead':
        band = 'Bob Dylan'
    title = re.sub(r'["\\]', ' ', t['title'])
    # The exact phrase first; then the title's words in any order, because MusicBrainz punctuates and
    # names things its own way ("Dave’s Picks, Bonus Disc 2012" for "Dave's Picks Bonus CD 2012").
    # Words with an apostrophe are left out: the search index splits them its own way.
    plain = ' '.join(w for w in title.split() if not re.search(r"['\u2019]", w))
    words = ' AND '.join(w for w in norm(plain).split() if w not in ('disc', 'vol', 'no', 'the', 'and', 'of'))
    rgs = []
    for q in (f'releasegroup:"{title}" AND artist:"{band}"', f'releasegroup:({words}) AND artist:"{band}"'):
        data = get(f'https://musicbrainz.org/ws/2/release-group/?query={urllib.parse.quote(q)}&fmt=json&limit=15', 'mb', 1.2)
        rgs += (data or {}).get('release-groups', [])
        if any(score(t['title'], rg['title']) >= ACCEPT for rg in rgs):
            break
    best = None
    for rg in rgs:
        credit = ' '.join(c.get('name', '') for c in rg.get('artist-credit', []) if isinstance(c, dict))
        single = rg.get('primary-type') in ('Single', 'EP')
        if not artist_ok(t, credit) or single != (t.get('series') == 'Singles'):
            continue  # singles share titles with albums and grab the wrong art; Extras singles want only singles
        s = score(t['title'], rg['title'])
        if s >= ACCEPT and (not best or s > best[0]):
            best = (s, rg)
    if not best:
        return None
    s, rg = best
    img = get(f'https://coverartarchive.org/release-group/{rg["id"]}/front-500', 'caa', 1.0, raw=True)
    if not img:
        return None
    return {'source': 'caa', 'sourceUrl': f'https://musicbrainz.org/release-group/{rg["id"]}',
            'matched': rg['title'], 'score': round(s, 3)}, img


def from_apple(t):
    band = 'grateful dead' if t['band'] == 'dead' else 'phish'
    entities = ['album']
    if formats(t) == ['dvd']:
        entities = ['movie', 'musicVideo', 'album']
    best = None
    for entity in entities:
        q = urllib.parse.urlencode({'term': f'{band} {t["title"]}', 'entity': entity, 'limit': 25, 'country': 'US'})
        data = get(f'https://itunes.apple.com/search?{q}', 'apple', 3.2)
        for a in (data or {}).get('results', []):
            name = a.get('collectionName') or a.get('trackName') or ''
            if entity == 'album' and not artist_ok(t, a.get('artistName', '')):
                continue
            s = score(t['title'], name)
            if entity != 'album':
                s -= 0.04  # films need a cleaner title match, there is no artist check
            if re.search(r'deluxe|anniversary|expanded', name, re.I) and not re.search(r'deluxe|anniversary|expanded', t['title'], re.I):
                s -= 0.03  # prefer the original edition's art when both exist
            if s >= ACCEPT and (not best or s > best[0]):
                best = (s, a, name)
        if best:
            break
    if not best:
        return None
    s, a, name = best
    art = a.get('artworkUrl100', '').replace('100x100bb', '600x600bb')
    img = art and get(art, 'apple-img', 0.5, raw=True)
    if not img:
        return None
    return {'source': 'apple', 'sourceUrl': a.get('collectionViewUrl') or a.get('trackViewUrl') or '',
            'matched': name, 'score': round(s, 3)}, img


def from_drygoods(t):
    for page in t.get('sources', []):
        if 'drygoods.phish.com' not in page:
            continue
        html = get(page, 'drygoods', 2.0, raw=True)
        if not html:
            continue
        m = re.search(rb'<meta[^>]+property="og:image"[^>]+content="([^"]+)"', html)
        if not m:
            continue
        url = m.group(1).decode()
        url = 'https:' + url if url.startswith('//') else url.replace('http://', 'https://', 1)
        img = get(url, 'drygoods-img', 0.5, raw=True)
        title = re.search(rb'<meta[^>]+property="og:title"[^>]+content="([^"]+)"', html)
        if title and b'Official Phish Music' in title.group(1):
            continue  # the product page is gone and redirects to the store front banner
        if img:
            return {'source': 'drygoods', 'sourceUrl': page, 'art': url,
                    'matched': htmllib.unescape(title.group(1).decode()) if title else '', 'score': None}, img
    return None


def save(slug, img):
    im = Image.open(io.BytesIO(img)).convert('RGB')
    w, h = im.size
    side = min(w, h)
    im = im.crop(((w - side) // 2, (h - side) // 2, (w + side) // 2, (h + side) // 2)).resize((SIZE, SIZE), Image.LANCZOS)
    COVERS.mkdir(exist_ok=True)
    im.save(COVERS / f'{slug}.webp', 'WEBP', quality=80, method=6)
    return f'/covers/{slug}.webp'


def owned(t):
    return any(status(t, f) == 'have' for f in formats(t))


def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    redo = '--redo' in sys.argv
    index = json.loads(INDEX.read_text()) if INDEX.exists() else {}
    # Circulating DVDs have no commercial cover. A bonus disc with coverFrom is still searched for its own
    # sleeve, and shows its album's cover until one is found and approved.
    titles = [t for t in load()['titles'] if t['grp'] != 'circulating']
    if args:
        titles = [t for t in titles if t['slugKey'] in args]
    titles.sort(key=lambda t: (not owned(t), t['band'], t['concertSort'] or str(t['releaseYear'])))
    todo = []
    for t in titles:
        prev = index.get(t['slugKey'], {})
        generated = prev.get('source') == 'generated'  # drawn by tools/generate_covers.js: real art replaces it
        if prev.get('review') == 'approved' and not generated:
            continue
        if not redo and not args and not generated and (prev.get('file') or prev.get('review') in ('none', 'rejected')):
            continue
        todo.append(t)
    done = {'hit': 0, 'miss': 0}

    def work(t):
        slug = t['slugKey']
        if t['grp'] == 'extra':  # sleeves only from the cover archive: store art for a single is a modern digital tile
            found = from_caa(t) or (t['band'] == 'phish' and from_drygoods(t))
        else:
            found = from_caa(t) or from_apple(t) or (t['band'] == 'phish' and from_drygoods(t))
        prev = index.get(slug, {})
        no = set(prev.get('declined', [])) | {prev.get('rejectedReal', {}).get('triedSource')}
        if found and found[0]['sourceUrl'] in no:
            found = None  # Bobby already said no to this art
        with _write:
            if found:
                meta, img = found
                index[slug] = {**meta, 'file': save(slug, img), 'review': 'auto', 'owned': owned(t)}
                done['hit'] += 1
            elif index.get(slug, {}).get('source') != 'generated':  # no real art: a generated cover stays
                index[slug] = {'review': 'none', 'owned': owned(t), **({'declined': prev['declined']} if prev.get('declined') else {})}
                done['miss'] += 1
            INDEX.write_text(json.dumps(dict(sorted(index.items())), indent=1, ensure_ascii=False) + '\n')
            n = done['hit'] + done['miss']
            print(f'[{n}/{len(todo)}] {"ok  " if found else "MISS"} {t["title"]}'
                  + (f'  <- {found[0]["source"]}: {found[0]["matched"]} ({found[0]["score"]})' if found else ''), flush=True)

    with ThreadPoolExecutor(4) as pool:
        list(pool.map(work, todo))
    print(f'done: {done["hit"]} found, {done["miss"]} not found')


if __name__ == '__main__':
    main()
