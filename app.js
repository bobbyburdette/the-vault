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

async function init() {
  eqWidth = innerWidth;
  drawEq();
  const catalog = await (await fetch('/data/catalog.json?v=1')).json();
  const titles = merged(catalog, loadStore());
  const c = counts(titles);
  renderHeader(c);
  renderAppendix(catalog, c);
}

init();
