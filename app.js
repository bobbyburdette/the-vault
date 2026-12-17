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

async function init() {
  const catalog = await (await fetch('/data/catalog.json?v=1')).json();
  const titles = merged(catalog, loadStore());
  const c = counts(titles);
  renderHeader(c);
  renderAppendix(catalog, c);
}

init();
