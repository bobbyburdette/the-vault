'use strict';
// The Vault. Catalog facts come from /data/catalog.json; your tracking edits live in browser storage
// on top of it, keyed by slugKey, so a catalog update never overwrites what you changed.

const STORE_KEY = 'vault-v1';
// Same rules as tools/vault.py. tools/check_counts.py guards the numbers.
const NON_OFFICIAL = new Set(['unofficial', 'bootleg', 'circulating']);
const UNOFFICIAL_STRIP = new Set(['unofficial', 'bootleg']);
const STATUS_FIELD = { cd: 'cdStatus', vinyl: 'vinylStatus', dvd: 'status' };

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const formats = t => t.mediums.split(',').filter(Boolean);
const statusOf = (t, f) => t[STATUS_FIELD[f]];

function loadStore() {
  try { return JSON.parse(localStorage.getItem(STORE_KEY)) || { tracking: {}, custom: [] }; }
  catch { return { tracking: {}, custom: [] }; }
}

// Catalog titles with your edits applied, plus your custom finds.
function merged(catalog, store) {
  const titles = catalog.titles.map(t => ({ ...t, ...(store.tracking[t.slugKey] || {}) }));
  return titles.concat(store.custom || []);
}

function counts(titles) {
  const c = { slots: 0, have: 0, band: {}, format: {}, unofficialHave: 0, unofficialHunting: 0 };
  for (const t of titles) {
    if (UNOFFICIAL_STRIP.has(t.grp)) {
      const sts = formats(t).map(f => statusOf(t, f));
      if (sts.includes('have')) c.unofficialHave++;
      else if (sts.some(s => s === 'need' || s === 'ordered')) c.unofficialHunting++;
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
  setText('dead-of', `of ${dead.slots}`);
  setText('phish-have', phish.have);
  setText('phish-of', `of ${phish.slots}`);
  setText('official-have', c.have);
  setText('official-of', `of ${c.slots}`);
  setText('unofficial-have', c.unofficialHave);
  setText('unofficial-hunting', c.unofficialHunting);
  setText('official-line', `${c.have} of ${c.slots}`);
  $('[data-fill="dead"]').style.width = pct(dead.have, dead.slots) + '%';
  $('[data-fill="phish"]').style.width = pct(phish.have, phish.slots) + '%';
  $('[data-fill="official"]').style.width = pct(c.have, c.slots) + '%';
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
const SORTS = [['played', 'Date played'], ['year', 'Release year'], ['priority', 'Priority'], ['acquired', 'Recently acquired'], ['title', 'Title']];
const PRIORITY = { must: 0, nice: 1, completist: 2 };
const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
const DEFAULTS = { q: '', band: 'all', own: '', fmt: 'all', series: 'any', sort: 'played' };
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
  const bandName = t.band === 'dead' ? 'Grateful Dead' : 'Phish';
  const label = unoff ? (t.grp === 'bootleg' ? 'Bootleg' : 'Unofficial') : t.grp === 'circulating' ? 'Circulating' : (t.band === 'dead' ? 'Dead' : 'Phish');
  const chips = formats(t).map(f => {
    const s = statusOf(t, f);
    return `<span class="chip ${s}" title="${FMT[f]}: ${s}">${s === 'have' ? '&#10003; ' : ''}${FMT[f]}</span>`;
  }).join('');
  const art = cover
    ? `<img class="cover" src="${cover}?v=1" alt="" loading="lazy" decoding="async" width="500" height="500">`
    : `<div class="tile"><span class="ts"><b>${bandName}</b><br>${esc(t.series && !/^Unofficial/.test(t.series) ? t.series : t.type)}</span><span class="tt">${esc(t.title)}</span></div>`;
  return `<article class="card ${t.band}${unoff ? ' unofficial' : ''}">${art}<div class="body">
    <div class="meta"><span class="b">${label}</span><span>${t.releaseYear || ''}</span></div>
    <h3 class="title">${esc(t.title)}</h3><div class="sub">${esc(subLine(t))}</div><div class="chips">${chips}</div></div></article>`;
}

function buildBoard(titles, covers) {
  const homes = { official: $('#grid-official'), unofficial: $('#grid-unofficial'), circulating: $('#grid-circulating') };
  const frag = { official: [], unofficial: [], circulating: [] };
  cards = titles.map(t => {
    const home = t.grp === 'circulating' ? 'circulating' : UNOFFICIAL_STRIP.has(t.grp) ? 'unofficial' : 'official';
    const c = covers[t.slugKey];
    frag[home].push(cardHtml(t, c && c.review === 'approved' && c.file));
    return {
      t, home,
      text: norm([t.title, t.venue, t.concertLabel, t.series, t.catalogNo, t.releaseLabel, t.label, t.highlights, t.releaseYear].join(' ')),
      played: playedKey(t),
      priority: PRIORITY[t.priorityUser || t.prioritySuggested] ?? 3,
    };
  });
  for (const k in homes) homes[k].innerHTML = frag[k].join('');
  for (const k in homes) [...homes[k].children].forEach((el, i) => { cards.filter(c => c.home === k)[i].el = el; });
}

function matches(c) {
  const t = c.t, s = state;
  if (s.band !== 'all' && t.band !== s.band) return false;
  const fmts = formats(t);
  const pool = s.fmt === 'all' ? fmts : fmts.includes(s.fmt) ? [s.fmt] : null;
  if (!pool) return false;
  if (s.own === 'have' && !pool.some(f => statusOf(t, f) === 'have')) return false;
  if (s.own === 'need' && !pool.some(f => ['need', 'ordered'].includes(statusOf(t, f)))) return false;
  if (s.series !== 'any' && !SERIES.find(x => x[0] === s.series)[2](t)) return false;
  if (s.q) for (const w of norm(s.q).split(' ').filter(Boolean)) if (!c.text.includes(w)) return false;
  return true;
}

const SORTERS = {
  played: (a, b) => a.played.localeCompare(b.played),
  year: (a, b) => (a.t.releaseYear || 9999) - (b.t.releaseYear || 9999) || a.played.localeCompare(b.played),
  priority: (a, b) => a.priority - b.priority || a.played.localeCompare(b.played),
  acquired: (a, b) => (b.t.dateAcquired || '').localeCompare(a.t.dateAcquired || '') || a.played.localeCompare(b.played),
  title: (a, b) => a.t.title.localeCompare(b.t.title),
};

function renderOpts() {
  const bandOk = t => state.band === 'all' || t.band === state.band;
  const opt = (group, key, label) => `<button type="button" class="opt${state[group] === key ? ' on' : ''}" data-${group}="${key}">${esc(label)}</button>`;
  $('[data-group="fmt"]').innerHTML = FORMATS.map(([k, l]) => opt('fmt', k, l)).join('');
  $('[data-group="series"]').innerHTML = SERIES.filter(([k, , fn]) => k === 'any' || k === state.series || cards.some(c => bandOk(c.t) && fn(c.t))).map(([k, l]) => opt('series', k, l)).join('');
  $('[data-group="sort"]').innerHTML = SORTS.map(([k, l]) => opt('sort', k, l)).join('');
}

function apply({ push = true } = {}) {
  const shown = { official: 0, unofficial: 0, circulating: 0 };
  const order = [...cards].sort(SORTERS[state.sort]);
  for (const c of order) {
    const ok = matches(c);
    c.el.hidden = !ok;
    if (ok) shown[c.home]++;
    c.el.parentNode.appendChild(c.el);
  }
  const totals = { official: 0, unofficial: 0, circulating: 0 };
  cards.forEach(c => totals[c.home]++);
  const filtered = Object.keys(DEFAULTS).some(k => k !== 'sort' && state[k] !== DEFAULTS[k]);
  $('#result').textContent = filtered
    ? `Showing ${shown.official} of ${totals.official} official · ${shown.unofficial} unofficial · ${shown.circulating} circulating`
    : `${totals.official} official titles · ${totals.unofficial} unofficial · ${totals.circulating} circulating`;
  $('#empty').hidden = shown.official + shown.unofficial + shown.circulating > 0;
  for (const k of ['unofficial', 'circulating']) {
    $(`#${k}`).hidden = !shown[k];
    $(`#grid-${k}`).hidden = !shown[k];
  }
  $('#grid-official').hidden = !shown.official;
  $$('[data-band]').forEach(b => b.classList.toggle('on', b.dataset.band === state.band));
  $$('[data-own]').forEach(b => b.classList.toggle('on', b.dataset.own === state.own));
  const extra = ['fmt', 'series'].filter(k => state[k] !== DEFAULTS[k]).length + (state.sort !== DEFAULTS.sort ? 1 : 0);
  $('#fcount').textContent = extra || '';
  renderOpts();
  if (push) {
    const qs = new URLSearchParams(Object.entries(state).filter(([k, v]) => v !== DEFAULTS[k])).toString();
    history.replaceState(null, '', qs ? `?${qs}${location.hash}` : location.pathname + location.hash);
  }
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
  $('.cbar').addEventListener('click', e => {
    const b = e.target.closest('[data-band],[data-own]');
    if (!b) return;
    if (b.dataset.band) state.band = b.dataset.band;
    else state.own = state.own === b.dataset.own ? '' : b.dataset.own;
    apply();
  });
  $('.quiet').addEventListener('click', e => { if (e.target.closest('[aria-disabled="true"]')) e.preventDefault(); });
  const panel = $('#fpanel'), fbtn = $('#fbtn');
  fbtn.addEventListener('click', () => { panel.hidden = !panel.hidden; fbtn.setAttribute('aria-expanded', String(!panel.hidden)); });
  panel.addEventListener('click', e => {
    const b = e.target.closest('.opt');
    if (!b) return;
    const [k, v] = Object.entries(b.dataset)[0];
    state[k] = v;
    apply();
  });
  const reset = () => { Object.assign(state, DEFAULTS, { sort: state.sort }); q.value = ''; apply(); };
  $('#clear').addEventListener('click', reset);
  $('.unofficial-strip').addEventListener('click', e => {
    e.preventDefault();
    Object.assign(state, DEFAULTS, { sort: state.sort });
    q.value = '';
    apply();
    $('#unofficial').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  });
}

async function init() {
  eqWidth = innerWidth;
  drawEq();
  const [catalog, covers] = await Promise.all([
    fetch('/data/catalog.json?v=1').then(r => r.json()),
    fetch('/data/covers.json?v=1').then(r => r.json()),
  ]);
  const titles = merged(catalog, loadStore());
  const c = counts(titles);
  renderHeader(c);
  renderAppendix(catalog, c);
  buildBoard(titles, covers);
  wireBoard();
  apply({ push: false });
}

init();
