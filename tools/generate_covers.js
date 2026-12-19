// Generated cover art for titles with no real cover (approved Dec 19, 2026: mix of period objects and psychedelic posters).
//
//   NODE_PATH=$(npm root -g) node tools/generate_covers.js            # every title with no approved cover
//   NODE_PATH=$(npm root -g) node tools/generate_covers.js SLUG ...   # just these
//
// Singles are drawn as a 45 or a promo CD, circulating shows as a concert ticket, everything else as a
// psychedelic poster. Only the title's own data goes on the art (band, title, year, venue, date, format):
// no invented catalog numbers, and no band trademarks (no Steal Your Face, no bears). Each design is
// seeded from the slug, so a rerun draws the same cover. Saved as covers/<slug>.webp and recorded in
// data/covers.json with source "generated" and review "auto"; approve after looking at the contact sheet.
// tools/fetch_covers.py treats generated covers as missing, so real art replaces them when it turns up.
// Needs Playwright and the Google Fonts the site uses.
const fs = require('fs'), path = require('path');
const { chromium } = require('playwright');
const ROOT = path.resolve(__dirname, '..');

function draw() {
  const PAL = {
    dead: ['#c8102e', '#f28c28', '#f3e3b5', '#1f4e9c', '#2a9d8f', '#6a2c70', '#e9c46a'],
    phish: ['#e4572e', '#f3a712', '#7b2cbf', '#2ec4b6', '#3a86ff', '#ff006e', '#a7c957'],
  };
  const BAND = { dead: 'GRATEFUL DEAD', phish: 'PHISH' }, S = 500, C = S / 2;
  const seeded = s => { let h = 1779033703 ^ s.length; for (let i = 0; i < s.length; i++) { h = Math.imul(h ^ s.charCodeAt(i), 3432918353); h = h << 13 | h >>> 19; } return () => { h = Math.imul(h ^ h >>> 16, 2246822507); h = Math.imul(h ^ h >>> 13, 3266489909); return ((h ^= h >>> 16) >>> 0) / 4294967296; }; };
  const shuffle = (r, a) => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
  function fit(ctx, text, maxW, size, font, maxLines = 3, min = 14) {
    for (let s = size; s >= min; s -= 2) {
      ctx.font = font.replace('%', s);
      const lines = []; let cur = '';
      for (const w of text.split(/\s+/)) { const next = cur ? cur + ' ' + w : w; if (ctx.measureText(next).width > maxW && cur) { lines.push(cur); cur = w; } else cur = next; }
      lines.push(cur);
      if (lines.length <= maxLines && lines.every(l => ctx.measureText(l).width <= maxW)) return { lines, size: s };
    }
    ctx.font = font.replace('%', min); return { lines: [text], size: min };
  }
  const put = (ctx, f, x, y, lh, align = 'center') => { ctx.textAlign = align; f.lines.forEach((l, i) => ctx.fillText(l, x, y + i * f.size * lh)); };
  function arc(ctx, text, cx, cy, r, mid, font, color, inside = false) {
    ctx.save(); ctx.font = font; ctx.fillStyle = color; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    let a = mid - (inside ? -1 : 1) * ctx.measureText(text).width / r / 2;
    for (const ch of text) {
      const cw = ctx.measureText(ch).width / r; a += (inside ? -cw : cw) / 2;
      ctx.save(); ctx.translate(cx + r * Math.cos(a), cy + r * Math.sin(a)); ctx.rotate(a + (inside ? -1 : 1) * Math.PI / 2); ctx.fillText(ch, 0, 0); ctx.restore();
      a += (inside ? -cw : cw) / 2;
    }
    ctx.restore();
  }
  const disc = (ctx, r, color) => { ctx.fillStyle = color; ctx.beginPath(); ctx.arc(C, C, r, 0, 7); ctx.fill(); };
  const aSide = t => t.title.split(' / ')[0];
  const bSide = t => t.title.split(' / ').slice(1).join(' / ');
  const fmt = t => (t.labels || [])[0] || '';

  function vinyl(ctx, t, r) {
    const pal = shuffle(r, PAL[t.band]), ink = '#141414', L = 150;
    ctx.fillStyle = '#101010'; ctx.fillRect(0, 0, S, S);
    disc(ctx, 236, '#0c0c0c');
    for (let rr = 110; rr < 232; rr += 2.2) { ctx.strokeStyle = `rgba(255,255,255,${0.02 + r() * 0.035})`; ctx.lineWidth = 1; ctx.beginPath(); ctx.arc(C, C, rr, 0, 7); ctx.stroke(); }
    const sheen = ctx.createConicGradient(r() * 6, C, C);
    [[0, 0], [0.08, 0.09], [0.16, 0], [0.5, 0], [0.58, 0.07], [0.66, 0], [1, 0]].forEach(([o, a]) => sheen.addColorStop(o, `rgba(255,255,255,${a})`));
    disc(ctx, 236, sheen);
    disc(ctx, L, pal[0]);
    ctx.strokeStyle = 'rgba(0,0,0,.25)'; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(C, C, L - 8, 0, 7); ctx.stroke();
    const light = ['#f3e3b5', '#e9c46a', '#f28c28', '#f3a712', '#a7c957', '#2ec4b6'].includes(pal[0]);
    const text = light ? ink : '#fff8ea';
    arc(ctx, BAND[t.band], C, C, L - 24, -Math.PI / 2, '700 20px "IBM Plex Mono"', text);
    disc(ctx, 36, '#0c0c0c');
    ctx.fillStyle = text; ctx.textBaseline = 'alphabetic';
    const f = fit(ctx, aSide(t), 200, 28, '800 %px Fraunces', 2, 14); put(ctx, f, C, C + 58 + f.size * 0.6, 1.0);
    const tag = /promo/i.test(fmt(t)) ? 'PROMO' : /reissue|replica/i.test(fmt(t)) ? 'REISSUE' : /RSD/.test(fmt(t)) ? 'RSD' : /EP/.test(fmt(t)) ? '7" EP' : '45 RPM';
    ctx.font = '700 13px "IBM Plex Mono"'; ctx.textAlign = 'center';
    ctx.fillText(String(t.year || ''), C - 76, C + 5); ctx.fillText(tag, C + 76, C + 5);
    if (bSide(t)) { const fb = fit(ctx, bSide(t), 190, 15, '500 %px "DM Sans"', 1, 10); put(ctx, fb, C, C - 52, 1); }
  }

  function cd(ctx, t, r) {
    const ink = '#161616', R = 232;
    ctx.fillStyle = '#0e0e0e'; ctx.fillRect(0, 0, S, S);
    const g = ctx.createRadialGradient(C, C, 40, C, C, R); g.addColorStop(0, '#e8eaec'); g.addColorStop(1, '#a9afb5'); disc(ctx, R, g);
    const ir = ctx.createConicGradient(r() * 6, C, C); ['#ff9a9e55', '#fad0c455', '#a1c4fd55', '#c2e9fb55', '#d4fc7955', '#ff9a9e55'].forEach((c, i, a) => ir.addColorStop(i / (a.length - 1), c)); disc(ctx, R, ir);
    disc(ctx, 64, 'rgba(210,214,218,.9)'); disc(ctx, 40, 'rgba(160,166,172,.9)'); disc(ctx, 20, '#0e0e0e');
    arc(ctx, BAND[t.band], C, C, R - 30, -Math.PI / 2, '700 22px "IBM Plex Mono"', ink);
    ctx.fillStyle = ink; ctx.textBaseline = 'alphabetic';
    const f = fit(ctx, aSide(t), 360, 38, '800 %px Fraunces', 2, 18), top = C + 78 + f.size * 0.85; put(ctx, f, C, top, 1.0);
    ctx.font = '600 13px "IBM Plex Mono"'; ctx.textAlign = 'center'; ctx.fillText(`${fmt(t).toUpperCase()} \u00b7 ${t.year || ''}`, C, top + (f.lines.length - 1) * f.size + 26);
    arc(ctx, /promo/i.test(fmt(t)) ? 'FOR PROMOTIONAL USE ONLY' : 'COMPACT DISC', C, C, R - 22, Math.PI / 2, '600 12px "IBM Plex Mono"', ink, true);
  }

  function ticket(ctx, t, r) {
    ctx.fillStyle = '#151515'; ctx.fillRect(0, 0, S, S);
    ctx.save(); ctx.translate(C, C); ctx.rotate((r() - 0.5) * 0.12);
    const W = 430, H = 250, x0 = -W / 2, y0 = -H / 2, stub = 96, ink = t.band === 'dead' ? '#b3122b' : '#3b2a8f';
    ctx.shadowColor = 'rgba(0,0,0,.5)'; ctx.shadowBlur = 24; ctx.shadowOffsetY = 8; ctx.fillStyle = '#efe6cf'; ctx.fillRect(x0, y0, W, H); ctx.shadowColor = 'transparent';
    ctx.globalCompositeOperation = 'destination-out'; for (const yy of [y0, y0 + H]) { ctx.beginPath(); ctx.arc(x0 + W - stub, yy, 12, 0, 7); ctx.fill(); } ctx.globalCompositeOperation = 'source-over';
    ctx.setLineDash([3, 5]); ctx.strokeStyle = 'rgba(0,0,0,.35)'; ctx.lineWidth = 1.5; ctx.beginPath(); ctx.moveTo(x0 + W - stub, y0 + 14); ctx.lineTo(x0 + W - stub, y0 + H - 14); ctx.stroke(); ctx.setLineDash([]);
    ctx.fillStyle = ink; ctx.fillRect(x0, y0, W - stub, 40);
    ctx.fillStyle = '#fff'; ctx.font = '700 16px "IBM Plex Mono"'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.fillText(BAND[t.band], x0 + 18, y0 + 21);
    ctx.textAlign = 'right'; ctx.font = '600 11px "IBM Plex Mono"'; ctx.fillText('ADMIT ONE', x0 + W - stub - 14, y0 + 21);
    const [place, ...rest] = (t.venue || t.title).split(','); ctx.fillStyle = '#1a1a1a'; ctx.textBaseline = 'alphabetic';
    const f = fit(ctx, place.toUpperCase(), W - stub - 36, 36, '800 %px Fraunces', 2, 16); put(ctx, f, x0 + 18, y0 + 52 + f.size, 1.0, 'left');
    ctx.font = '500 14px "DM Sans"'; ctx.fillStyle = '#3a3a3a'; ctx.textAlign = 'left'; ctx.fillText(rest.join(',').trim(), x0 + 18, y0 + 74 + f.size * f.lines.length);
    const date = (t.date || '').toUpperCase(), fd = fit(ctx, date, W - stub - 36, 22, '700 %px "IBM Plex Mono"', 1, 12);
    ctx.fillStyle = ink; put(ctx, fd, x0 + 18, y0 + H - 46, 1, 'left');
    const sub = (t.title.match(/\(([^)]+)\)/) || [])[1];
    if (sub && !/circulating/i.test(sub)) { ctx.font = 'italic 600 15px Fraunces'; ctx.fillStyle = '#3a3a3a'; ctx.fillText(sub, x0 + 18, y0 + H - 20); }
    ctx.save(); ctx.translate(x0 + W - stub / 2, 0); ctx.rotate(-Math.PI / 2); ctx.textAlign = 'center'; ctx.fillStyle = ink;
    ctx.font = '700 15px "IBM Plex Mono"'; ctx.fillText(BAND[t.band], 0, -8);
    const fs2 = fit(ctx, date, 210, 12, '600 %px "IBM Plex Mono"', 1, 8); ctx.fillStyle = '#3a3a3a'; put(ctx, fs2, 0, 14, 1); ctx.restore();
    ctx.restore();
  }

  // Dave's Picks bonus discs share a title, so each year gets its own pattern family and palette,
  // and the year itself is the hero. Families cycle so neighbouring years never match.
  const hsl = (h, s, l) => { s /= 100; l /= 100; const k = n => (n + h / 30) % 12, a = s * Math.min(l, 1 - l); return [0, 8, 4].map(n => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))))); };
  const FAMILY = [
    (x, y, d, a, p) => Math.sin(d * p.f + a * p.k),
    (x, y, d, a, p) => Math.sin(y * p.f * 1.4 + Math.sin(x * 0.018 + p.ph) * p.w),
    (x, y, d, a, p) => Math.sign(Math.sin((x + Math.sin(y * 0.03) * 14) * p.f) * Math.sin((y + Math.sin(x * 0.03) * 14) * p.f)) * 0.7 + Math.sin(d * 0.02) * 0.3,
    (x, y, d, a, p) => Math.sin(Math.max(Math.abs(x - p.cx), Math.abs(y - p.cy)) * p.f * 1.3),
    (x, y, d, a, p) => Math.sin(a * p.rays + p.ph + d * 0.004),
    (x, y, d, a, p) => Math.sin(d * p.f + Math.sin(a * p.k + p.ph) * p.w * 0.4 + Math.sin(d * 0.01) * 4),
    (x, y, d, a, p) => Math.sin((x + y) * p.f + Math.sin((x - y) * 0.015 + p.ph) * p.w),
  ];
  function heroPoster(ctx, t, r) {
    const yr = +t.heroYear, hue = (yr * 47) % 360;
    const cols = [hsl(hue, 80, 48), hsl((hue + 150) % 360, 70, 55), hsl((hue + 210) % 360, 75, 35), hsl((hue + 40) % 360, 85, 62), [243, 227, 181]];
    const p = { f: 0.035 + r() * 0.02, k: 3 + Math.floor(r() * 4), w: 4 + r() * 5, ph: r() * 6, rays: 10 + Math.floor(r() * 10), cx: C, cy: S * 0.48 };
    const fam = FAMILY[(yr - 2012) % FAMILY.length], img = ctx.createImageData(S, S);
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const d = Math.hypot(x - p.cx, y - p.cy), a = Math.atan2(y - p.cy, x - p.cx), v = fam(x, y, d, a, p);
      const c = cols[Math.floor(((Math.max(-1, Math.min(1, v)) + 1) / 2) * (cols.length - 0.001))], k = (y * S + x) * 4;
      img.data[k] = c[0]; img.data[k + 1] = c[1]; img.data[k + 2] = c[2]; img.data[k + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    ctx.fillStyle = 'rgba(12,12,12,.82)'; ctx.fillRect(0, S * 0.3, S, S * 0.4);
    ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic'; ctx.lineJoin = 'round';
    ctx.font = '900 190px Fraunces'; ctx.lineWidth = 6; ctx.strokeStyle = '#111'; ctx.fillStyle = `rgb(${cols[3].join(',')})`;
    ctx.fillText(t.heroYear, C, S * 0.665); ctx.strokeText(t.heroYear, C, S * 0.665);
    ctx.fillStyle = '#fff'; ctx.strokeStyle = '#111';
    const name = t.heroName.replace(/\s*bonus\s+cd\s*$/i, '').toUpperCase();
    ctx.font = '900 46px Fraunces'; ctx.lineWidth = 7; ctx.strokeText(name, C, S * 0.245); ctx.fillText(name, C, S * 0.245);
    ctx.font = '700 26px "IBM Plex Mono"'; ctx.lineWidth = 6; ctx.strokeText('BONUS CD', C, S * 0.79); ctx.fillText('BONUS CD', C, S * 0.79);
    ctx.font = '700 18px "IBM Plex Mono"'; ctx.lineWidth = 5; ctx.strokeText(BAND[t.band], C, 44); ctx.fillText(BAND[t.band], C, 44);
  }

  function poster(ctx, t, r) {
    if (t.heroYear) return heroPoster(ctx, t, r);
    const cols = shuffle(r, PAL[t.band]).map(h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16)));
    const img = ctx.createImageData(S, S), cx = S * (0.3 + r() * 0.4), cy = S * (0.25 + r() * 0.3), f = 0.03 + r() * 0.02, w = 4 + r() * 6, ph = r() * 6, petals = 3 + Math.floor(r() * 5);
    for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
      const d = Math.hypot(x - cx, y - cy), a = Math.atan2(y - cy, x - cx);
      const v = Math.sin(d * f + Math.sin(a * petals + ph) * w * 0.4 + Math.sin(d * 0.01) * 4);
      const c = cols[Math.floor(((v + 1) / 2) * (cols.length - 0.001))], k = (y * S + x) * 4;
      img.data[k] = c[0]; img.data[k + 1] = c[1]; img.data[k + 2] = c[2]; img.data[k + 3] = 255;
    }
    ctx.putImageData(img, 0, 0);
    ctx.fillStyle = '#fff'; ctx.strokeStyle = '#111'; ctx.lineJoin = 'round'; ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'center';
    const fT = fit(ctx, t.title.toUpperCase(), 440, 62, '900 %px Fraunces', 4, 22); ctx.lineWidth = Math.max(4, fT.size / 9);
    fT.lines.forEach((l, i) => { const y = S - 62 - (fT.lines.length - 1 - i) * fT.size * 0.98; ctx.strokeText(l, C, y); ctx.fillText(l, C, y); });
    ctx.lineWidth = 5; ctx.font = '700 18px "IBM Plex Mono"'; ctx.strokeText(BAND[t.band], C, 44); ctx.fillText(BAND[t.band], C, 44);
    const foot = [t.kind, t.year].filter(Boolean).join(' \u00b7 ').toUpperCase();
    ctx.font = '700 16px "IBM Plex Mono"'; ctx.strokeText(foot, C, S - 24); ctx.fillText(foot, C, S - 24);
  }

  window.drawCover = (t) => {
    const c = document.createElement('canvas'); c.width = c.height = S;
    const ctx = c.getContext('2d'), r = seeded(t.slug);
    ({ vinyl, cd, ticket, poster })[t.art](ctx, t, r);
    return c.toDataURL('image/webp', 0.85);
  };
}

function artOf(t) {
  if (t.series === 'Singles') {
    const labels = [1, 2, 3, 4, 5, 6, 7, 8].map(i => t[`x${i}Label`]).filter(Boolean);
    return labels.every(l => /CD/.test(l)) ? 'cd' : 'vinyl';
  }
  return t.grp === 'circulating' ? 'ticket' : 'poster';
}
const KIND = { bootleg: 'Bootleg', unofficial: 'Unofficial', extra: 'Bonus disc' };

(async () => {
  const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, 'data/catalog.json')));
  const indexFile = path.join(ROOT, 'data/covers.json'), index = JSON.parse(fs.readFileSync(indexFile));
  const real = s => index[s] && index[s].review === 'approved' && index[s].source !== 'generated';
  const only = process.argv.slice(2);
  const todo = catalog.titles.filter(t => !t.isCustom && (only.length ? only.includes(t.slugKey)
    : !real(t.slugKey) && !(t.coverFrom && real(t.coverFrom)) && !(index[t.slugKey] && index[t.slugKey].source === 'generated')));
  const browser = await chromium.launch(), page = await browser.newPage();
  await page.setContent(`<link href="https://fonts.googleapis.com/css2?family=DM+Sans:wght@500&family=Fraunces:ital,opsz,wght@0,9..144,800;0,9..144,900;1,9..144,600&family=IBM+Plex+Mono:wght@600;700&display=swap" rel=stylesheet>`, { waitUntil: 'networkidle' });
  const fonts = await page.evaluate(async () => { const want = ['800 20px Fraunces', '900 20px Fraunces', 'italic 600 20px Fraunces', '700 20px "IBM Plex Mono"', '600 20px "IBM Plex Mono"', '500 20px "DM Sans"']; await Promise.all(want.map(f => document.fonts.load(f))); return want.every(f => document.fonts.check(f)); });
  if (!fonts) { console.error('Fonts did not load; not drawing covers with fallback type.'); process.exit(1); }
  await page.evaluate(`(${draw})()`);
  for (const t of todo) {
    const spec = { slug: t.slugKey, title: t.title, band: t.band, year: t.releaseYear || '', venue: t.venue || '', date: t.concertLabel || '',
      labels: [1, 2, 3, 4, 5, 6, 7, 8].map(i => t[`x${i}Label`]).filter(Boolean), art: artOf(t), kind: KIND[t.grp] || '' };
    const hero = artOf(t) === 'poster' && t.title.match(/^(.+?)\s+(\d{4})$/);
    if (hero) Object.assign(spec, { heroName: hero[1], heroYear: hero[2] });
    const url = await page.evaluate(s => window.drawCover(s), spec);
    fs.writeFileSync(path.join(ROOT, 'covers', `${t.slugKey}.webp`), Buffer.from(url.split(',')[1], 'base64'));
    const prev = index[t.slugKey] || {};
    index[t.slugKey] = { source: 'generated', style: spec.art, file: `/covers/${t.slugKey}.webp`, review: 'auto', ...(prev.review === 'rejected' ? { rejectedReal: { why: prev.why, triedSource: prev.triedSource } } : {}) };
    console.log(`${spec.art.padEnd(6)} ${t.title}`);
  }
  await browser.close();
  const sorted = Object.fromEntries(Object.keys(index).sort().map(k => [k, index[k]]));
  fs.writeFileSync(indexFile, JSON.stringify(sorted, null, 1) + '\n');
  console.log(`${todo.length} covers drawn`);
})();
