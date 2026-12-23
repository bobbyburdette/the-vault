'use strict';
// The Vault. Catalog facts come from /data/catalog.json; your tracking edits live in browser storage
// on top of it, keyed by slugKey, so a catalog update never overwrites what you changed.

const STORE_KEY = 'vault-v1';
// Same rules as tools/vault.py. tools/check_counts.py guards the numbers.
const NON_OFFICIAL = new Set(['unofficial', 'bootleg', 'find', 'extra']);
const UNOFFICIAL_STRIP = new Set(['unofficial', 'bootleg']);
const STATUS_FIELD = { cd: 'cdStatus', vinyl: 'vinylStatus', dvd: 'status' };
// Extras (singles and bonus discs) carry their own pressings: slots x1 to x8, each with a label and a status.
const XSLOTS = ['x1', 'x2', 'x3', 'x4', 'x5', 'x6', 'x7', 'x8'];
for (const x of XSLOTS) STATUS_FIELD[x] = `${x}Status`;

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const formats = t => t.mediums.split(',').filter(Boolean);
const statusOf = (t, f) => t[STATUS_FIELD[f]];

// Fields you own. Everything else in a title is catalog fact and comes from the repo.
const TRACKING = ['cdStatus', 'vinylStatus', 'status', ...XSLOTS.map(x => `${x}Status`), 'cdEdition', 'vinylEdition', 'editionOwned',
  'condition', 'pricePaid', 'dateAcquired', 'priorityUser', 'userNotes'];
const STATUSES = ['have', 'need', 'ordered', 'skip'];
let CATALOG, STORE, COVERS, BASE;

function loadStore() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY));
    if (s && typeof s.tracking === 'object') return { custom: [], dirty: {}, findsDirty: false, ...s };
  } catch {}
  return { tracking: {}, custom: [], dirty: {}, findsDirty: false, lastExport: null, lastSync: null, updated: null };
}

function saveStore() {
  STORE.updated = new Date().toISOString();
  try { localStorage.setItem(STORE_KEY, JSON.stringify(STORE)); return true; }
  catch { toast('Could not save in this browser. Export now so nothing is lost.'); return false; }
}

// Catalog titles with your edits applied, plus your custom finds.
function merged(catalog, store) {
  const titles = catalog.titles.map(t => ({ ...t, ...(store.tracking[t.slugKey] || {}) }));
  return titles.concat(store.custom || []);
}

function counts(titles) {
  const c = { slots: 0, have: 0, band: {}, format: {}, unofficialHave: 0, unofficialHunting: 0, extrasHave: 0, extrasHunting: 0, extrasSlots: 0, single: { have: 0, slots: 0 }, bonus: { have: 0, slots: 0 } };
  for (const t of titles) {
    // Your finds never count, in official math or the unofficial strip, whatever grp they carry.
    if (t.isCustom) continue;
    if (UNOFFICIAL_STRIP.has(t.grp)) {
      const sts = formats(t).map(f => statusOf(t, f));
      if (sts.includes('have')) c.unofficialHave++;
      else if (sts.some(s => s === 'need' || s === 'ordered')) c.unofficialHunting++;
    }
    if (t.grp === 'extra') {  // counted by pressing, in their own strip
      for (const f of formats(t)) {
        const s = statusOf(t, f);
        if (s === 'skip' || s === 'na') continue;
        c.extrasSlots++;
        if (s === 'have') c.extrasHave++; else c.extrasHunting++;
        const k = c[t.type === 'single' ? 'single' : 'bonus'];  // singles and bonus discs each get a pill
        k.slots++; k.have += s === 'have';
      }
    }
    if (NON_OFFICIAL.has(t.grp)) continue;
    for (const f of formats(t)) {
      const s = statusOf(t, f);
      if (s === 'skip' || s === 'na') continue;
      const b = c.band[t.band] ||= { slots: 0, have: 0 };
      const k = c.format[`${t.band}-${f}`] ||= { slots: 0, have: 0 };
      for (const bucket of [c, b, k]) { bucket.slots++; bucket.have += s === 'have'; }
    }
  }
  return c;
}

const pct = (have, slots) => (slots ? (100 * have / slots) : 0);
const setText = (key, value) => $$(`[data-count="${key}"]`).forEach(el => { el.textContent = value; });

function renderHeader(c) {
  const dead = c.band.dead || { have: 0, slots: 0 }, phish = c.band.phish || { have: 0, slots: 0 };
  setText('dead-have', dead.have);
  // Each count says what it counts: official CDs, LPs and DVDs (one per format), bootleg titles, single pressings, bonus discs.
  const of = (have, slots) => `of ${slots} · ${Math.round(pct(have, slots))}%`;
  setText('dead-of', of(dead.have, dead.slots));
  setText('phish-have', phish.have);
  setText('phish-of', of(phish.have, phish.slots));
  // Band cards: one chip per format the band has, owned of total.
  for (const b of ['dead', 'phish']) $(`[data-fmts="${b}"]`).innerHTML = ['cd', 'vinyl', 'dvd'].map(f => {
    const v = c.format[`${b}-${f}`];
    const name = f === 'vinyl' ? 'LP' : FORMAT_NAMES[f];
    return v && v.slots ? `<button type="button" data-fmt="${f}" data-tile="${b}-${f}" aria-label="Show your ${BAND_NAMES[b]} ${name}s">${name} <i><b>${v.have}</b>/${v.slots}</i></button>` : '';
  }).join('');
  $$('[data-tile]').forEach(el => el.classList.toggle('on', tileOn(el.dataset.tile)));  // chips are redrawn, so mark the one that is on
  setText('official-have', c.have);
  setText('official-of', `of ${c.slots} official CDs, LPs and DVDs · ${Math.round(pct(c.have, c.slots))}%`);
  const unoff = c.unofficialHave + c.unofficialHunting;
  setText('unofficial-have', c.unofficialHave);
  setText('unofficial-of', `of ${unoff} titles`);
  setText('singles-have', c.single.have);
  setText('singles-of', `of ${c.single.slots} pressings`);
  setText('bonus-have', c.bonus.have);
  setText('bonus-of', `of ${c.bonus.slots}`);
  setText('official-line', `${c.have} of ${c.slots}`);
  const fill = (k, have, slots) => { $(`[data-fill="${k}"]`).style.width = (have ? Math.max(pct(have, slots), 1.5) : 0) + '%'; };  // a sliver shows for 1 or 2
  fill('dead', dead.have, dead.slots);
  fill('phish', phish.have, phish.slots);
}

const FORMAT_NAMES = { cd: 'CD', vinyl: 'Vinyl', dvd: 'DVD' };
const BAND_NAMES = { dead: 'Dead', phish: 'Phish' };

function renderAppendix(catalog, c) {
  $('#fmt-grid').innerHTML = ['dead', 'phish'].flatMap(b => ['cd', 'vinyl', 'dvd'].map(f => {
    const v = c.format[`${b}-${f}`] || { have: 0, slots: 0 };
    return `<span class="fmt ${b}"><em>${BAND_NAMES[b]} ${FORMAT_NAMES[f]}</em><b>${v.have}</b> of ${v.slots}</span>`;
  })).join('');

  const esc = s => String(s).replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  const left = [...(catalog.excluded || []), ...(catalog.unmatched || [])];
  $('#excluded').innerHTML = left.map(x => `<li><b>${esc(x.title)}</b>. ${esc(x.reason)}</li>`).join('');

  const hosts = {};
  for (const t of catalog.titles) for (const s of t.sources || []) {
    try { const h = new URL(s).hostname.replace(/^www\./, ''); hosts[h] = (hosts[h] || 0) + 1; } catch {}
  }
  const top = Object.entries(hosts).sort((a, b) => b[1] - a[1]).slice(0, 6);
  $('#sources-line').textContent = `Catalog facts are sourced per title. Most cited: ${top.map(([h, n]) => `${h} (${n})`).join(', ')}.`;
}

// Divider EQ: fill each side with bars, colored along its band gradient, each pulsing on its own timing.
const DEAD_STOPS = ['#f5222d', '#ff5a63', '#f7f1e1', '#4a82ff'];
const PHISH_STOPS = ['#7b2ff7', '#c86dd7', '#ff7ad9', '#ffd166', '#6ee7a0', '#4cc9f0'];

function mix(stops, t) {
  const seg = Math.min(stops.length - 2, Math.floor(t * (stops.length - 1)));
  const local = t * (stops.length - 1) - seg;
  const [a, b] = [stops[seg], stops[seg + 1]].map(h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)));
  return `rgb(${a.map((v, i) => Math.round(v + (b[i] - v) * local)).join(',')})`;
}

function drawEq() {
  let seed = 7;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (const [sel, stops] of [['.eq-dead', DEAD_STOPS], ['.eq-phish', PHISH_STOPS]]) {
    const el = $(sel);
    if (!el) continue;
    const bar = innerWidth <= 650 ? 4 : 6;
    const n = Math.max(4, Math.floor(el.clientWidth / bar));
    const html = [];
    for (let i = 0; i < n; i++) {
      // t runs 0 at the outer edge to 1 at the record for Dead, 0 at the record outward for Phish.
      const t = n === 1 ? 0 : i / (n - 1);
      const color = mix(stops, t);
      const nearRecord = sel === '.eq-dead' ? t : 1 - t;
      const hi = (0.35 + 0.65 * (0.4 + 0.6 * nearRecord) * (0.55 + 0.45 * rand())).toFixed(2);
      const lo = (0.12 + 0.18 * rand()).toFixed(2);
      const d = (0.45 + 0.75 * rand()).toFixed(2);
      html.push(`<i style="--c:${color};--hi:${hi};--lo:${lo};--d:${d}s;--delay:-${(rand() * 2).toFixed(2)}s"></i>`);
    }
    el.innerHTML = html.join('');
  }
}

let eqWidth = 0;
addEventListener('resize', () => { if (innerWidth !== eqWidth) { eqWidth = innerWidth; drawEq(); } });

// Board: cards, search, band and owned toggles, Filters panel, sort. State lives in the URL query.
const FMT = { cd: 'CD', vinyl: 'LP', dvd: 'DVD' };
const fmtLabel = (t, f) => FMT[f] || t[`${f}Label`] || f;
const isExtra = t => t.grp === 'extra';
const SERIES = [
  ['any', 'Any', () => true],
  ['studio', 'Studio', t => t.grp === 'studio'],
  ['live', 'Live albums', t => t.grp === 'live'],
  ['dicks', "Dick's Picks", t => t.series === "Dick's Picks"],
  ['daves', "Dave's Picks", t => t.series === "Dave's Picks"],
  ['roadtrips', 'Road Trips', t => t.series === 'Road Trips'],
  ['vault', 'View from the Vault', t => t.series === 'View from the Vault'],
  ['livephish', 'Live Phish', t => t.series === 'Live Phish CD series'],
  ['lponlp', 'LP on LP', t => t.series === 'LP on LP'],
  ['comp', 'Compilations and boxes', t => t.grp === 'compilation'],
  ['films', 'Films and docs', t => t.grp === 'official' || t.grp === 'documentary'],
];
const FORMATS = [['all', 'All'], ['cd', 'CD'], ['vinyl', 'Vinyl'], ['dvd', 'DVD']];
const SORTS = [['year', 'Release year'], ['played', 'Date played'], ['priority', 'Priority'], ['acquired', 'Recently acquired'], ['title', 'Title']];
const PRIORITY = { must: 0, nice: 1, completist: 2 };
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const DEFAULTS = { q: '', band: 'all', own: '', fmt: 'all', series: 'any', sort: 'year', view: '' };
const state = { ...DEFAULTS };
let cards = [];

const esc = s => String(s ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
const norm = s => String(s ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[’']/g, '').replace(/[^a-z0-9]+/g, ' ');
const pad = n => String(n).padStart(2, '0');

// Best guess at when the music was played: concertSort, else the first date in the concert label, else the release year.
function playedKey(t) {
  if (t.concertSort) return t.concertSort;
  const m = /([A-Z][a-z]{2})[a-z]*\.? (\d{1,2})(?:[^,]*)?, (\d{4})/.exec(t.concertLabel || '');
  if (m && MONTHS[m[1].toLowerCase()]) return `${m[3]}-${pad(MONTHS[m[1].toLowerCase()])}-${pad(m[2])}`;
  return t.releaseYear ? `${t.releaseYear}-99` : '9999';
}

function subLine(t) {
  if (t.concertLabel) return t.concertLabel.split('. ')[0];
  if (t.venue) return t.venue;
  return t.type ? t.type[0].toUpperCase() + t.type.slice(1) : '';
}

function cardHtml(t, cover) {
  const unoff = UNOFFICIAL_STRIP.has(t.grp);
  const label = t.isCustom ? 'Your find' : isExtra(t) ? (t.series === 'Singles' ? 'Single' : 'Bonus disc') : unoff ? (t.grp === 'bootleg' ? 'Bootleg' : 'Unofficial') : (t.band === 'dead' ? 'Dead' : 'Phish');
  const chips = formats(t).map(f => {
    const s = statusOf(t, f), l = esc(fmtLabel(t, f));
    return `<span class="chip ${s}" title="${l}: ${s}">${s === 'have' ? '&#10003; ' : ''}${l}</span>`;
  }).join('');
  const art = cover
    ? `<div class="art"><img class="cover" src="${cover}?v=1" alt="" loading="lazy" decoding="async" width="500" height="500">${isExtra(t) ? `<span class="xbadge">${t.series === 'Singles' ? 'Single' : 'Bonus disc'}</span>` : ''}</div>`
    : tileHtml(t);
  return `<article class="card ${t.band}${unoff ? ' unofficial' : ''}${t.isCustom ? ' find' : ''}${isExtra(t) ? ' extra' : ''}" data-slug="${esc(t.slugKey)}" tabindex="0" role="button" aria-label="${esc(t.title)}, ${isOwner() ? 'open to edit' : 'open details'}">${art}<div class="body">
    <div class="meta"><span class="b">${label}</span><span>${t.releaseYear || ''}</span></div>
    <h3 class="title">${esc(t.title)}</h3><div class="sub">${esc(isExtra(t) ? extraLine(t) : subLine(t))}</div><div class="chips">${chips}</div></div></article>`;
}

// The drawn stand-in for a release with no cover, also used when a cover fails to load.
function tileHtml(t) {
  const bandName = t.band === 'dead' ? 'Grateful Dead' : 'Phish';
  return `<div class="tile"><span class="ts"><b>${bandName}</b><br>${esc(t.series && !/^Unofficial/.test(t.series) ? t.series : t.type)}</span><span class="tt">${esc(t.title)}</span></div>`;
}

const coverOf = slug => { const c = COVERS[slug]; return c && c.review === 'approved' && c.file; };
// The card line for an Extra: which release a bonus disc came with, or the single's note.
function extraLine(t) {
  const parent = t.coverFrom && BASE[t.coverFrom];
  // Sold on its own next to the album (Dry Goods exclusives) reads "Sold with", not "Came with".
  if (parent) return `${/sold/i.test(t.came || '') ? 'Sold with' : 'Came with'} ${parent.title}`;
  const sub = /distributed to (.+?) subscribers/i.exec(t.came || '');
  if (sub) return `Came with ${sub[1]} subscriptions`;
  return t.came || t.notes || '';
}

// A bonus disc shows the cover of the album it came with.
const artOf = t => coverOf(t.slugKey) || (t.coverFrom && coverOf(t.coverFrom));
const homeOf = t => t.isCustom ? 'finds' : isExtra(t) ? (t.series === 'Singles' ? 'singles' : 'bonus') : UNOFFICIAL_STRIP.has(t.grp) ? 'unofficial' : 'official';
const HOMES = ['official', 'finds', 'singles', 'bonus', 'unofficial'];

// Volume number for numbered series, read from the title: "Dave's Picks, Volume 12", "Road Trips Vol. 2 No. 3",
// "LP on LP 04", "View from the Vault IV", "Dead in Cornell Volume I". The family is the title before the number.
const ROMAN = { i: 1, v: 5, x: 10, l: 50 };
const roman = s => [...s.toLowerCase()].reduce((n, ch, i, a) => n + (ROMAN[ch] < (ROMAN[a[i + 1]] || 0) ? -ROMAN[ch] : ROMAN[ch]), 0);
const num = s => /^\d+$/.test(s) ? Number(s) : roman(s);
function volumeOf(title) {
  let m = /^(.*?)[,:]?\s+(?:Volume|Vol\.)\s+(\d+|[IVXL]+)\b(?:\s+No\.\s+(\d+))?/i.exec(title);
  if (m) return { family: norm(m[1]).trim(), n: num(m[2]) * 1000 + (m[3] ? Number(m[3]) : 0) };
  m = /^(LP on LP|View from the Vault)\s+(\d+|[IVXL]+)\b/i.exec(title);
  if (m) return { family: norm(m[1]).trim(), n: num(m[2]) * 1000 };
  return null;
}

// Release year order. Inside one year, a numbered series runs in volume order as a block, placed by the show date
// of its lowest volume that year; titles without a volume sit by show date.
let yearAnchor = new Map();
function prepYearSort(list) {
  yearAnchor = new Map();
  const low = new Map();
  for (const c of list) if (c.vol) {
    const k = `${c.t.releaseYear}|${c.vol.family}`, cur = low.get(k);
    if (!cur || c.vol.n < cur.vol.n) low.set(k, c);
  }
  for (const [k, c] of low) yearAnchor.set(k, c.played);
}
const yearKey = c => c.vol ? [yearAnchor.get(`${c.t.releaseYear}|${c.vol.family}`) || c.played, c.vol.family, c.vol.n] : [c.played, '', 0];
function sortCards(list) {
  if (state.sort === 'year') prepYearSort(cards);
  return list.sort(SORTERS[state.sort]);
}

function cardModel(t) {
  return {
    t, home: homeOf(t),
    text: norm([t.title, t.venue, t.concertLabel, t.series, t.came, ...formats(t).map(f => fmtLabel(t, f)), t.catalogNo, t.releaseLabel, t.label, t.highlights, t.releaseYear, t.userNotes, t.cdEdition, t.vinylEdition, t.editionOwned].join(' ')),
    played: playedKey(t),
    vol: volumeOf(t.title),
    priority: PRIORITY[t.priorityUser || t.prioritySuggested] ?? 3,
  };
}

function buildBoard(titles) {
  const homes = Object.fromEntries(HOMES.map(k => [k, $(`#grid-${k}`)]));
  const frag = Object.fromEntries(HOMES.map(k => [k, []]));
  cards = titles.map(t => {
    const c = cardModel(t);
    frag[c.home].push(cardHtml(t, artOf(t)));
    return c;
  });
  for (const k in homes) homes[k].innerHTML = frag[k].join('');
  const bySlug = new Map($$('.card[data-slug]').map(el => [el.dataset.slug, el]));
  cards.forEach(c => { c.el = bySlug.get(c.t.slugKey); });
}

function matches(c) {
  const t = c.t, s = state;
  if (s.band !== 'all' && t.band !== s.band) return false;
  const fmts = formats(t);
  const pool = s.fmt === 'all' ? fmts : fmts.includes(s.fmt) ? [s.fmt] : null;
  if (!pool) return false;
  const own = s.view || s.own;
  if (own === 'have' && !pool.some(f => statusOf(t, f) === 'have')) return false;
  if (own === 'need' && !pool.some(f => ['need', 'ordered'].includes(statusOf(t, f)))) return false;
  if (s.series !== 'any' && !SERIES.find(x => x[0] === s.series)[2](t)) return false;
  if (s.q) for (const w of norm(s.q).split(' ').filter(Boolean)) if (!c.text.includes(w)) return false;
  return true;
}

const SORTERS = {
  played: (a, b) => a.played.localeCompare(b.played),
  year: (a, b) => {
    const d = (a.t.releaseYear || 9999) - (b.t.releaseYear || 9999);
    if (d) return d;
    const [ka, kb] = [yearKey(a), yearKey(b)];
    return ka[0].localeCompare(kb[0]) || ka[1].localeCompare(kb[1]) || ka[2] - kb[2] || a.played.localeCompare(b.played);
  },
  priority: (a, b) => a.priority - b.priority || a.played.localeCompare(b.played),
  acquired: (a, b) => (b.t.dateAcquired || '').localeCompare(a.t.dateAcquired || '') || a.played.localeCompare(b.played),
  title: (a, b) => a.t.title.localeCompare(b.t.title),
};

function renderOpts() {
  const bandOk = t => state.band === 'all' || t.band === state.band;
  const opt = (group, key, label) => `<button type="button" class="opt${state[group] === key ? ' on' : ''}" data-${group}="${key}">${esc(label)}</button>`;
  $('[data-group="fmt"]').innerHTML = FORMATS.map(([k, l]) => opt('fmt', k, l)).join('');
  $('[data-group="series"]').innerHTML = SERIES.filter(([k, , fn]) => k === 'any' || k === state.series || cards.some(c => bandOk(c.t) && fn(c.t))).map(([k, l]) => opt('series', k, l)).join('');
  $('[data-group="sort"]').innerHTML = SORTS.filter(([k]) => k !== 'acquired' || isOwner()).map(([k, l]) => opt('sort', k, l)).join('');
}

// Have and Need lists: compact rows, grouped, built from the same filters as the board.
const PRIORITY_GROUP = { must: 'Must have', nice: 'Nice to have', completist: 'Completist' };

function listFormats(t, want) {
  const pool = state.fmt === 'all' ? formats(t) : formats(t).filter(f => f === state.fmt);
  return pool.filter(f => want.includes(statusOf(t, f)));
}

function listGroups(view) {
  const rows = sortCards(cards.filter(c => matches(c)));
  const groups = [];
  const add = (key, label, items, note) => { if (items.length) groups.push({ key, label, items, note }); };
  if (view === 'need') {
    const official = rows.filter(c => c.home === 'official');
    const ordered = official.filter(c => listFormats(c.t, ['ordered']).length);
    const rest = official.filter(c => !ordered.includes(c));
    add('ordered', 'On the way', ordered, 'Ordered');
    for (const k of ['must', 'nice', 'completist']) add(k, PRIORITY_GROUP[k], rest.filter(c => (c.t.priorityUser || c.t.prioritySuggested) === k));
    add('other', 'No priority', rest.filter(c => !PRIORITY_GROUP[c.t.priorityUser || c.t.prioritySuggested]));
    add('finds', 'Your finds, hunting', rows.filter(c => c.home === 'finds'), 'Not in official math');
    add('singles', 'Singles, hunting', rows.filter(c => c.home === 'singles'), 'Own count, by pressing');
    add('bonus', 'Bonus discs, hunting', rows.filter(c => c.home === 'bonus'), 'Own count');
    add('unofficial', 'Unofficial, hunting', rows.filter(c => c.home === 'unofficial'), 'Not in official math');
  } else {
    add('dead', 'Grateful Dead', rows.filter(c => c.home === 'official' && c.t.band === 'dead'));
    add('phish', 'Phish', rows.filter(c => c.home === 'official' && c.t.band === 'phish'));
    add('finds', 'Your finds', rows.filter(c => c.home === 'finds'), 'Not in official math');
    add('singles', 'Singles', rows.filter(c => c.home === 'singles'), 'Own count, by pressing');
    add('bonus', 'Bonus discs', rows.filter(c => c.home === 'bonus'), 'Own count');
    add('unofficial', 'Unofficial and bootlegs', rows.filter(c => c.home === 'unofficial'), 'Not in official math');
  }
  return groups;
}

function listRow(c, view) {
  const t = c.t, cover = artOf(t);
  const fmts = listFormats(t, view === 'need' ? ['need', 'ordered'] : ['have']);
  const chips = fmts.map(f => `<span class="chip ${statusOf(t, f)}">${statusOf(t, f) === 'have' ? '&#10003; ' : ''}${esc(fmtLabel(t, f))}</span>`).join('');
  const editions = view === 'have' ? fmts.map(f => EDITION_FIELD[f] && t[EDITION_FIELD[f]] && `<span><b>${FMT[f]}</b> ${esc(t[EDITION_FIELD[f]])}</span>`).filter(Boolean).join('') : '';
  const extra = view === 'have' ? [t.condition, t.pricePaid && `$${String(t.pricePaid).replace(/^\$/, '')}`, t.dateAcquired].filter(Boolean).map(esc).join(' · ') : '';
  return `<li class="lrow ${t.band}${c.home === 'unofficial' ? ' unofficial' : ''}${t.isCustom ? ' find' : ''}" data-slug="${esc(t.slugKey)}" tabindex="0" role="button" aria-label="${esc(t.title)}, ${isOwner() ? 'open to edit' : 'open details'}">
    ${cover ? `<img src="${cover}?v=1" alt="" loading="lazy" width="56" height="56">` : '<span class="lthumb"></span>'}
    <span class="lmain"><span class="ltitle">${esc(t.title)}</span><span class="lsub">${esc(subLine(t))}${t.releaseYear ? ` · ${t.releaseYear}` : ''}</span>
    ${editions ? `<span class="led">${editions}</span>` : ''}${extra ? `<span class="led">${extra}</span>` : ''}</span>
    <span class="chips">${chips}</span></li>`;
}

function renderList(view) {
  const groups = listGroups(view);
  const titles = groups.reduce((n, g) => n + g.items.length, 0);
  const slots = groups.reduce((n, g) => n + g.items.reduce((m, c) => m + listFormats(c.t, view === 'need' ? ['need', 'ordered'] : ['have']).length, 0), 0);
  $('#vlist').innerHTML = `
    <header class="lhead">
      <div><h2>${view === 'need' ? 'Need list' : 'Have list'}</h2>
      <p>${titles} title${titles === 1 ? '' : 's'} · ${slots} ${view === 'need' ? 'format' : 'cop'}${view === 'need' ? (slots === 1 ? '' : 's') + ' to find' : (slots === 1 ? 'y' : 'ies')}</p></div>
      <div class="lactions"><button type="button" data-copy>Copy as text</button><button type="button" data-view-back>Back to the board</button></div>
    </header>
    ${groups.map(g => `<section class="lgroup"><h3>${esc(g.label)} <span>${g.items.length}</span>${g.note ? `<em>${esc(g.note)}</em>` : ''}</h3>
      <ul>${g.items.map(c => listRow(c, view)).join('')}</ul></section>`).join('') || '<p class="empty">Nothing on this list with these filters.</p>'}`;
  return titles;
}

function listText(view) {
  const date = new Date().toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  const lines = [`The Vault, ${view === 'need' ? 'Need' : 'Have'} list (${date})`];
  for (const g of listGroups(view)) {
    lines.push('', g.label.toUpperCase());
    for (const c of g.items) {
      const t = c.t, fmts = listFormats(t, view === 'need' ? ['need', 'ordered'] : ['have']);
      const when = t.concertLabel ? t.concertLabel.split('. ')[0] : t.releaseYear;
      lines.push(`- ${t.title}${when && !t.title.includes(String(when)) ? ` (${when})` : ''}: ${fmts.map(f => fmtLabel(t, f) + (statusOf(t, f) === 'ordered' ? ' ordered' : '') + (view === 'have' && EDITION_FIELD[f] && t[EDITION_FIELD[f]] ? `, ${t[EDITION_FIELD[f]]}` : '')).join(' / ')}`);
    }
  }
  return lines.join('\n');
}

function apply({ push = true } = {}) {
  const listing = state.view === 'have' || state.view === 'need';
  $$('[data-tile]').forEach(b => b.classList.toggle('on', tileOn(b.dataset.tile)));
  $('#vlist').hidden = !listing;
  document.body.classList.toggle('listing', listing);
  $$('.quiet [data-view]').forEach(a => a.classList.toggle('on', a.dataset.view === state.view));
  $$('[data-own]').forEach(b => { b.disabled = listing; });
  if (listing) {
    const n = renderList(state.view);
    for (const id of [...HOMES.map(k => `grid-${k}`), 'finds', 'singles', 'bonus', 'unofficial']) $('#' + id).hidden = true;
    $('#empty').hidden = true;
    $('#result').textContent = `${state.view === 'need' ? 'Need' : 'Have'} list · ${n} title${n === 1 ? '' : 's'}`;
    const extra = ['fmt', 'series'].filter(k => state[k] !== DEFAULTS[k]).length + (state.sort !== DEFAULTS.sort ? 1 : 0);
    $('#fcount').textContent = extra || '';
    $$('[data-band]').forEach(b => b.classList.toggle('on', b.dataset.band === state.band));
    renderOpts();
    if (push) pushState();
    return;
  }
  const shown = Object.fromEntries(HOMES.map(k => [k, 0]));
  const order = sortCards([...cards]);
  for (const c of order) {
    const ok = matches(c);
    c.el.hidden = !ok;
    if (ok) shown[c.home]++;
    c.el.parentNode.appendChild(c.el);
  }
  const totals = Object.fromEntries(HOMES.map(k => [k, 0]));
  cards.forEach(c => totals[c.home]++);
  const filtered = Object.keys(DEFAULTS).some(k => k !== 'sort' && state[k] !== DEFAULTS[k]);
  const finds = n => totals.finds ? ` · ${n} find${n === 1 ? '' : 's'}` : '';
  const xtra = n => `${totals.singles ? ` · ${n.singles} single${n.singles === 1 ? '' : 's'}` : ''}${totals.bonus ? ` · ${n.bonus} bonus disc${n.bonus === 1 ? '' : 's'}` : ''}`;
  $('#result').textContent = filtered
    ? `Showing ${shown.official} of ${totals.official} official${finds(shown.finds)}${xtra(shown)} · ${shown.unofficial} unofficial`
    : `${totals.official} official${finds(totals.finds)}${xtra(totals)} · ${totals.unofficial} unofficial`;
  $('#empty').hidden = Object.values(shown).some(Boolean);
  for (const k of ['finds', 'singles', 'bonus', 'unofficial']) {
    $(`#${k}`).hidden = !shown[k];
    $(`#grid-${k}`).hidden = !shown[k];
  }
  $('#grid-official').hidden = !shown.official;
  $$('[data-band]').forEach(b => b.classList.toggle('on', b.dataset.band === state.band));
  $$('[data-own]').forEach(b => b.classList.toggle('on', b.dataset.own === state.own));
  const extra = ['fmt', 'series'].filter(k => state[k] !== DEFAULTS[k]).length + (state.sort !== DEFAULTS.sort ? 1 : 0);
  $('#fcount').textContent = extra || '';
  renderOpts();
  if (push) pushState();
}

function pushState() {
  const u = new URL(location.href);
  for (const k in DEFAULTS) {
    if (state[k] !== DEFAULTS[k]) u.searchParams.set(k, state[k]); else u.searchParams.delete(k);
  }
  history.replaceState(history.state, '', u);
}

// Count tiles: click one to see just what you have for that band (Official is both). Click again to clear.
// A tile is a band ('dead', 'phish', 'official' for both) or a band and a format chip ('dead-cd', 'phish-vinyl').
const tileOf = tile => { const [b, fmt = 'all'] = tile.split('-'); return { band: b === 'official' ? 'all' : b, fmt }; };
const tileOn = tile => { const { band, fmt } = tileOf(tile);
  return !state.view && state.own === 'have' && state.band === band && state.fmt === fmt && !state.q && state.series === DEFAULTS.series; };

// Top and Bottom pills, lower right. Top shows once you are about two screens down; Bottom shows once you
// start scrolling and hides when you are almost there. Both hide while a dialog is open.
function wireToTop() {
  const b = $('#totop'), d = $('#tobottom');
  let queued = false;
  const set = (el, show) => { el.classList.toggle('show', show); el.tabIndex = show ? 0 : -1; };
  const update = () => {
    queued = false;
    const open = ['#editor-wrap', '#import-wrap', '#add-wrap'].some(id => !$(id).hidden);
    const left = document.documentElement.scrollHeight - innerHeight - scrollY;
    set(b, scrollY > innerHeight * 2 && !open);
    set(d, scrollY > innerHeight / 2 && left > innerHeight * 1.5 && !open);
  };
  const queue = () => { if (!queued) { queued = true; requestAnimationFrame(update); } };
  addEventListener('scroll', queue, { passive: true });
  addEventListener('resize', queue);
  new MutationObserver(queue).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['hidden'] });
  b.addEventListener('click', () => {
    scrollTo({ top: 0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    $('.home').focus({ preventScroll: true });
  });
  d.addEventListener('click', () => {
    scrollTo({ top: document.documentElement.scrollHeight, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  });
  update();
}

function wireBoard() {
  const params = new URLSearchParams(location.search);
  for (const k in DEFAULTS) if (params.has(k)) state[k] = params.get(k);
  if (!SORTERS[state.sort]) state.sort = DEFAULTS.sort;
  if (!SERIES.some(s => s[0] === state.series)) state.series = 'any';
  const q = $('#q');
  q.value = state.q;
  let timer;
  q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => { state.q = q.value.trim(); apply(); }, 120); });
  document.addEventListener('keydown', e => {
    if (e.key === '/' && document.activeElement !== q && !/input|textarea/i.test(document.activeElement.tagName)) { e.preventDefault(); q.focus(); }
  });
  $('.counts').addEventListener('click', e => {
    const b = e.target.closest('[data-tile]');
    if (!b) return;
    const on = tileOn(b.dataset.tile);
    Object.assign(state, DEFAULTS, { sort: state.sort }, on ? {} : { ...tileOf(b.dataset.tile), own: 'have' });
    q.value = '';
    apply();
    if (!on) $('#board').scrollIntoView({ behavior: 'smooth' });
  });
  $('.cbar').addEventListener('click', e => {
    const b = e.target.closest('[data-band],[data-own]');
    if (!b) return;
    if (b.dataset.band) state.band = b.dataset.band;
    else state.own = state.own === b.dataset.own ? '' : b.dataset.own;
    apply();
  });
  const setView = v => {
    state.view = state.view === v ? '' : v;
    state.own = '';
    apply();
    $('#board').scrollIntoView({ behavior: 'auto' });
  };
  $('.quiet').addEventListener('click', e => {
    if (e.target.closest('[data-add]')) { e.preventDefault(); return openAdd(); }
    const a = e.target.closest('[data-view]');
    if (a) { e.preventDefault(); setView(a.dataset.view); }
  });
  $('#vlist').addEventListener('click', async e => {
    if (e.target.closest('[data-view-back]')) return setView(state.view);
    if (e.target.closest('[data-copy]')) {
      const text = listText(state.view);
      try { await navigator.clipboard.writeText(text); toast('Copied. Paste it into a text or a note.'); }
      catch {
        const ta = Object.assign(document.createElement('textarea'), { value: text });
        document.body.appendChild(ta); ta.select();
        const ok = document.execCommand('copy'); ta.remove();
        toast(ok ? 'Copied. Paste it into a text or a note.' : 'Copy did not work in this browser.');
      }
    }
  });
  if (!['', 'have', 'need'].includes(state.view)) state.view = '';
  const panel = $('#fpanel'), fbtn = $('#fbtn');
  const showPanel = open => { panel.hidden = !open; fbtn.setAttribute('aria-expanded', String(open)); };
  // Filters start open on wider screens. On a phone the open panel would fill most of the sticky bar, so it starts closed there.
  const panelDefault = () => showPanel(matchMedia('(min-width: 651px)').matches);
  panelDefault();
  // The panel sits under the sticky bar and scrolls with the page, so it never eats the screen while you browse.
  // Opening it from further down brings it into view.
  fbtn.addEventListener('click', () => {
    showPanel(panel.hidden);
    const bar = $('.bar-wrap').offsetHeight, top = panel.getBoundingClientRect().top;
    if (!panel.hidden && top < bar) window.scrollTo({ top: scrollY + top - bar - 8 });
  });
  panel.addEventListener('click', e => {
    const b = e.target.closest('.opt');
    if (!b) return;
    const [k, v] = Object.entries(b.dataset)[0];
    state[k] = v;
    apply();
  });
  // The logo goes home: board view, no search, filters and sort back to defaults, dialogs closed, top of the page.
  // Your saved tracking is untouched.
  $('.home').addEventListener('click', e => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button) return;
    e.preventDefault();
    closeEditor({ fromHistory: true });
    if (!$('#add-wrap').hidden) closeAdd();
    $('#import-wrap').hidden = true;
    Object.assign(state, DEFAULTS);
    q.value = '';
    panelDefault();
    history.replaceState(null, '', '/');
    apply({ push: false });
    window.scrollTo(0, 0);
  });
  const reset = () => { Object.assign(state, DEFAULTS, { sort: state.sort, view: state.view }); q.value = ''; apply(); };
  $('#clear').addEventListener('click', reset);
  // The Bootlegs, Singles and Bonus discs pills clear the filters and jump to their section.
  $('.counts').addEventListener('click', e => {
    const a = e.target.closest('[data-jump]');
    if (!a) return;
    e.preventDefault();
    Object.assign(state, DEFAULTS, { sort: state.sort, view: '' });
    q.value = '';
    apply();
    $('#' + a.dataset.jump).scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  });
}


// Editor: tap a card to change its tracking. Every change saves to browser storage right away.
const PRIORITIES = [['must', 'Must'], ['nice', 'Nice'], ['completist', 'Completist']];
const EDITION_FIELD = { cd: 'cdEdition', vinyl: 'vinylEdition', dvd: 'editionOwned' };
const STATUS_LABEL = { have: 'Have', need: 'Need', ordered: 'Ordered', skip: 'Skip' };
let editing = null, lastFocus = null;

const cardFor = slug => cards.find(c => c.t.slugKey === slug);

function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { el.hidden = true; }, 3200);
}

// Write one tracking field. A value equal to the catalog's is dropped from storage, so storage only holds your changes.
function setField(slug, field, value) {
  if (!isOwner() || !cardFor(slug)) return;
  writeField(slug, field, value);
  saveStore();
  refreshTitle(slug);
  queueSync();
}

// Change one field in the store without redrawing, so a batch (like Discogs) can redraw once.
function writeField(slug, field, value) {
  if (!isOwner()) return;
  if (STORE.custom.some(x => x.slugKey === slug)) {
    const i = STORE.custom.findIndex(x => x.slugKey === slug);
    STORE.custom[i] = { ...STORE.custom[i], [field]: value };
    STORE.findsDirty = true;
  } else {
    const t = STORE.tracking[slug] = { ...(STORE.tracking[slug] || {}) };
    if ((BASE[slug][field] ?? '') === value) delete t[field]; else t[field] = value;
    if (!Object.keys(t).length) delete STORE.tracking[slug];
    markDirty(slug, [field]);
  }
}

// Visitors see the published collection only. Edits saved in this browser stay put, untouched, and show again
// once you log in here.
function currentTitles() {
  return merged(CATALOG, isOwner() ? STORE : PUBLIC_VIEW);
}

function refreshTitle(slug) {
  const t = currentTitles().find(x => x.slugKey === slug);
  const i = cards.findIndex(c => c.t.slugKey === slug);
  const old = cards[i].el;
  const tmp = document.createElement('div');
  tmp.innerHTML = cardHtml(t, artOf(t));
  const el = tmp.firstElementChild;
  el.hidden = old.hidden;
  old.replaceWith(el);
  cards[i] = { ...cardModel(t), el };
  const c = counts(currentTitles());
  renderHeader(c);
  renderAppendix(CATALOG, c);
  renderDataBar();
  apply({ push: false });
  if (editing === slug) refreshEditor(slug);
}

function seg(name, options, value, extra = '') {
  return `<div class="seg ed-seg" role="radiogroup" aria-label="${esc(name)}">${options.map(([k, l]) =>
    `<button type="button" role="radio" aria-checked="${value === k}" class="${value === k ? 'on ' : ''}${k}" data-value="${k}" ${extra}>${esc(l)}</button>`).join('')}</div>`;
}

// Format toggles for a find. A find keeps at least one format.
function fmtToggles(on) {
  return `<div class="seg ed-seg" role="group" aria-label="Formats">${Object.entries(FMT).map(([f, l]) =>
    `<button type="button" aria-pressed="${on.includes(f)}" class="${on.includes(f) ? 'on' : ''}" data-fmt="${f}">${l}</button>`).join('')}</div>`;
}

// Change a find's formats. A newly added format starts as Have, since most finds are in hand.
function toggleFindFormat(slug, f) {
  const i = STORE.custom.findIndex(x => x.slugKey === slug);
  if (i < 0) return;
  const t = STORE.custom[i], now = formats(t);
  const next = now.includes(f) ? now.filter(x => x !== f) : Object.keys(FMT).filter(x => x === f || now.includes(x));
  if (!next.length) return toast('A find needs at least one format.');
  const patch = { mediums: next.join(',') };
  if (!now.includes(f) && !STATUSES.includes(t[STATUS_FIELD[f]])) patch[STATUS_FIELD[f]] = 'have';
  STORE.custom[i] = { ...t, ...patch };
  STORE.findsDirty = true;
  saveStore();
  queueSync();
  refreshTitle(slug);
}

function renderEditor(slug) {
  if (!isOwner()) return renderDetails(slug);
  const t = cardFor(slug).t, base = BASE[slug] || {};
  const cover = artOf(t);
  const facts = [
    ['Released', [t.releaseLabel || t.releaseYear, t.label].filter(Boolean).join(' · ')],
    ['Recorded', [t.concertLabel, t.venue].filter(Boolean).join(' · ')],
    ['Discs', [t.discs, t.runtime].filter(Boolean).join(' · ')],
    ['Catalog no.', t.catalogNo],
    ['Highlights', t.highlights],
    ['Why', t.why],
    ['Notes', t.notes],
    ['Bonus', t.bonus],
    ['Came with', t.came],
    ['Heads up', t.warning],
  ].filter(([, v]) => v);
  const unoff = UNOFFICIAL_STRIP.has(t.grp);
  const findDetails = t.isCustom ? `
      <section class="ed-group">
        <h3>Your find</h3>
        <div class="ed-find">
          <label class="ed-field ed-wide"><span>Title</span><input data-field="title" value="${esc(t.title)}" required></label>
          <label class="ed-field"><span>Year</span><input data-field="releaseYear" inputmode="numeric" value="${esc(t.releaseYear)}" placeholder="e.g. 1977"></label>
          <label class="ed-field ed-wide"><span>Recorded or where it came from</span><input data-field="concertLabel" value="${esc(t.concertLabel)}" placeholder="e.g. May 8, 1977, Barton Hall"></label>
        </div>
        <div class="ed-row">
          ${seg('Band', [['dead', 'Dead'], ['phish', 'Phish']], t.band, 'data-field="band"')}
          ${fmtToggles(formats(t))}
        </div>
      </section>` : '';
  $('#editor').innerHTML = `
    <div class="ed-x"><button type="button" class="ed-close" data-close aria-label="Close"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></button></div>
    <header class="ed-head ${t.band}${unoff ? ' unofficial' : ''}">
      ${cover ? `<img src="${cover}?v=1" alt="" width="120" height="120">` : `<div class="ed-tile"></div>`}
      <div>
        <p class="ed-eyebrow"><span class="b">${t.band === 'dead' ? 'Grateful Dead' : 'Phish'}</span>${unoff ? ' · Unofficial, not in official math' : ''}${t.isCustom ? ' · Your find' : ''}${isExtra(t) ? ` · ${t.type === 'single' ? 'Single' : 'Bonus disc'}, not in official math` : ''}</p>
        <h2 id="ed-title">${esc(t.title)}</h2>
        <p class="ed-sub">${esc(subLine(t))}${t.isCustom ? `${subLine(t) ? ' · ' : ''}Not counted in official math` : ''}</p>
      </div>
    </header>
    <div class="ed-body">${findDetails}
      <section class="ed-group">
        <h3>Status</h3>
        ${formats(t).map(f => `
          <div class="ed-format${isExtra(t) ? ' ed-pressing' : ''}">
            <div class="ed-fhead"><span class="ed-flabel">${esc(fmtLabel(t, f))}</span>${ebLinks(t, f)}</div>
            ${seg(`${esc(fmtLabel(t, f))} status`, STATUSES.map(k => [k, STATUS_LABEL[k]]), statusOf(t, f), `data-field="${STATUS_FIELD[f]}"`)}
            ${EDITION_FIELD[f] ? `<label class="ed-field ed-edition"><span>Edition owned</span><input data-field="${EDITION_FIELD[f]}" value="${esc(t[EDITION_FIELD[f]])}" placeholder="${f === 'vinyl' ? 'e.g. 2023 RSD 180g' : f === 'cd' ? 'e.g. 2001 HDCD reissue' : 'e.g. 2003 US 2-DVD'}"></label>` : ''}
          </div>`).join('')}
        ${dgLinks(t)}
      </section>
      <section class="ed-group ed-tracks" id="ed-tracks" hidden></section>
      <section class="ed-group ed-grid">
        <label class="ed-field"><span>Condition</span><input data-field="condition" list="conditions" value="${esc(t.condition)}" placeholder="e.g. VG+/VG"></label>
        <label class="ed-field"><span>Price paid</span><input data-field="pricePaid" inputmode="decimal" value="${esc(t.pricePaid)}" placeholder="$"></label>
        <label class="ed-field"><span>Date acquired</span><input data-field="dateAcquired" type="date" value="${esc(t.dateAcquired)}"></label>
      </section>
      <section class="ed-group">
        <h3>Priority</h3>
        ${seg('Priority', PRIORITIES, t.priorityUser || '', 'data-field="priorityUser"')}
        ${t.prioritySuggested && !t.priorityUser ? `<p class="ed-hint">Suggested: ${esc(t.prioritySuggested)}</p>` : ''}
      </section>
      <section class="ed-group">
        <label class="ed-field"><span>Your notes</span><textarea data-field="userNotes" rows="3">${esc(t.userNotes)}</textarea></label>
      </section>
      ${facts.length ? `<section class="ed-group ed-facts"><h3>About this release</h3><dl>${facts.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
        ${(t.sources || []).length ? `<p class="ed-sources">${t.sources.map(u => { try { return `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(new URL(u).hostname.replace(/^www\./, ''))}</a>`; } catch { return ''; } }).join('')}</p>` : ''}</section>` : ''}
      <footer class="ed-foot">
        <span>${syncKey() ? 'Saves here and syncs' : 'Saved in this browser'}</span>
        ${t.isCustom ? '<button type="button" class="ed-reset ed-delete" data-delete>Delete this find</button>' : ''}
      </footer>
    </div>`;
}

// What a visitor sees on tapping a card: the release, its status per format, and the catalog facts. Nothing to change.
function renderDetails(slug) {
  const t = cardFor(slug).t, cover = artOf(t);
  const unoff = UNOFFICIAL_STRIP.has(t.grp);
  const facts = [
    ['Released', [t.releaseLabel || t.releaseYear, t.label].filter(Boolean).join(' · ')],
    ['Recorded', [t.concertLabel, t.venue].filter(Boolean).join(' · ')],
    ['Discs', [t.discs, t.runtime].filter(Boolean).join(' · ')],
    ['Catalog no.', t.catalogNo],
    ['Highlights', t.highlights],
    ['Why', t.why],
    ['Notes', t.notes],
    ['Bonus', t.bonus],
    ['Came with', t.came],
    ['Heads up', t.warning],
  ].filter(([, v]) => v);
  const hunting = formats(t).some(f => statusOf(t, f) === 'need');
  $('#editor').innerHTML = `
    <div class="ed-x"><button type="button" class="ed-close" data-close aria-label="Close"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></button></div>
    <header class="ed-head ${t.band}${unoff ? ' unofficial' : ''}">
      ${cover ? `<img src="${cover}?v=1" alt="" width="120" height="120">` : `<div class="ed-tile"></div>`}
      <div>
        <p class="ed-eyebrow"><span class="b">${t.band === 'dead' ? 'Grateful Dead' : 'Phish'}</span>${unoff ? ' · Unofficial, not in official math' : ''}${isExtra(t) ? ` · ${t.type === 'single' ? 'Single' : 'Bonus disc'}, not in official math` : ''}</p>
        <h2 id="ed-title">${esc(t.title)}</h2>
        <p class="ed-sub">${esc(isExtra(t) ? extraLine(t) : subLine(t))}</p>
      </div>
    </header>
    <div class="ed-body ed-ro">
      <section class="ed-group">
        <h3>On the shelf</h3>
        <div class="ro-rows">${formats(t).map(f => { const s = statusOf(t, f); return `<div class="ro-row"><span class="chip ${s}">${s === 'have' ? '&#10003; ' : ''}${esc(fmtLabel(t, f))} · ${STATUS_LABEL[s] || s}</span>${ebLinks(t, f)}</div>`; }).join('')}</div>
        ${dgLinks(t, {})}
        ${hunting && t.priorityUser ? `<p class="ed-hint">Hunting priority: ${esc(PRIORITY_GROUP[t.priorityUser] || t.priorityUser)}</p>` : ''}
      </section>
      <section class="ed-group ed-tracks" id="ed-tracks" hidden></section>
      ${facts.length ? `<section class="ed-group ed-facts"><h3>About this release</h3><dl>${facts.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('')}</dl>
        ${(t.sources || []).length ? `<p class="ed-sources">${t.sources.map(u => { try { return `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(new URL(u).hostname.replace(/^www\./, ''))}</a>`; } catch { return ''; } }).join('')}</p>` : ''}</section>` : ''}
    </div>`;
}

// Track lists: one small file per title in data/tracks, built by tools/fetch_tracks.py from MusicBrainz.
// Loaded only when a panel opens. Dead songs link to their First Last Best page, single-show albums to the show.
const TRACKS = {}, TRACKS_V = 4;  // bump TRACKS_V after rebuilding data/tracks
let trackIndex = null;  // data/tracks/index.json: which titles have a track list, so no title asks for a file that is not there
const FLB = 'https://firstlastbest.com';
const BOX_DISCS = 6;  // more discs than this and each disc folds shut
const mmss = s => s ? `${Math.floor(s / 3600) ? `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}` : Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : '';
const flbDay = d => new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
function trackRows(g) {
  return `<ol class="tr-list">${g.t.map((r, i) => `<li><span class="tr-n">${i + 1}</span><span class="tr-t">${r.l
    ? `<a href="${FLB}/song/${esc(r.l)}/" target="_blank" rel="noopener">${esc(r.n)}</a>` : esc(r.n)}${r.g ? '<i class="tr-seg" title="Goes straight into the next song"> &gt;</i>' : ''}</span><span class="tr-s">${mmss(r.s)}</span></li>`).join('')}</ol>`;
}
function renderTracks(slug, data) {
  const box = $('#ed-tracks');
  if (!box || editing !== slug) return;
  const t = cardFor(slug).t;
  if (!data) {  // official titles say so; everything else just leaves the section out
    box.hidden = NON_OFFICIAL.has(t.grp) || t.isCustom;
    box.innerHTML = '<h3>Track list</h3><p class="ed-hint">Track list not found yet.</p>';
    return;
  }
  const total = g => g.t.reduce((a, r) => a + (r.s || 0), 0);
  const all = data.discs.reduce((a, g) => a + total(g), 0);
  const fold = data.discs.length > BOX_DISCS && data.discs.reduce((a, g) => a + g.t.length, 0) > 40;  // a 5LP with three songs a side stays open
  const head = g => `<span class="tr-gn">${esc(g.n)}</span>${g.title ? `<span class="tr-gt">${esc(g.title)}</span>` : ''}<span class="tr-gs">${fold ? `${g.t.length} track${g.t.length === 1 ? '' : 's'} · ` : ''}${mmss(total(g))}</span>`;
  const show = d => `<a class="tr-show" href="${FLB}/show/${d}/" target="_blank" rel="noopener">${flbDay(d)} on First Last Best <span aria-hidden="true">&rarr;</span></a>`;
  box.innerHTML = `<h3>Track list <span class="tr-meta">${(n => `${n} track${n === 1 ? '' : 's'}`)(data.discs.reduce((a, g) => a + g.t.length, 0))}${all ? ` · ${mmss(all)}` : ''}</span></h3>
    ${data.show ? show(data.show) : ''}
    ${data.discs.map(g => fold
      ? `<details class="tr-group"><summary>${head(g)}</summary>${g.show ? show(g.show) : ''}${trackRows(g)}</details>`
      : `<div class="tr-group">${data.discs.length > 1 ? `<p class="tr-head">${head(g)}</p>` : ''}${g.show ? show(g.show) : ''}${trackRows(g)}</div>`).join('')}
    <p class="tr-src">From <a href="${esc(data.url)}" target="_blank" rel="noopener">${esc(data.src)}</a>${data.from ? `, the ${esc(data.from)}` : ''}${data.note ? `. ${esc(data.note)}` : ''}</p>`;
  box.hidden = false;
}
// Redraws the panel and puts the track list back (it is loaded once, then kept).
function refreshEditor(slug) {
  const open = [...$$('#ed-tracks details')].map(d => d.open);
  renderEditor(slug);
  if (slug in TRACKS) { renderTracks(slug, TRACKS[slug]); $$('#ed-tracks details').forEach((d, i) => { d.open = !!open[i]; }); }
}
async function loadTracks(slug) {
  if (!(slug in TRACKS)) {
    try {
      trackIndex = trackIndex || fetch(`/data/tracks/index.json?v=${TRACKS_V}`).then(r => r.ok ? r.json() : Promise.reject()).then(a => new Set(a));
      const have = await trackIndex;
      const r = have.has(slug) ? await fetch(`/data/tracks/${encodeURIComponent(slug)}.json?v=${TRACKS_V}`) : null;
      TRACKS[slug] = r && r.ok ? await r.json() : null;
    } catch { trackIndex = null; return; }  // offline: leave the section out rather than say it does not exist
  }
  renderTracks(slug, TRACKS[slug]);
}

function openEditor(slug) {
  if (!cardFor(slug)) return;
  editing = slug;
  lastFocus = document.activeElement;
  renderEditor(slug);
  loadTracks(slug);
  const dlg = $('#editor-wrap');
  dlg.hidden = false;
  $('#editor').scrollTop = 0; // every album starts at the top, not where the last one was left
  document.body.classList.add('locked');
  requestAnimationFrame(() => dlg.classList.add('open'));
  $('#editor .ed-close').focus({ preventScroll: true });
  const u = new URL(location.href); u.searchParams.set('t', slug);
  if (history.state && history.state.vaultEditor) history.replaceState({ vaultEditor: true }, '', u);
  else history.pushState({ vaultEditor: true }, '', u);
}

function closeEditor({ fromHistory = false } = {}) {
  if (!editing) return;
  // Opened with its own history step: step back, and popstate finishes closing.
  if (!fromHistory && history.state && history.state.vaultEditor) { history.back(); return; }
  editing = null;
  const dlg = $('#editor-wrap');
  dlg.classList.remove('open');
  document.body.classList.remove('locked');
  setTimeout(() => { if (!editing) dlg.hidden = true; }, 200);
  const u = new URL(location.href); u.searchParams.delete('t'); history.replaceState(null, '', u);
  if (lastFocus && document.contains(lastFocus)) lastFocus.focus({ preventScroll: true });
}

function wireEditor() {
  const open = e => { const el = e.target.closest('.card[data-slug], .lrow[data-slug]'); if (el) openEditor(el.dataset.slug); };
  $('#board').addEventListener('click', open);
  $('#board').addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('.card[data-slug], .lrow[data-slug]')) { e.preventDefault(); open(e); } });
  const wrap = $('#editor-wrap');
  wrap.addEventListener('click', e => {
    if (e.target === wrap || e.target.closest('[data-close]')) return closeEditor();
    const fb = e.target.closest('[data-fmt]');
    if (fb) return toggleFindFormat(editing, fb.dataset.fmt);
    const del = e.target.closest('[data-delete]');
    if (del) {
      if (!del.classList.contains('armed')) {
        del.classList.add('armed');
        del.textContent = 'Tap again to delete';
        setTimeout(() => { if (document.contains(del)) { del.classList.remove('armed'); del.textContent = 'Delete this find'; } }, 4000);
        return;
      }
      const slug = editing, title = cardFor(slug).t.title;
      closeEditor();
      STORE.custom = STORE.custom.filter(x => x.slugKey !== slug);
      STORE.findsDirty = true;
      saveStore();
      rebuildAll();
      queueSync();
      return toast(`Deleted ${title}.`);
    }
    const b = e.target.closest('.ed-seg button');
    if (b) {
      const field = b.closest('.ed-seg').querySelector('[data-field]').dataset.field;
      const t = cardFor(editing).t;
      // Tapping the chosen priority again clears it; status always has a value.
      const value = field === 'priorityUser' && t.priorityUser === b.dataset.value ? '' : b.dataset.value;
      setField(editing, field, value);
    }
  });
  wrap.addEventListener('change', e => {
    const f = e.target.dataset.field;
    if (!f || !e.target.matches('input,textarea')) return;
    let v = e.target.value.trim();
    if (f === 'title' && !v) { e.target.value = cardFor(editing).t.title; return toast('A find needs a title.'); }
    if (f === 'releaseYear') v = /^\d{4}$/.test(v) ? Number(v) : '';
    setField(editing, f, v);
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !$('#add-wrap').hidden) closeAdd();
    else if (e.key === 'Escape' && editing) closeEditor();
    if (e.key === 'Tab' && editing) {
      const els = $$('#editor button, #editor input, #editor textarea, #editor a');
      if (!els.length) return;
      const first = els[0], last = els[els.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  });
  addEventListener('popstate', () => { if (editing && !(history.state && history.state.vaultEditor)) closeEditor({ fromHistory: true }); });
  const slug = new URLSearchParams(location.search).get('t');
  if (slug) openEditor(slug);
}

// Add a find: something you turned up that is not in the catalog. It lives in browser storage and
// in your export, gets its own section, and never counts toward official math.
const add = { band: 'dead', fmts: ['vinyl'], status: 'have' };
let addFocus = null;

function renderAdd() {
  $('#add-body').innerHTML = `
    <h2 id="add-title">Add a find</h2>
    <p>For something you turned up that is not in the catalog. It gets its own section and never counts toward the official numbers.</p>
    <form class="add-form" novalidate>
      <label class="ed-field"><span>Title</span><input name="title" required placeholder="e.g. Cornell 5/8/77 soundboard LP" autocomplete="off"></label>
      <div class="add-row">
        <div class="ed-field"><span>Band</span>${seg('Band', [['dead', 'Dead'], ['phish', 'Phish']], add.band, 'data-add-band')}</div>
        <div class="ed-field"><span>Formats</span>${fmtToggles(add.fmts)}</div>
      </div>
      <div class="add-row">
        <label class="ed-field"><span>Year</span><input name="year" inputmode="numeric" placeholder="e.g. 1977" autocomplete="off"></label>
        <label class="ed-field add-grow"><span>Recorded or where it came from</span><input name="recorded" placeholder="e.g. May 8, 1977, Barton Hall" autocomplete="off"></label>
      </div>
      <div class="ed-field"><span>Status</span>${seg('Status', [['have', 'Have it'], ['need', 'Hunting']], add.status, 'data-add-status')}</div>
      <p class="add-err" hidden></p>
      <div class="imp-actions"><button type="submit" class="imp-go">Add find</button><button type="button" data-add-cancel>Cancel</button></div>
    </form>`;
}

function openAdd() {
  if (!isOwner()) return;
  addFocus = document.activeElement;
  renderAdd();
  $('#add-wrap').hidden = false;
  document.body.classList.add('locked');
  $('#add-body [name="title"]').focus();
}

function closeAdd() {
  $('#add-wrap').hidden = true;
  if (!editing) document.body.classList.remove('locked');
  if (addFocus && document.contains(addFocus)) addFocus.focus();
}

function newSlug() {
  let s;
  do s = 'find-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  while (BASE[s] || STORE.custom.some(x => x.slugKey === s));
  return s;
}

function makeFind({ title, band, fmts, year, recorded, status }) {
  const t = {
    slugKey: newSlug(), isCustom: true, grp: 'find', type: 'Your find', band, title,
    releaseYear: /^\d{4}$/.test(year) ? Number(year) : '', concertLabel: recorded, mediums: fmts.join(','),
    added: new Date().toISOString().slice(0, 10),
  };
  for (const [f, field] of Object.entries(STATUS_FIELD)) t[field] = fmts.includes(f) ? status : 'na';
  for (const f of TRACKING) if (!(f in t)) t[f] = '';
  return t;
}

function wireAdd() {
  const wrap = $('#add-wrap');
  wrap.addEventListener('click', e => {
    if (e.target === wrap || e.target.closest('[data-add-cancel]')) return closeAdd();
    const fb = e.target.closest('[data-fmt]');
    if (fb) {
      const f = fb.dataset.fmt;
      const next = add.fmts.includes(f) ? add.fmts.filter(x => x !== f) : Object.keys(FMT).filter(x => x === f || add.fmts.includes(x));
      if (next.length) add.fmts = next;
      fb.parentNode.outerHTML = fmtToggles(add.fmts);
      return;
    }
    const b = e.target.closest('[data-add-band],[data-add-status]');
    if (b) {
      add['addBand' in b.dataset ? 'band' : 'status'] = b.dataset.value;
      b.parentNode.querySelectorAll('button').forEach(x => { x.classList.toggle('on', x === b); x.setAttribute('aria-checked', String(x === b)); });
    }
  });
  wrap.addEventListener('input', () => { const p = $('#add-body .add-err'); if (p) p.hidden = true; });
  wrap.addEventListener('submit', e => {
    e.preventDefault();
    const form = e.target, title = form.title.value.trim(), year = form.year.value.trim();
    const err = msg => { const p = $('.add-err', form); p.textContent = msg; p.hidden = false; };
    if (!title) { form.title.focus(); return err('Give it a title.'); }
    if (year && !/^\d{4}$/.test(year)) { form.year.focus(); return err('Year should be four digits, or leave it blank.'); }
    const t = makeFind({ title, band: add.band, fmts: add.fmts, year, recorded: form.recorded.value.trim(), status: add.status });
    STORE.custom.push(t);
    STORE.findsDirty = true;
    if (!saveStore()) { STORE.custom.pop(); return; }
    closeAdd();
    rebuildAll();
    queueSync();
    openEditor(t.slugKey);
    toast('Added to Your finds. Not counted in official math.');
  });
  wrap.addEventListener('keydown', e => {
    if (e.key !== 'Tab') return;
    const els = $$('#add-body button, #add-body input');
    const first = els[0], last = els[els.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
  });
}

// Sync. Optional, per device. A setup link (#k=<key>) saves a GitHub key in this browser. Then:
//  - status and priority edits publish to the public catalog (data/catalog.json in the site repo), so anyone
//    looking at the site sees what you have and need;
//  - everything personal (price, date, condition, notes, editions) and your finds sync to a private repo.
// Edits always save in the browser first. Sync runs a few seconds after you stop editing, when the page
// opens or comes back into view, and when the device comes back online. The key never leaves this browser
// except in requests to api.github.com.
const SYNC = { site: 'bobbyburdette/the-vault', catalog: 'data/catalog.json', data: 'bobbyburdette/the-vault-data', file: 'vault.json' };
const KEY_STORE = 'vault-key';
const PUBLISH = ['cdStatus', 'vinylStatus', 'status', ...XSLOTS.map(x => `${x}Status`), 'priorityUser'];
const PRIVATE = TRACKING.filter(f => !PUBLISH.includes(f));
const sync = { busy: false, again: false, timer: null, state: 'idle', note: '' };

const syncKey = () => { try { return localStorage.getItem(KEY_STORE); } catch { return null; } };
// Owner mode is a device logged in with your password. Everyone else browses read-only. The real lock is GitHub:
// nothing reaches your collection without the key, so this only decides what the page offers.
const isOwner = () => !!syncKey();
const PUBLIC_VIEW = { tracking: {}, custom: [] };
const syncDelay = () => Number(localStorage.getItem('vault-sync-delay')) || 20000;

function markDirty(slug, fields) {
  if (!fields.length) return;
  STORE.dirty ||= {};
  STORE.dirty[slug] = [...new Set([...(STORE.dirty[slug] || []), ...fields])];
}
const pendingCount = () => Object.keys(STORE.dirty || {}).length + (STORE.findsDirty || STORE.discogsDirty ? 1 : 0);

function takeSetupLink() {
  const m = /[#&]k=([\w-]+)/.exec(location.hash);
  if (!m) return false;
  try { localStorage.setItem(KEY_STORE, m[1]); } catch { return false; }
  history.replaceState(null, '', location.pathname + location.search);
  return true;
}

function queueSync(delay = syncDelay()) {
  if (!syncKey()) return;
  clearTimeout(sync.timer);
  sync.timer = setTimeout(syncNow, delay);
  renderDataBar();
}

// GitHub contents API. Text in and out is UTF-8; the API wants base64.
const b64encode = text => { const bytes = new TextEncoder().encode(text); let bin = ''; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(bin); };
const b64decode = b64 => new TextDecoder().decode(Uint8Array.from(atob(b64.replace(/\s/g, '')), ch => ch.charCodeAt(0)));

class SyncError extends Error { constructor(msg, status) { super(msg); this.status = status; } }

// Unchanged files come back as 304 with no body, so checking in costs almost nothing on a phone.
const ghCache = new Map();

async function gh(method, repo, path, body) {
  const headers = { Authorization: `Bearer ${syncKey()}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  if (body) headers['Content-Type'] = 'application/json';
  const id = `${repo}/${path}`, cached = ghCache.get(id);
  if (method === 'GET' && cached) headers['If-None-Match'] = cached.etag;
  let r;
  try { r = await fetch(`https://api.github.com/repos/${repo}/contents/${path}`, { method, headers, body: body && JSON.stringify(body), cache: 'no-store' }); }
  catch { throw new SyncError('offline', 0); }
  if (method === 'GET' && r.status === 304 && cached) return { sha: cached.sha, text: cached.text };
  if (r.status === 404 && method === 'GET') return null;
  if (!r.ok) throw new SyncError(`GitHub said ${r.status}`, r.status);
  const json = await r.json();
  if (method !== 'GET') { ghCache.delete(id); return json; }
  const keep = text => { const etag = r.headers.get('ETag'); if (etag) ghCache.set(id, { etag, sha: json.sha, text }); return { sha: json.sha, text }; };
  if (json.content) return keep(b64decode(json.content));
  // Files over 1 MB come back without content; ask for the raw bytes.
  const raw = await fetch(`https://api.github.com/repos/${repo}/contents/${path}`, { headers: { ...headers, Accept: 'application/vnd.github.raw' }, cache: 'no-store' });
  if (!raw.ok) throw new SyncError(`GitHub said ${raw.status}`, raw.status);
  return keep(await raw.text());
}

// Read, change, write, and start over if someone else wrote in between.
async function updateFile(repo, path, change, message) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const cur = await gh('GET', repo, path);
    const next = change(cur ? cur.text : null);
    if (next == null || (cur && next === cur.text)) return cur ? cur.text : null;
    try {
      await gh('PUT', repo, path, { message, content: b64encode(next), ...(cur ? { sha: cur.sha } : {}) });
      return next;
    } catch (e) {
      if (e.status !== 409 && e.status !== 422) throw e;
    }
  }
  throw new SyncError('Kept colliding with another save. Will try again.', 409);
}

const syncSig = () => JSON.stringify([STORE.tracking, STORE.custom, STORE.discogs, CATALOG.titles.map(t => PUBLISH.map(f => t[f]))]);
const titleOf = slug => (BASE[slug] && BASE[slug].title) || slug;

async function syncNow({ first = false } = {}) {
  if (!syncKey()) return;
  if (sync.busy) { sync.again = true; return; }
  if (!navigator.onLine) { sync.state = 'offline'; renderDataBar(); return; }
  clearTimeout(sync.timer);
  sync.busy = true; sync.state = 'syncing'; renderDataBar();
  const before = syncSig();
  try {
    // A device's first sync seeds the private copy if there is none yet. If there is one, the synced copy wins.
    if (first || !STORE.lastSync) {
      const existing = await gh('GET', SYNC.data, SYNC.file);
      if (!existing) { for (const [slug, t] of Object.entries(STORE.tracking)) markDirty(slug, Object.keys(t)); STORE.findsDirty = true; STORE.discogsDirty = !!STORE.discogs; }
      else if (!STORE.lastSync) { STORE.dirty = {}; STORE.findsDirty = false; STORE.discogsDirty = false; }
    }

    // Anything you change while this sync is on the network must survive it: if the local copy moves
    // before step 3, keep it, keep its dirty flags, and run again instead of adopting the remote copy.
    const localSig = () => JSON.stringify([STORE.tracking, STORE.custom, STORE.discogs, STORE.dirty, STORE.findsDirty, STORE.discogsDirty]);
    const snap = localSig();

    // 1. Public: status and priority.
    const dirty = STORE.dirty || {};
    const wanted = [];
    for (const [slug, fields] of Object.entries(dirty)) for (const f of fields) {
      if (!PUBLISH.includes(f) || !BASE[slug]) continue;
      wanted.push([slug, f, (STORE.tracking[slug] || {})[f] ?? BASE[slug][f] ?? '']);
    }
    const words = [...new Set(wanted.map(([slug]) => titleOf(slug)))];
    const message = words.length ? `Vault: update ${words.slice(0, 3).join(', ')}${words.length > 3 ? ` and ${words.length - 3} more` : ''}` : '';
    const catText = await updateFile(SYNC.site, SYNC.catalog, text => {
      if (!wanted.length || text == null) return null;
      const cat = JSON.parse(text), by = Object.fromEntries(cat.titles.map(t => [t.slugKey, t]));
      for (const [slug, f, v] of wanted) if (by[slug]) by[slug][f] = v;
      return JSON.stringify(cat, null, 1) + '\n';
    }, message);
    if (catText) {
      CATALOG = JSON.parse(catText);
      BASE = Object.fromEntries(CATALOG.titles.map(t => [t.slugKey, t]));
    }

    // 2. Private: everything else, plus your finds.
    const dataText = await updateFile(SYNC.data, SYNC.file, text => {
      const remote = text ? JSON.parse(text) : { tracking: {}, custom: [] };
      const tracking = remote.tracking || {};
      for (const [slug, fields] of Object.entries(dirty)) for (const f of fields) {
        if (!PRIVATE.includes(f)) continue;
        const v = (STORE.tracking[slug] || {})[f];
        if (v === undefined) { if (tracking[slug]) delete tracking[slug][f]; }
        else (tracking[slug] ||= {})[f] = v;
        if (tracking[slug] && !Object.keys(tracking[slug]).length) delete tracking[slug];
      }
      const out = { tracking, custom: STORE.findsDirty ? STORE.custom : (remote.custom || []), note: 'The Vault private data: personal fields and finds. Statuses live in the public catalog.' };
      const discogs = STORE.discogsDirty ? dgMerge(remote.discogs, STORE.discogs) : remote.discogs;
      if (discogs) out.discogs = discogs;
      return JSON.stringify(out, null, 1) + '\n';
    }, 'Vault sync');
    const remote = dataText ? JSON.parse(dataText) : { tracking: {}, custom: [] };

    // 3. This device now matches: public catalog plus the private layer, minus anything equal to the catalog.
    if (localSig() !== snap) {
      sync.again = true;
      STORE.lastSync = new Date().toISOString();
      saveStore();
      sync.state = 'idle'; sync.note = '';
      return;
    }
    const tracking = {};
    for (const [slug, t] of Object.entries(remote.tracking || {})) {
      if (!BASE[slug]) continue;
      for (const [f, v] of Object.entries(t)) if (PRIVATE.includes(f) && (BASE[slug][f] ?? '') !== v) (tracking[slug] ||= {})[f] = v;
    }
    STORE.tracking = tracking;
    STORE.custom = remote.custom || [];
    if (remote.discogs) STORE.discogs = remote.discogs;
    STORE.dirty = {};
    STORE.findsDirty = false;
    STORE.discogsDirty = false;
    STORE.lastSync = new Date().toISOString();
    saveStore();
    sync.state = 'idle'; sync.note = '';
    if (first) toast('This device is connected. Changes sync everywhere now.');
    checkLock();
    if (!dg.checked && dgToken()) { dg.checked = true; setTimeout(() => dgCheck({ quiet: true }), 0); }
  } catch (e) {
    if (e.status === 401 || e.status === 403) { sync.state = 'error'; sync.note = 'GitHub did not accept this login. The key behind your password may have expired and needs replacing.'; }
    else if (e.status === 404) { sync.state = 'error'; sync.note = 'The key works but cannot reach the repos. Check which repos it was given.'; }
    else if (e.status === 0 || !navigator.onLine) { sync.state = 'offline'; }
    else { sync.state = 'error'; sync.note = e.message; }
    if (sync.state !== 'error' || e.status === 409) sync.timer = setTimeout(syncNow, 60000);
  } finally {
    sync.busy = false;
    if (syncSig() !== before) {
      rebuildAll();
      // Never redraw the editor under someone mid-typing; it picks up the change when they move on.
      const typing = document.activeElement && document.activeElement.closest('#editor') && /input|textarea/i.test(document.activeElement.tagName);
      if (editing && cardFor(editing) && !typing) refreshEditor(editing);
    } else renderDataBar();
    if (sync.again) { sync.again = false; queueSync(500); }
  }
}

// Log in with a password. The sync key is stored in the public repo locked with your password
// (PBKDF2 then AES-GCM, done by the browser), so any device can unlock it by typing the password once.
// The lock is useless without the password; a long password matters because anyone can try guesses offline.
const LOCK = 'data/vault-lock.json', LOCK_ITER = 600000, PW_MIN = 12;
let lockState = null; // null unknown, true set, false not set yet
const toBytes = b64 => Uint8Array.from(atob(b64), c => c.charCodeAt(0));
const fromBytes = u => btoa(String.fromCharCode(...u));

async function lockKeyFrom(pw, salt, iter) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

// A logged-out device reads the lock without a key: from the API first (always current), then the site copy.
async function readLock() {
  try {
    const r = await fetch(`https://api.github.com/repos/${SYNC.site}/contents/${LOCK}`, { headers: { Accept: 'application/vnd.github.raw' }, cache: 'no-store' });
    if (r.status === 404) return null;
    if (r.ok) return JSON.parse(await r.text());
  } catch {}
  try {
    const r = await fetch('/' + LOCK, { cache: 'no-cache' });
    if (r.status === 404) return null;
    if (r.ok) return JSON.parse(await r.text());
  } catch {}
  throw new SyncError('offline', 0);
}

async function setPassword(pw) {
  const salt = crypto.getRandomValues(new Uint8Array(16)), iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await lockKeyFrom(pw, salt, LOCK_ITER);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(syncKey())));
  const lock = { v: 1, kdf: 'PBKDF2-SHA256', iter: LOCK_ITER, salt: fromBytes(salt), iv: fromBytes(iv), ct: fromBytes(ct), note: 'The Vault login: the sync key, locked with the owner password. Useless without it.' };
  await updateFile(SYNC.site, LOCK, () => JSON.stringify(lock, null, 1) + '\n', lockState ? 'Vault: change login password' : 'Vault: set login password');
  lockState = true;
}

async function unlock(pw) {
  const lock = await readLock();
  if (!lock) return { note: 'No password is set yet. Set one on a device that is already connected.' };
  try {
    const key = await lockKeyFrom(pw, toBytes(lock.salt), lock.iter);
    return { token: new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: toBytes(lock.iv) }, key, toBytes(lock.ct))) };
  } catch { return { note: 'That password did not work.' }; }
}

let loginMode = null;
function openLogin(mode) {
  loginMode = mode;
  const f = $('#login'), setting = mode === 'set';
  if (setting) $('.data-bar').insertBefore(f, $('#dg-form')); else $('.site-foot').appendChild(f);
  f.hidden = false;
  $('#pw').value = ''; $('#pw2').value = '';
  $('#pw').autocomplete = setting ? 'new-password' : 'current-password';
  $('#pw2').hidden = !setting; $('label[for="pw2"]').hidden = !setting;
  $('#login-go').textContent = setting ? 'Save password' : 'Log in';
  const local = Object.keys(STORE.tracking).length + STORE.custom.length;
  $('#login-note').textContent = setting
    ? `At least ${PW_MIN} characters. Four or five random words is easy to type and hard to guess. Same password on every device.`
    : (local && !STORE.lastSync ? `This browser has ${local} unsynced change${local > 1 ? 's' : ''}. Logging in replaces ${local > 1 ? 'them' : 'it'} with your synced collection; export first if you want to keep ${local > 1 ? 'them' : 'it'}.` : '');
  $('#pw').focus();
}
function closeLogin() { loginMode = null; $('#login').hidden = true; $('#pw').value = ''; $('#pw2').value = ''; }

function wireLogin() {
  $('#login-open').addEventListener('click', () => openLogin('login'));
  $('#owner-login').addEventListener('click', () => (loginMode === 'login' ? closeLogin() : openLogin('login')));
  $('#pw-open').addEventListener('click', () => openLogin('set'));
  $('#login-cancel').addEventListener('click', closeLogin);
  $('#login').addEventListener('submit', async e => {
    e.preventDefault();
    const pw = $('#pw').value, note = $('#login-note'), go = $('#login-go');
    if (loginMode === 'set') {
      if (pw.length < PW_MIN) { note.textContent = `Make it at least ${PW_MIN} characters.`; return; }
      if (pw !== $('#pw2').value) { note.textContent = 'The two passwords do not match.'; return; }
    }
    go.disabled = true; note.textContent = loginMode === 'set' ? 'Saving...' : 'Checking...';
    try {
      if (loginMode === 'set') {
        await setPassword(pw);
        closeLogin(); renderDataBar();
        toast('Password saved. Log in with it on any other device.');
      } else {
        const res = await unlock(pw);
        if (!res.token) { note.textContent = res.note; return; }
        localStorage.setItem(KEY_STORE, res.token);
        lockState = true;
        closeLogin();
        toast('Logged in. This device syncs now.');
        rebuildAll();
        await syncNow({ first: true });
      }
    } catch (err) {
      note.textContent = err.status === 0 ? 'You look offline. Try again when you are back online.' : `That did not work: ${err.message}.`;
    } finally { go.disabled = false; }
  });
}

// A connected device checks once whether a password exists, to offer setting one.
async function checkLock() {
  if (lockState !== null || !syncKey()) return;
  try { lockState = !!(await gh('GET', SYNC.site, LOCK)); renderDataBar(); } catch {}
}

function renderSyncBar() {
  const p = $('#data-state'), n = pendingCount();
  const ago = d => { const m = Math.round((Date.now() - new Date(d)) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : new Date(d).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); };
  const msg = {
    syncing: 'Syncing...',
    offline: `Offline. ${n ? `${n} change${n > 1 ? 's' : ''} saved here, ` : 'Changes save here and '}sync when you are back online.`,
    error: `Sync problem: ${sync.note} Your changes are safe in this browser.`,
    idle: n ? `${n} change${n > 1 ? 's' : ''} waiting to sync.` : `Synced ${STORE.lastSync ? ago(STORE.lastSync) : 'not yet'}. Have and Need show on the public site; prices, dates, condition, notes and finds stay private.${lockState === false ? ' Set a password to log in on your other devices.' : ''}`,
  }[sync.state];
  p.textContent = msg;
  p.classList.toggle('warn', sync.state === 'error' || sync.state === 'offline' || n > 0);
  p.classList.toggle('ok', sync.state === 'idle' && !n);
  const pill = $('#owner-pill');
  pill.classList.toggle('warn', p.classList.contains('warn'));
  pill.title = msg;
  $('#disconnect').hidden = false;
  $('#login-open').hidden = true;
  $('#pw-open').hidden = lockState === null;
  $('#pw-open').textContent = lockState ? 'Change password' : 'Set password';
  $('#dg-open').hidden = false;
  $('#dg-open').textContent = !dgToken() ? 'Connect Discogs' : dg.busy ? 'Reading Discogs...' : 'Discogs';
  renderDgNotice();
}

function wireSync() {
  addEventListener('online', () => { if (syncKey()) syncNow(); });
  addEventListener('offline', () => { if (syncKey()) { sync.state = 'offline'; renderDataBar(); } });
  document.addEventListener('visibilitychange', () => {
    if (!syncKey()) return;
    if (document.visibilityState === 'visible') syncNow();
    else if (pendingCount()) syncNow();
  });
  setInterval(() => { if (syncKey() && document.visibilityState === 'visible' && sync.state === 'idle') renderDataBar(); }, 60000);
  const d = $('#disconnect');
  d.addEventListener('click', () => {
    const n = pendingCount();
    if (!d.classList.contains('armed')) {
      d.classList.add('armed'); d.textContent = n ? `${n} not synced. Tap again to log out` : 'Tap again to log out';
      if (n && !sync.busy) syncNow();
      setTimeout(() => { d.classList.remove('armed'); d.textContent = 'Log out'; }, 5000);
      return;
    }
    try { localStorage.removeItem(KEY_STORE); } catch {}
    clearTimeout(sync.timer);
    d.classList.remove('armed'); d.textContent = 'Log out';
    lockState = null; closeLogin();
    if (editing) closeEditor({ fromHistory: true });
    rebuildAll();
    toast(n ? `Logged out. ${n} unsynced change${n > 1 ? 's stay' : ' stays'} saved on this device and sync${n > 1 ? '' : 's'} when you log in here again.` : 'Logged out. This is the public Vault now.');
  });
}

// Discogs. Reads your Discogs collection and lines it up with the Vault. It only ever reads from Discogs,
// and nothing in the Vault changes until you answer for it, one record at a time. Your Discogs token is kept
// with your private data, so you enter it once and every logged-in device has it.
const DG = { api: 'https://api.discogs.com', web: 'https://www.discogs.com', tokens: 'https://www.discogs.com/settings/developers' };
const dg = { busy: false, checked: false, plan: null, items: null, sess: null, note: '' };
const dgToken = () => (STORE.discogs && STORE.discogs.token) || '';
const dgData = () => { const d = (STORE.discogs ||= { token: '', user: '', links: {}, picks: {} }); d.picks ||= {}; d.links ||= {}; d.no ||= {}; return d; };

// Two devices can each learn things; keep both. The newer token wins.
function dgMerge(remote, local) {
  if (!remote) return local;
  if (!local) return remote;
  const links = { ...(remote.links || {}) };
  for (const [slug, l] of Object.entries(local.links || {})) links[slug] = { ...(links[slug] || {}), ...l };
  return { token: local.token || remote.token || '', user: local.user || remote.user || '', links,
    picks: { ...(remote.picks || {}), ...(local.picks || {}) }, no: { ...(remote.no || {}), ...(local.no || {}) } };
}

function dgSave() { STORE.discogsDirty = true; saveStore(); queueSync(); }

async function dgGet(path, token = dgToken()) {
  let r;
  try { r = await fetch(DG.api + path, { headers: { Authorization: `Discogs token=${token}` }, cache: 'no-store' }); }
  catch { throw new SyncError('offline', 0); }
  if (!r.ok) throw new SyncError(`Discogs said ${r.status}`, r.status);
  return r.json();
}

async function dgCollection() {
  const d = dgData();
  if (!d.user) { d.user = (await dgGet('/oauth/identity')).username; dgSave(); }
  const items = [];
  for (let page = 1, pages = 1; page <= pages && page <= 60; page++) {
    const j = await dgGet(`/users/${encodeURIComponent(d.user)}/collection/folders/0/releases?per_page=100&page=${page}&sort=added&sort_order=asc`);
    pages = (j.pagination && j.pagination.pages) || 1;
    items.push(...(j.releases || []));
  }
  return items;
}

// Discogs formats the Vault tracks. Cassettes, files and the like are left alone.
function dgFormats(bi) {
  const out = new Set();
  for (const f of bi.formats || []) {
    const n = String(f.name || '').toLowerCase();
    if (/^(cd|cdr|sacd|hybrid|dualdisc|hdcd)$/.test(n)) out.add('cd');
    else if (/^(vinyl|lathe cut|flexi-disc)$/.test(n)) out.add('vinyl');
    else if (/^(dvd|dvdr|blu-ray|blu-ray-r|hd dvd)$/.test(n)) out.add('dvd');
  }
  return Object.keys(FMT).filter(f => out.has(f));
}

function dgBand(bi) {
  const who = (bi.artists || []).map(a => a.name).join(' ').toLowerCase();
  return /grateful dead/.test(who) ? 'dead' : /\bphish\b/.test(who) ? 'phish' : '';
}

// Titles reduced to plain words, so "Dick's Picks Volume Four" and "Dick's Picks, Volume 4" agree.
const NUMWORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20 };
const dgWords = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/&/g, ' and ').replace(/['\u2019]/g, '').replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean)
  .map(w => (w === 'volume' ? 'vol' : w === 'number' ? 'no' : NUMWORDS[w] ? String(NUMWORDS[w]) : w))
  .filter((w, i) => !(i === 0 && w === 'the'));
// "Grateful Dead Origins" and "Origins", "Phish New Year's Eve 1993" and "New Year's Eve 1993": the band name up front adds nothing.
const BAND_WORDS = [['grateful', 'dead'], ['phish']];
const FILLER = ['the', 'a', 'at', 'of', 'and', 'in', 'on', 'live', 'from', 'to'];
const dgUnband = w => { const b = BAND_WORDS.find(b => b.every((x, i) => w[i] === x)); return b && w.length > b.length ? w.slice(b.length) : w; };
const dgOnlyBand = w => BAND_WORDS.some(b => b.join(' ') === w.join(' '));
const dgForms = s => {
  const full = dgWords(s), bare = dgWords(String(s || '').replace(/\([^)]*\)|\[[^\]]*\]/g, ' '));
  const out = [full, bare, dgUnband(full), dgUnband(bare)];
  return out.filter((w, i) => out.findIndex(v => v.join(' ') === w.join(' ')) === i);
};

// Show dates written any of the usual ways: 5.5.77, 5/5/1977, May 5, 1977, 31 December 1971.
const MON_RE = 'jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec';
function dgDates(text) {
  const out = new Set(), s = String(text || '').toLowerCase();
  const add = (y, m, d) => {
    y = Number(y); m = Number(m); d = Number(d);
    if (y < 100) y += y >= 60 ? 1900 : 2000;
    if (y >= 1960 && y <= 2035 && m >= 1 && m <= 12 && d >= 1 && d <= 31) out.add(`${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`);
  };
  for (const m of s.matchAll(/(?:^|[^\d])(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})(?!\d)/g)) add(m[3], m[1], m[2]);
  for (const m of s.matchAll(new RegExp(`\\b(${MON_RE})[a-z]*\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:\\s*(?:-|to|and|&)\\s*\\d{1,2})?,?\\s+(\\d{4})\\b`, 'g'))) add(m[3], MONTHS[m[1]], m[2]);
  for (const m of s.matchAll(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MON_RE})[a-z]*\\.?,?\\s+(\\d{4})\\b`, 'g'))) add(m[3], MONTHS[m[2]], m[1]);
  return out;
}

let dgIndex = null; // built once per check: catalog Discogs links and the words of every title
function dgBuildIndex(titles) {
  const byId = {}, words = [];
  for (const t of titles) {
    if (isExtra(t)) continue;  // singles and bonus discs are not matched against Discogs yet
    for (const u of t.sources || []) { const m = /discogs\.com\/(master|release)\/(\d+)/.exec(u); if (m) byId[`${m[1]}:${m[2]}`] = t.slugKey; }
    for (const rid of Object.values((dgData().links || {})[t.slugKey] || {})) byId[`release:${rid}`] ||= t.slugKey;
    words.push({ t, forms: dgForms(t.title), dates: dgDates(`${t.title} ${t.concertLabel || ''}`) });
  }
  dgIndex = { byId, words };
}

// Find the Vault title for a Discogs item. sure: safe to suggest as is; otherwise it asks you first.
function dgMatch(bi, band, fmts) {
  const known = dgIndex.byId[`release:${bi.id}`] || (bi.master_id && dgIndex.byId[`master:${bi.master_id}`]);
  if (known) return { slug: known, sure: true, alts: [known] };
  const mine = dgIndex.words.filter(x => x.t.band === band);
  const dForms = dgForms(bi.title);
  const fits = x => fmts.some(f => formats(x.t).includes(f));
  const choose = (list, sure, why = '') => { const fit = list.filter(fits), use = fit.length ? fit : list;
    return { slug: use[0].t.slugKey, sure: sure && use.length === 1, alts: use.slice(0, 6).map(x => x.t.slugKey), why: use.length > 1 ? 'The Discogs title fits more than one Vault album.' : why }; };
  // 0. A title that is only the band name could be the debut or a self-titled later album
  // (Discogs calls Skull and Roses just "Grateful Dead"), so it always asks unless there is one candidate.
  if (dgOnlyBand(dForms[0])) {
    const self = mine.filter(x => x.forms.some(v => dgOnlyBand(v)));
    if (self.length) return choose(self, self.length === 1);
  }
  // 1. The whole title, word for word, wins outright: "Terrapin Station" is not "Terrapin Station (Limited Edition)".
  const same = (a, b) => a.join(' ') === b.join(' ') || dgUnband(a).join(' ') === dgUnband(b).join(' ');
  const whole = mine.filter(x => same(x.forms[0], dForms[0]));
  if (whole.length) return choose(whole, true);
  // 2. The same once anything in brackets is set aside: "American Beauty (50th Anniversary Deluxe Edition)".
  const exact = mine.filter(x => x.forms.some(v => dForms.some(d => v.join(' ') === d.join(' '))));
  if (exact.length) return choose(exact, true);
  // 3. The same show date: "Veterans Memorial Coliseum 5.5.77" and "Veterans Memorial Coliseum, New Haven, May 5, 1977".
  const days = dgDates(bi.title);
  if (days.size) {
    const lead = x => Math.max(...x.forms.flatMap(v => dForms.map(d => { let k = 0; while (k < v.length && k < d.length && v[k] === d[k]) k++; return k; })));
    const sameDay = mine.filter(x => [...x.dates].some(day => days.has(day)));
    if (sameDay.length) {
      // With only one Vault album from that day, any shared word settles it ("Fillmore East 2-11-69" and
      // "Live at the Fillmore East 2-11-69"). Several from that day need the first two words to agree.
      const shared = x => { const d = new Set(dForms.flat().filter(w => !/^\d+$/.test(w) && !BAND_WORDS.flat().includes(w) && !FILLER.includes(w))); return x.forms.flat().some(w => d.has(w)); };
      const named = sameDay.length === 1 ? sameDay.filter(shared) : sameDay.filter(x => lead(x) >= 2);
      return named.length ? choose(named, true) : choose(sameDay, false, 'Same show date, but the names are different.');
    }
  }
  // 4. Titles that start the same way: "Dave's Picks, Volume 1" and "Dave's Picks Volume 1: Mosque, Richmond, VA".
  // Where they part ways on two different numbers (Volume 1 and Volume 10), they are different albums.
  const num = w => /^\d+$/.test(w || '');
  const cands = [];
  for (const x of mine) {
    let best = null;
    for (const v of x.forms) for (const d of dForms) {
      let k = 0;
      while (k < v.length && k < d.length && v[k] === d[k]) k++;
      const all = k === Math.min(v.length, d.length), digit = v.slice(0, k).some(w => /\d/.test(w));
      if (num(v[k]) && num(d[k])) continue;
      if (!(all ? k >= 2 : k >= 4 && digit)) continue;
      if (!best || k > best.k) best = { x, k, digit };
    }
    if (best) cands.push(best);
  }
  if (!cands.length) return null;
  cands.sort((a, b) => b.k - a.k);
  const top = cands.filter(c => c.k === cands[0].k).map(c => c.x);
  return choose(top, cands[0].k >= 3 && cands[0].digit, 'The names start the same, but they do not fully match.');
}

const BULK_DAY = 5; // this many albums added to Discogs on one day looks like the day you entered your collection

function dgPlan(items) {
  const d = dgData(), titles = currentTitles(), by = Object.fromEntries(titles.map(t => [t.slugKey, t]));
  dgBuildIndex(titles);
  const plan = { total: items.length, other: 0, ignored: 0, haves: [], dates: [], entry: [], check: [], unmatched: [], missing: [], links: {} };
  const covered = new Set(), real = {}, bulk = {}, seen = new Set(), perDay = {};
  for (const it of items) { const day = String(it.date_added || '').slice(0, 10); if (day) perDay[day] = (perDay[day] || 0) + 1; }
  for (const it of items) {
    const bi = it.basic_information || {}, rid = String(it.id || bi.id || '');
    const band = dgBand(bi), fmts = dgFormats(bi);
    if (!band || !fmts.length) { plan.other++; continue; }
    const img = /^https:\/\//.test(bi.cover_image || '') ? bi.cover_image : /^https:\/\//.test(bi.thumb || '') ? bi.thumb : '';
    const row = { rid, title: bi.title || '', year: bi.year || '', band, fmts, img, date: String(it.date_added || '').slice(0, 10) };
    const pick = d.picks[rid];
    if (pick === 'ignore') { plan.ignored++; continue; }
    const m = pick === 'none' ? null : pick && by[pick] ? { slug: pick, sure: true, alts: [pick] } : dgMatch(bi, band, fmts);
    if (!m) { plan.unmatched.push(row); continue; }
    const t = by[m.slug], usable = fmts.filter(f => formats(t).includes(f));
    if (!usable.length) { plan.unmatched.push({ ...row, near: t.title, why: `Closest is ${t.title}, which the Vault tracks on ${formats(t).map(f => FMT[f]).join(' and ')} only.` }); continue; }
    if (!m.sure) { plan.check.push({ ...row, slug: m.slug, alts: m.alts, why: m.why }); continue; }
    for (const f of usable) {
      covered.add(`${m.slug}:${f}`);
      (plan.links[m.slug] ||= {})[f] ||= rid;
      const k = `have:${m.slug}:${f}`;
      if (statusOf(t, f) !== 'have' && !seen.has(k) && !d.no[k]) { seen.add(k); plan.haves.push({ slug: m.slug, f, from: statusOf(t, f), rid, title: t.title, added: row.date }); }
    }
    const pool = perDay[row.date] >= BULK_DAY ? bulk : real;
    if (row.date && (!pool[m.slug] || row.date < pool[m.slug])) pool[m.slug] = row.date;
  }
  // A real-looking date beats one from an entry day. Dates you already have, and ones you said no to, are left alone.
  for (const slug of new Set([...Object.keys(real), ...Object.keys(bulk)])) {
    if (by[slug].dateAcquired || d.no[`date:${slug}`]) continue;
    if (real[slug]) plan.dates.push({ slug, date: real[slug], title: by[slug].title });
    else plan.entry.push({ slug, date: bulk[slug], title: by[slug].title, n: perDay[bulk[slug]] });
  }
  for (const t of titles) for (const f of isExtra(t) ? [] : formats(t)) if (statusOf(t, f) === 'have' && !covered.has(`${t.slugKey}:${f}`)) plan.missing.push({ slug: t.slugKey, f, title: t.title });
  // Entry-day dates are not asked about: they are when you typed the collection in, not when you got it.
  plan.perDay = perDay;
  plan.todo = dgQueue(plan).length;
  return plan;
}

// Read Discogs, work out the plan, remember the links. quiet: on page open, just raise the notice.
async function dgCheck({ quiet = false, open = false } = {}) {
  if (!dgToken() || dg.busy) return;
  dg.busy = true; dg.note = ''; renderDgNotice();
  if (!quiet) toast('Reading your Discogs collection...');
  try {
    dg.items = await dgCollection();
    dg.rejected = false;
    dgReplan();
    if (open || (!quiet && dg.plan)) openDgReview();
  } catch (e) {
    // A rejected token is the one time you need to paste a new one, so the Discogs button and notice open the box for it.
    dg.rejected = e.status === 401;
    dg.note = e.status === 401 ? 'Discogs stopped accepting your token. Paste a new one from Discogs.'
      : e.status === 429 ? 'Discogs asked us to slow down. Try again in a minute.'
      : e.status === 0 ? 'Could not reach Discogs. Check the connection and try again.' : `${e.message}.`;
    if (!quiet) toast(dg.note);
  } finally { dg.busy = false; renderDgNotice(); renderDataBar(); }
}

function dgReplan() {
  if (!dg.items) return;
  dg.plan = dgPlan(dg.items);
  // Links to your exact pressings are just pointers, so they are kept without asking.
  const d = dgData(), before = JSON.stringify(d.links || {});
  d.links = dgMerge({ links: d.links || {} }, { links: dg.plan.links }).links;
  if (JSON.stringify(d.links) !== before) dgSave();
  renderDgNotice();
  if (!$('#dg-wrap').hidden) renderDgReview();
}

function renderDgNotice() {
  const b = $('#dg-notice');
  if (!b) return;
  const n = dg.plan ? dg.plan.todo : 0;
  b.hidden = !syncKey() || !(n || dg.note);
  b.classList.toggle('warn', !!dg.note);
  b.innerHTML = dg.note ? `Discogs: ${esc(dg.note)}` : `<b>Discogs</b> ${n} record${n === 1 ? '' : 's'} to go through <span aria-hidden="true">&rarr;</span>`;
}

const dgCover = slug => { const c = coverOf(slug); return c ? `<img src="${c}?v=1" alt="" width="44" height="44" loading="lazy">` : '<span class="dg-tile"></span>'; };
const dgFmt = fmts => fmts.map(f => `<span class="dg-chip">${FMT[f]}</span>`).join('');
const dgRelease = rid => `${DG.web}/release/${rid}`;
const dgYear = r => (r.year && r.year !== 0 ? ` · ${r.year}` : '');
const dgDay = date => new Date(date + 'T12:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const dgShortDay = date => new Date(date + 'T12:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const dgTitleOf = slug => (cardFor(slug) ? cardFor(slug).t.title : slug);
const dgAnd = list => (list.length > 1 ? `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}` : list.join(''));

// One question at a time. Each record that needs you becomes one card, in this order: names that are close but not
// sure, albums to mark owned (the date rides along), dates for albums you already own, then records the Vault does
// not have. Every answer saves right away and Back undoes the last one.
function dgQueue(p, skip = new Set()) {
  const dateOf = Object.fromEntries(p.dates.map(x => [x.slug, x.date])), haves = {}, q = [];
  for (const x of p.check) q.push({ ...x, key: `check:${x.rid}`, kind: x.alts.length > 1 ? 'which' : 'same' });
  for (const x of p.haves) {
    const h = haves[x.slug] ||= { key: `have:${x.slug}`, kind: 'have', slug: x.slug, title: x.title, rid: x.rid, added: x.added, from: x.from, fs: [], date: dateOf[x.slug] || '' };
    h.fs.push(x.f);
  }
  q.push(...Object.values(haves));
  for (const x of p.dates) if (!haves[x.slug]) q.push({ ...x, key: `date:${x.slug}`, kind: 'date' });
  // Records the Vault does not recognize are never asked about; the done screen lists them (Bobby, Dec 22, 2026).
  return q.filter(x => !skip.has(x.key));
}

// One sitting with the cards: what was answered (so Back can undo it) and what was skipped. Closing ends it,
// so anything skipped comes back next time.
const dgSession = () => (dg.sess ||= { skip: new Set(), hist: [], start: counts(currentTitles()) });
const dgTally = () => (dg.sess ? dg.sess.hist : []).reduce((t, h) => { for (const k in h.did || {}) t[k] = (t[k] || 0) + h.did[k]; return t; }, {});

// What Yes would change, worked out the same way the plan does, so the card can say it before you tap.
function dgEffect(x, slug) {
  const t = cardFor(slug).t, d = dgData();
  const fs = x.fmts.filter(f => formats(t).includes(f) && statusOf(t, f) !== 'have' && !d.no[`have:${slug}:${f}`]);
  const date = !t.dateAcquired && x.date && !(dg.plan.perDay[x.date] >= BULK_DAY) && !d.no[`date:${slug}`] ? x.date : '';
  return { t, fs, date };
}

// Your copy as Discogs pictures it. When there is no picture, or it will not load, the title stands in.
const dqBlank = title => `<div class="dq-blank"><span>${esc(title)}</span></div>`;
const dqPic = (src, title) => (src ? `<img class="dq-cover" src="${esc(src)}" alt="" referrerpolicy="no-referrer" data-title="${esc(title)}">` : dqBlank(title));
const dqVault = slug => dqPic(coverOf(slug) ? `${coverOf(slug)}?v=1` : '', dgTitleOf(slug));
const dqFormats = (fs, year) => esc([fs.map(f => FMT[f]).join(' + '), year].filter(Boolean).join(' · '));
const DQ_CLOSE = '<div class="ed-x"><button type="button" class="ed-close" data-dg="close" aria-label="Close"><svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 3l10 10M13 3L3 13" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg></button></div>';

function renderDgReview() {
  const s = dgSession(), q = dgQueue(dg.plan, s.skip), x = q[0], body = $('#dg-body');
  body.innerHTML = DQ_CLOSE + (x ? dqCard(x, s.hist.length, s.hist.length + q.length) : dqDone());
  const shown = x ? x.key : 'done';
  if (dg.shown !== shown) { dg.shown = shown; body.scrollTop = 0; ($('#dg-body .dq-go') || $('#dg-body .ed-close')).focus({ preventScroll: true }); }
}

function dqCard(x, done, total) {
  const pct = Math.round(((done + 1) / total) * 100);
  const btns = (yes, no) => `<div class="dq-btns"><button type="button" class="dq-go" data-dq="yes">${yes}</button><button type="button" data-dq="no">${no}</button></div>`;
  const kicker = k => `<p class="dq-kicker">${k}</p>`;
  const yours = `<a href="${dgRelease(x.rid)}" target="_blank" rel="noopener">${esc(x.title)}</a>`;
  const why = (label, text) => (text ? `<p class="dq-why"><b>${label}</b> ${esc(text.charAt(0).toLowerCase() + text.slice(1))}</p>` : '');
  let body;
  if (x.kind === 'same') {
    const e = dgEffect(x, x.slug);
    const said = [e.fs.length && `marks your ${dgAnd(e.fs.map(f => FMT[f]))} owned (the Vault has it as ${STATUS_LABEL[statusOf(e.t, e.fs[0])] || 'not tracked'})`,
      e.date && `fills in ${dgDay(e.date)}, the day you added it to Discogs`].filter(Boolean);
    body = `${kicker('On your Discogs')}
      <div class="dq-pair">
        <div><p>Your copy</p>${dqPic(x.img, x.title)}<span class="dq-cap">${yours}</span><span class="dq-sub">${dqFormats(x.fmts, x.year)}</span></div>
        <div><p>In the Vault</p>${dqVault(x.slug)}<span class="dq-cap">${esc(e.t.title)}</span><span class="dq-sub">${dqFormats(formats(e.t), e.t.releaseYear)}</span></div>
      </div>
      ${why("Why it's asking:", x.why)}
      <h2 class="dq-q" id="dg-title">Same record?</h2>
      ${btns('Yes, same', 'No, different')}
      <p class="dq-fine">${said.length ? `Yes ${dgAnd(said)}.` : 'Yes links your Discogs copy to it.'} No leaves it unmatched; it shows in the list at the end.</p>`;
  } else if (x.kind === 'which') {
    body = `${kicker('On your Discogs')}
      <div class="dq-head">${dqPic(x.img, x.title)}<div><p class="dq-title">${yours}</p><p class="dq-meta">${dgFmt(x.fmts)}${x.year ? ` ${esc(String(x.year))}` : ""}</p></div></div>
      ${why("Why it's asking:", x.why)}
      <h2 class="dq-q" id="dg-title">Which one do you have?</h2>
      <div class="dq-pick">${x.alts.map(s => `<button type="button" data-dq="pick" data-slug="${esc(s)}">${dqVault(s)}<span>${esc(dgTitleOf(s))}</span></button>`).join('')}
        <button type="button" class="none" data-dq="no">None of these</button></div>
      <p class="dq-fine">Picking one marks it owned and fills in the date if it is blank. None of these leaves it unmatched; it shows in the list at the end.</p>`;
  } else if (x.kind === 'have') {
    const t = cardFor(x.slug).t, lab = STATUS_LABEL[x.from] || 'Not tracked';
    body = `${kicker('On your Discogs')}${dqVault(x.slug)}
      <p class="dq-title"><a href="${dgRelease(x.rid)}" target="_blank" rel="noopener">${esc(t.title)}</a></p>
      <p class="dq-meta">${dgFmt(x.fs)}${x.added ? ` Added to Discogs ${esc(dgDay(x.added))}` : ''}</p>
      <h2 class="dq-q" id="dg-title">The Vault has ${x.fs.length > 1 ? `your ${dgAnd(x.fs.map(f => FMT[f]))}` : 'this'} as <b>${lab}</b>. Mark it owned?</h2>
      ${btns('Yes, I own it', 'No')}
      ${x.date ? `<p class="dq-fine">Date acquired fills in as ${esc(dgDay(x.date))}. Private, never on the public site.</p>` : ''}`;
  } else {
    body = `${kicker('You own this')}${dqVault(x.slug)}
      <p class="dq-title">${esc(dgTitleOf(x.slug))}</p><p class="dq-meta">No date acquired yet</p>
      <h2 class="dq-q" id="dg-title">You added it to Discogs on <b>${esc(dgDay(x.date))}</b>. Use that as the day you got it?</h2>
      ${btns(`Use ${esc(dgShortDay(x.date))}`, 'Leave blank')}
      <p class="dq-fine">Private, never on the public site.</p>`;
  }
  return `<div class="dq-card dq-${x.kind}">
    <div class="dq-top"><span class="dq-step">${done + 1} of ${total}</span><span class="dq-bar"><i style="width:${pct}%"></i></span></div>
    ${body}
    <div class="dq-nav"><button type="button" data-dq="back" ${done ? '' : 'disabled'}>Back</button><button type="button" data-dq="skip">Skip for now</button></div></div>`;
}

function dqDone() {
  const p = dg.plan, s = dgSession(), did = dgTally(), now = counts(currentTitles());
  const answered = s.hist.some(h => !h.skip), skipped = s.skip.size;
  const line = (label, v) => (v ? `<li><span>${label}</span><b>${v}</b></li>` : '');
  const music = p.total - p.other;
  return `<div class="dq-card dq-done">
    <h2 id="dg-title">${skipped ? 'Done for now' : 'All caught up'}</h2>
    ${answered ? `<ul class="dq-sum">${line('Matched to the Vault', did.linked)}${line('Marked owned', did.owned)}${line('Dates filled in', did.dates)}
      <li><span>Official have</span><b>${s.start.have}${now.have !== s.start.have ? ` <i>&rarr;</i> <span class="new">${now.have}</span>` : ''}</b></li></ul>`
      : skipped ? '' : '<p class="dq-ok">The Vault already matches Discogs for everything it can line up.</p>'}
    ${skipped ? `<p>${skipped} skipped. ${skipped === 1 ? 'It comes' : 'They come'} back next time you open Discogs.</p>` : ''}
    ${p.missing.length ? `<details class="dq-heads"><summary>${p.missing.length} marked Have here but not on your Discogs. <u>See them</u></summary>
      <p class="dg-hint">Just a heads up. Nothing gets removed. Add them on Discogs, or fix the status in the Vault.</p>
      <div class="dg-list">${p.missing.map(x => `<div class="dg-row">${dgCover(x.slug)}<div class="dg-main"><b>${esc(x.title)}</b><span class="dg-sub"><span class="dg-chip">${FMT[x.f]}</span> marked Have here</span></div></div>`).join('')}</div></details>` : ''}
    ${p.unmatched.length ? `<details class="dq-heads"><summary>${p.unmatched.length} Dead or Phish on your Discogs the Vault doesn't track. <u>See them</u></summary>
      <p class="dg-hint">Nothing to do. Often it is a single or bonus disc pressing the Vault tracks under another name. If one is truly missing, add it with Add a find.</p>
      <div class="dg-list">${p.unmatched.map(x => `<div class="dg-row"><span class="dg-tile"></span><div class="dg-main"><b><a href="${dgRelease(x.rid)}" target="_blank" rel="noopener">${esc(x.title)}</a></b><span class="dg-sub">${x.fmts.map(f => `<span class="dg-chip">${FMT[f]}</span>`).join(' ')} ${x.band === 'dead' ? 'Grateful Dead' : 'Phish'}${esc(dgYear(x))}</span></div></div>`).join('')}</div></details>` : ''}
    <p class="dq-fine">${p.total} item${p.total === 1 ? '' : 's'} in your Discogs collection${p.other ? `, ${music} of them Dead or Phish on CD, vinyl or DVD` : ''}. Nothing is ever changed on Discogs.</p>
    <div class="dq-btns one"><button type="button" class="dq-go" data-dg="close">Done</button></div></div>`;
}

let dgFocus = null;
function openDgReview() {
  if (!dg.plan) return;
  const wrap = $('#dg-wrap');
  if (wrap.hidden) { dgFocus = document.activeElement; dg.sess = null; dg.shown = null; }
  wrap.hidden = false;
  document.body.classList.add('locked');
  renderDgReview();
}
function closeDgReview() {
  if ($('#dg-wrap').hidden) return;
  $('#dg-wrap').hidden = true;
  dg.sess = null; dg.shown = null;
  document.body.classList.remove('locked');
  if (dgFocus && document.contains(dgFocus)) dgFocus.focus({ preventScroll: true });
}

// Every answer saves at once. Back puts things back the way they were, on every device: an undone answer is
// written as blank rather than deleted, so the copy already synced cannot bring it back.
function dqAnswer(x, act) {
  const s = dgSession(), d = dgData();
  const snap = JSON.stringify({ tracking: STORE.tracking, custom: STORE.custom, picks: d.picks, no: d.no, links: d.links });
  const did = act();
  s.hist.push({ key: x.key, snap, did });
  STORE.discogsDirty = true;
  saveStore();
  rebuildAll();
  queueSync();
  dgReplan();
}

function dqBack() {
  const s = dgSession(), h = s.hist.pop();
  if (!h) return;
  if (h.skip) { s.skip.delete(h.key); return renderDgReview(); }
  const was = JSON.parse(h.snap), d = dgData();
  for (const slug of new Set([...Object.keys(STORE.tracking), ...Object.keys(was.tracking)])) {
    const now = STORE.tracking[slug] || {}, then = was.tracking[slug] || {};
    if (JSON.stringify(now) !== JSON.stringify(then)) markDirty(slug, [...new Set([...Object.keys(now), ...Object.keys(then)])]);
  }
  if (JSON.stringify(STORE.custom) !== JSON.stringify(was.custom)) STORE.findsDirty = true;
  STORE.tracking = was.tracking;
  STORE.custom = was.custom;
  for (const k of Object.keys(d.picks)) d.picks[k] = k in was.picks ? was.picks[k] : '';
  for (const k of Object.keys(d.no)) d.no[k] = k in was.no ? was.no[k] : 0;
  for (const [slug, l] of Object.entries(d.links)) for (const f of Object.keys(l)) l[f] = (was.links[slug] || {})[f] || '';
  STORE.discogsDirty = true;
  saveStore();
  rebuildAll();
  queueSync();
  dgReplan();
}

// Link a Discogs record to a Vault album, then take what that turns up for it: owned and the date, if blank.
function dqLink(x, slug) {
  dgData().picks[x.rid] = slug;
  dg.plan = dgPlan(dg.items);
  let owned = 0, dates = 0;
  for (const h of dg.plan.haves) if (h.slug === slug && h.rid === x.rid) { writeField(slug, STATUS_FIELD[h.f], 'have'); owned++; }
  const dt = dg.plan.dates.find(h => h.slug === slug);
  if (dt) { writeField(slug, 'dateAcquired', dt.date); dates++; }
  return { linked: 1, owned, dates };
}

function dqDo(x, act, slug) {
  const d = dgData(), yes = act === 'yes';
  if (x.kind === 'same' || x.kind === 'which') {
    if (act === 'pick' || (yes && x.kind === 'same')) return dqLink(x, slug || x.slug);
    d.picks[x.rid] = 'none';
    return {};
  }
  if (x.kind === 'have') {
    if (!yes) { for (const f of x.fs) d.no[`have:${x.slug}:${f}`] = 1; if (x.date) d.no[`date:${x.slug}`] = 1; return {}; }
    for (const f of x.fs) writeField(x.slug, STATUS_FIELD[f], 'have');
    if (x.date) writeField(x.slug, 'dateAcquired', x.date);
    return { owned: x.fs.length, dates: x.date ? 1 : 0 };
  }
  if (x.kind === 'date') {
    if (!yes) { d.no[`date:${x.slug}`] = 1; return {}; }
    writeField(x.slug, 'dateAcquired', x.date);
    return { dates: 1 };
  }
  return {};
}

function wireDiscogs() {
  const form = $('#dg-form'), note = $('#dg-note');
  $('#dg-open').addEventListener('click', () => {
    if (!dgToken() || dg.rejected) return openDgForm();
    if (dg.plan && !dg.busy) { openDgReview(); dgCheck({ quiet: true }); } else dgCheck({ open: true });
  });
  $('#dg-notice').addEventListener('click', () => (dg.rejected || (dg.note && !dg.plan) ? openDgForm() : openDgReview()));
  $('#dg-cancel').addEventListener('click', () => { form.hidden = true; $('#dg-token').value = ''; note.textContent = ''; });
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const tok = $('#dg-token').value.trim(), go = $('#dg-go');
    if (!/^[A-Za-z0-9]{20,}$/.test(tok)) { note.textContent = 'That does not look like a Discogs token. It is a long run of letters and numbers.'; return; }
    go.disabled = true; note.textContent = 'Checking with Discogs...';
    try {
      const me = await dgGet('/oauth/identity', tok);
      const d = dgData(); d.token = tok; d.user = me.username || d.user;
      dgSave();
      form.hidden = true; $('#dg-token').value = ''; note.textContent = '';
      dg.note = ''; dg.checked = true;
      toast(`Discogs connected as ${me.username}. Your other devices get it when they sync.`);
      dgCheck({ open: true });
    } catch (err) {
      note.textContent = err.status === 401 ? 'Discogs did not accept that token. Copy it again from Discogs.' : err.status === 0 ? 'Could not reach Discogs. Try again in a moment.' : `That did not work: ${err.message}.`;
    } finally { go.disabled = false; }
  });
  const wrap = $('#dg-wrap');
  wrap.addEventListener('click', e => {
    if (e.target === wrap) return closeDgReview();
    const b = e.target.closest('button');
    if (!b || b.disabled) return;
    const a = b.dataset;
    if (a.dg === 'close') return closeDgReview();
    if (a.dq === 'back') return dqBack();
    const x = a.dq && dg.plan && dgQueue(dg.plan, dgSession().skip)[0];
    if (!x) return;
    if (a.dq === 'skip') { const s = dgSession(); s.skip.add(x.key); s.hist.push({ key: x.key, skip: true }); renderDgReview(); }
    else dqAnswer(x, () => dqDo(x, a.dq, a.slug));
  });
  addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#dg-wrap').hidden) closeDgReview(); });
}

function openDgForm() {
  const form = $('#dg-form');
  form.hidden = false;
  $('#dg-note').textContent = dg.note || '';
  $('#dg-token').focus();
}

// The album panel's Discogs link: your exact copy if you have one, otherwise a way to find it.
function dgLinks(t, links = ((STORE.discogs || {}).links || {})[t.slugKey] || {}) {
  const yours = formats(t).filter(f => statusOf(t, f) === 'have' && links[f]);
  const out = yours.map(f => `<a href="${dgRelease(links[f])}" target="_blank" rel="noopener">Your ${FMT[f]} on Discogs <span aria-hidden="true">&nearr;</span></a>`);
  if (formats(t).some(f => !yours.includes(f))) {
    const master = (t.sources || []).find(u => /discogs\.com\/master\/\d+/.test(u));
    const q = `${t.band === 'dead' ? 'Grateful Dead' : 'Phish'} ${t.title}`;
    out.push(`<a href="${esc(master || `${DG.web}/search/?q=${encodeURIComponent(q)}&type=all`)}" target="_blank" rel="noopener">Find on Discogs <span aria-hidden="true">&nearr;</span></a>`);
  }
  return `<p class="ed-dg">${out.join('')}</p>`;
}

// eBay links for one format: a search in that format's eBay category, and the same search's sold listings.
const EBAY = 'https://www.ebay.com/sch/i.html';
const EBAY_CAT = { cd: 176984, vinyl: 176985, dvd: 617, cassette: 176983 };  // CDs, Vinyl Records, DVDs & Blu-ray Discs, Cassettes
function ebKind(t, f) {
  if (FMT[f]) return f;
  const label = fmtLabel(t, f);  // singles and bonus discs: "Promo CD", "Original 7\"", "Cassette single"
  return /cassette/i.test(label) ? 'cassette' : /dvd/i.test(label) ? 'dvd' : /\bcd\b/i.test(label) ? 'cd' : 'vinyl';
}
function ebUrl(t, f) {
  const label = fmtLabel(t, f);
  const q = [t.band === 'dead' ? 'Grateful Dead' : 'Phish', t.title, /promo/i.test(label) ? 'promo' : '', /singles collection/i.test(label) ? 'singles collection' : ''].filter(Boolean).join(' ');
  return `${EBAY}?_nkw=${encodeURIComponent(q)}&_sacat=${EBAY_CAT[ebKind(t, f)]}`;
}
function ebLinks(t, f) {
  const url = ebUrl(t, f), label = esc(fmtLabel(t, f));
  return `<span class="eb"><a href="${esc(url)}" target="_blank" rel="noopener" aria-label="${label} on eBay">eBay <span aria-hidden="true">&nearr;</span></a><a class="eb-sold" href="${esc(url)}&amp;LH_Sold=1&amp;LH_Complete=1" target="_blank" rel="noopener" aria-label="${label} sold on eBay">Sold</a></span>`;
}

// Export and import. The file is the same shape as the Muse export, so it always round-trips.
function exportCatalog() {
  const out = { ...CATALOG, exported: new Date().toISOString().slice(0, 10), titles: currentTitles() };
  const blob = new Blob([JSON.stringify(out, null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `the-vault-${out.exported}.json`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
  STORE.lastExport = new Date().toISOString();
  saveStore();
  renderDataBar();
}

// Work out what an import would change, without changing anything.
function planImport(data) {
  if (!data || !Array.isArray(data.titles)) throw new Error('This file has no titles list. Is it a Vault export?');
  const tracking = {}, custom = [], unknown = [], bad = [];
  for (const t of data.titles) {
    if (!t || !t.slugKey) { bad.push('(no slugKey)'); continue; }
    for (const f of ['cdStatus', 'vinylStatus', 'status']) if (t[f] && t[f] !== 'na' && !STATUSES.includes(t[f])) bad.push(`${t.slugKey}: ${f} "${t[f]}"`);
    if (t.isCustom) {
      const fmts = String(t.mediums || '').split(',').filter(Boolean);
      if (!t.title || !['dead', 'phish'].includes(t.band) || !fmts.length || fmts.some(f => !FMT[f])) { bad.push(`find "${t.title || t.slugKey}"`); continue; }
      if (BASE[t.slugKey] || custom.some(x => x.slugKey === t.slugKey)) { bad.push(`find "${t.title}" reuses ${t.slugKey}`); continue; }
      custom.push({ ...t, isCustom: true, grp: 'find' });
      continue;
    }
    const base = BASE[t.slugKey];
    if (!base) { unknown.push(t.title || t.slugKey); continue; }
    const diff = {};
    for (const f of TRACKING) if (f in t && (t[f] ?? '') !== (base[f] ?? '')) diff[f] = t[f] ?? '';
    // Never turn a format the title was not released in into a slot.
    for (const [fmt, f] of Object.entries(STATUS_FIELD)) if (!formats(base).includes(fmt)) delete diff[f];
    if (Object.keys(diff).length) tracking[t.slugKey] = diff;
  }
  if (bad.length) throw new Error(`Could not read: ${bad.slice(0, 3).join(', ')}${bad.length > 3 ? ' and more' : ''}.`);
  const next = { ...STORE, tracking, custom };
  const before = counts(currentTitles()), after = counts(merged(CATALOG, next));
  const changedTitles = new Set([...Object.keys(tracking), ...Object.keys(STORE.tracking)].filter(s => JSON.stringify(tracking[s] || {}) !== JSON.stringify(STORE.tracking[s] || {})));
  return { next, before, after, changedTitles: changedTitles.size, custom: custom.length, unknown };
}

function showImport(plan, name) {
  const { before, after } = plan;
  const line = (label, a, b) => `<li><span>${label}</span><b>${a}</b>${a !== b ? ` <i>&rarr;</i> <b class="new">${b}</b>` : ''}</li>`;
  $('#import-body').innerHTML = `
    <h2>Import ${esc(name)}?</h2>
    <p>${plan.changedTitles ? `${plan.changedTitles} title${plan.changedTitles > 1 ? 's' : ''} change.` : 'No title changes.'} ${plan.custom ? `${plan.custom} of your finds come with it.` : ''} This replaces what is saved in this browser.</p>
    <ul class="imp-counts">
      ${line('Official have', `${before.have} of ${before.slots}`, `${after.have} of ${after.slots}`)}
      ${line('Dead have', before.band.dead?.have ?? 0, after.band.dead?.have ?? 0)}
      ${line('Phish have', before.band.phish?.have ?? 0, after.band.phish?.have ?? 0)}
      ${line('Unofficial', `${before.unofficialHave} owned, ${before.unofficialHunting} hunting`, `${after.unofficialHave} owned, ${after.unofficialHunting} hunting`)}
    </ul>
    ${plan.unknown.length ? `<p class="imp-warn">${plan.unknown.length} title${plan.unknown.length > 1 ? 's are' : ' is'} not in this catalog and will be skipped: ${esc(plan.unknown.slice(0, 4).join(', '))}${plan.unknown.length > 4 ? ' and more' : ''}.</p>` : ''}
    <div class="imp-actions"><button type="button" class="imp-go" data-imp="go">Import</button><button type="button" data-imp="cancel">Cancel</button></div>`;
  const wrap = $('#import-wrap');
  wrap.hidden = false;
  $('.imp-go').focus();
  wrap.onclick = e => {
    const b = e.target.closest('[data-imp]');
    if (!b && e.target !== wrap) return;
    wrap.hidden = true;
    if (b && b.dataset.imp === 'go') {
      const old = STORE.tracking;
      STORE = { ...plan.next, lastExport: STORE.lastExport, findsDirty: true };
      for (const slug of new Set([...Object.keys(old), ...Object.keys(STORE.tracking)])) markDirty(slug, [...new Set([...Object.keys(old[slug] || {}), ...Object.keys(STORE.tracking[slug] || {})])]);
      saveStore();
      rebuildAll();
      queueSync();
      toast(`Imported. Official have is ${plan.after.have} of ${plan.after.slots}.`);
    }
  };
}

function rebuildAll() {
  const titles = currentTitles();
  const c = counts(titles);
  renderHeader(c);
  renderAppendix(CATALOG, c);
  buildBoard(titles);
  apply({ push: false });
  renderDataBar();
}

function renderDataBar() {
  document.body.classList.toggle('owner', isOwner());
  if (syncKey()) return renderSyncBar();
  $('#disconnect').hidden = true;
  $('#dg-open').hidden = true;
  $('#dg-form').hidden = true;
  renderDgNotice();
  $('#pw-open').hidden = true;
  $('#login-open').hidden = false;
  const n = Object.keys(STORE.tracking).length + STORE.custom.length;
  const when = d => new Date(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  $('#data-state').textContent = n
    ? `${n} title${n > 1 ? 's' : ''} changed from the catalog, saved in this browser. ${STORE.lastExport ? `Last export ${when(STORE.lastExport)}.` : 'Not exported yet.'}`
    : 'Nothing changed from the catalog yet. Changes save in this browser. Log in to sync across your devices.';
  $('#data-state').classList.toggle('warn', n > 0 && (!STORE.lastExport || STORE.updated > STORE.lastExport));
}

function wireData() {
  $('#export').addEventListener('click', exportCatalog);
  const file = $('#import-file');
  $('#import').addEventListener('click', () => { if (isOwner()) file.click(); });
  file.addEventListener('change', async () => {
    const f = file.files[0];
    file.value = '';
    if (!f) return;
    try { showImport(planImport(JSON.parse(await f.text())), f.name); }
    catch (err) { toast(err instanceof SyntaxError ? 'That file is not valid JSON.' : err.message); }
  });
}

// A cover that fails to load gives way to its drawn tile, so the board never shows a broken image.
document.addEventListener('error', e => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement)) return;
  if (img.classList.contains('dq-cover')) { img.outerHTML = dqBlank(img.dataset.title || ''); return; }
  const art = img.closest('.card .art');
  const c = art && cardFor(art.closest('.card').dataset.slug);
  if (c) { art.outerHTML = tileHtml(c.t); return; }
  img.replaceWith(Object.assign(document.createElement('span'), { className: img.closest('#editor') ? 'ed-tile' : img.closest('.dg') ? 'dg-tile' : 'lthumb' }));
}, true);

async function init() {
  eqWidth = innerWidth;
  drawEq();
  [CATALOG, COVERS] = await Promise.all([
    fetch('/data/catalog.json?v=4', { cache: 'no-cache' }).then(r => r.json()),
    fetch('/data/covers.json?v=12').then(r => r.json()),
  ]);
  BASE = Object.fromEntries(CATALOG.titles.map(t => [t.slugKey, t]));
  STORE = loadStore();
  const linked = takeSetupLink();
  const titles = currentTitles();
  const c = counts(titles);
  renderHeader(c);
  renderAppendix(CATALOG, c);
  buildBoard(titles);
  wireBoard();
  wireEditor();
  wireData();
  wireAdd();
  wireSync();
  wireLogin();
  wireDiscogs();
  wireToTop();
  renderDataBar();
  apply({ push: false });
  if (linked) toast('Connecting this device...');
  if (syncKey()) syncNow({ first: linked });
}

init();
