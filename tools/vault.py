"""Shared Vault rules for the Python tools. app.js implements the same math; check_counts.py keeps them honest."""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
CATALOG = ROOT / 'data' / 'catalog.json'

# Groups that never touch official completion math.
NON_OFFICIAL = {'unofficial', 'bootleg', 'find', 'extra'}
# Groups shown in the tan Unofficial strip.
UNOFFICIAL_STRIP = {'unofficial', 'bootleg'}
# Personal fields kept out of the public catalog. They live in the owner's browser storage.
PERSONAL = ('pricePaid', 'dateAcquired', 'condition', 'userNotes')


def formats(t):
    return [m for m in t['mediums'].split(',') if m]


def status(t, fmt):
    # Extras carry pressing slots x1 to x8, each with its own <slot>Status field.
    return {'cd': t['cdStatus'], 'vinyl': t['vinylStatus'], 'dvd': t['status']}.get(fmt) or t[f'{fmt}Status']


def counts(titles):
    out = {'slots': 0, 'have': 0, 'band': {}, 'format': {}, 'unofficial_have': 0, 'unofficial_hunting': 0,
           'extras_have': 0, 'extras_hunting': 0, 'extras_slots': 0,
           'single': {'have': 0, 'slots': 0}, 'bonus': {'have': 0, 'slots': 0}}
    for t in titles:
        if t.get('isCustom'):  # your finds never count
            continue
        if t['grp'] in UNOFFICIAL_STRIP:
            sts = [status(t, f) for f in formats(t)]
            if 'have' in sts:
                out['unofficial_have'] += 1
            elif any(s in ('need', 'ordered') for s in sts):
                out['unofficial_hunting'] += 1
        if t['grp'] == 'extra':  # singles and bonus discs: counted by pressing, in their own strip
            for f in formats(t):
                s = status(t, f)
                if s not in ('skip', 'na'):
                    out['extras_slots'] += 1
                    out['extras_have' if s == 'have' else 'extras_hunting'] += 1
                    k = out['single' if t.get('type') == 'single' else 'bonus']  # each has its own header pill
                    k['slots'] += 1
                    k['have'] += s == 'have'
        if t['grp'] in NON_OFFICIAL:
            continue
        for f in formats(t):
            s = status(t, f)
            if s in ('skip', 'na'):
                continue
            b = out['band'].setdefault(t['band'], {'slots': 0, 'have': 0})
            k = out['format'].setdefault(f'{t["band"]}-{f}', {'slots': 0, 'have': 0})
            for bucket in (out, b, k):
                bucket['slots'] += 1
                bucket['have'] += s == 'have'
    return out


def load():
    return json.loads(CATALOG.read_text())
