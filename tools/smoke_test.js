// Open the board in a desktop and a phone browser, check the live counts, and save screenshots.
//
//   node tools/smoke_test.js [screenshot-dir]
//
// Serves the repo locally and exits 1 on a failed check, a page error or a missing local file.
// Needs Playwright. Run it before every push to main.
const fs = require('fs'), path = require('path'), http = require('http');
const { chromium, devices } = require(process.env.PW || 'playwright');

const ROOT = path.resolve(__dirname, '..');
const SHOTS = path.resolve(process.argv[2] || path.join(ROOT, 'screenshots'));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml' };
// Expected header numbers. Keep in step with tools/check_counts.py.
const EXPECT = { 'dead-have': '43', 'dead-of': 'of 346', 'phish-have': '9', 'phish-of': 'of 116',
  'official-have': '52', 'official-of': 'of 462', 'unofficial-have': '9', 'unofficial-hunting': '14' };

const server = http.createServer((req, res) => {
  let f = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
  if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
  if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});

let failed = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail ? ': ' + detail : ''}`); if (!ok) failed++; };

server.listen(0, async () => {
  const B = `http://127.0.0.1:${server.address().port}`;
  fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch();
  const views = [
    ['desktop', { viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2 }],
    ['mobile', { ...devices['iPhone 13'] }],
  ];
  try {
    for (const [name, opts] of views) {
      const ctx = await browser.newContext(opts), p = await ctx.newPage(), errors = [], missing = [];
      await ctx.grantPermissions(['clipboard-read', 'clipboard-write']);
      p.on('pageerror', e => errors.push(e.message));
      p.on('response', r => { if (r.url().startsWith(B) && r.status() >= 400) missing.push(`${r.status()} ${r.url()}`); });
      await p.goto(B + '/', { waitUntil: 'networkidle' });
      await p.waitForTimeout(900);
      for (const [key, want] of Object.entries(EXPECT)) {
        const got = (await p.textContent(`[data-count="${key}"]`)).trim();
        check(`${name} ${key}`, got === want, got === want ? '' : `got "${got}", want "${want}"`);
      }
      // Board: every title has one card, toggles and search filter it.
      const visible = sel => p.$$eval(sel, els => els.filter(e => !e.hidden && e.offsetParent !== null).length);
      check(`${name} 399 cards`, (await p.$$eval('.card', els => els.length)) === 399);
      check(`${name} grids split 352/23/24`, (await visible('#grid-official .card')) === 352 && (await visible('#grid-unofficial .card')) === 23 && (await visible('#grid-circulating .card')) === 24);
      const covers = await p.$$eval('.card img.cover', els => els.length);
      check(`${name} covers on cards`, covers === 366, `${covers}`);
      await p.click('[data-band="phish"]'); await p.waitForTimeout(200);
      const phish = await visible('.card');
      check(`${name} Phish filter`, phish === 97, `${phish}`);
      await p.click('[data-band="all"]'); await p.click('[data-own="have"]'); await p.waitForTimeout(200);
      const have = await visible('.card');
      check(`${name} Have filter`, have === 59, `${have}`);
      await p.click('[data-own="have"]'); await p.fill('#q', 'cornell'); await p.waitForTimeout(400);
      const hits = await p.$$eval('.card:not([hidden]) .title', els => els.map(e => e.textContent));
      check(`${name} search cornell`, hits.some(h => /Cornell/.test(h)), hits.join(' | '));
      await p.fill('#q', 'zzzz nothing'); await p.waitForTimeout(400);
      check(`${name} empty state`, await p.isVisible('#empty'));
      await p.click('#clear'); await p.waitForTimeout(200);
      check(`${name} clear restores all`, (await visible('.card')) === 399);
      // Lists: Need list is the shopping list, Have list is what you own. Numbers match the header math.
      await p.click('.quiet [data-view="need"]'); await p.waitForTimeout(300);
      const needHead = await p.textContent('.lhead p');
      check(`${name} need list totals`, /345 titles · 424 formats to find/.test(needHead), needHead);
      const groups = await p.$$eval('.lgroup h3', els => els.map(e => e.textContent.replace(/\s+/g, ' ').trim()));
      check(`${name} need list groups`, groups.join('|') === 'Must have 84|Nice to have 224|Completist 23|Unofficial, hunting 14Not in official math', groups.join('|'));
      check(`${name} grid hidden in list`, await p.isHidden('#grid-official'));
      await p.click('[data-copy]'); await p.waitForTimeout(300);
      const copied = await p.evaluate(() => navigator.clipboard.readText());
      check(`${name} copy as text`, copied.startsWith('The Vault, Need list') && copied.includes('MUST HAVE') && !copied.includes('\u2014'), copied.slice(0, 80));
      await p.click('[data-band="phish"]'); await p.waitForTimeout(200);
      check(`${name} need list follows band`, (await p.$$eval('.lrow', els => els.every(e => e.classList.contains('phish')))));
      await p.click('[data-band="all"]');
      await p.click('.quiet [data-view="have"]'); await p.waitForTimeout(300);
      const haveHead = await p.textContent('.lhead p');
      check(`${name} have list totals`, /59 titles · 61 copies/.test(haveHead), haveHead);
      await p.screenshot({ path: path.join(SHOTS, `have-list-${name}.png`) });
      await p.click('.lrow[data-slug="for-the-faithful"]'); await p.waitForTimeout(300);
      check(`${name} list row opens editor`, (await p.textContent('#editor h2')).includes('For the Faithful'));
      await p.keyboard.press('Escape'); await p.waitForTimeout(300);
      await p.click('.quiet [data-view="need"]'); await p.waitForTimeout(300);
      await p.evaluate(() => window.scrollTo(0, document.querySelector('#board').offsetTop));
      await p.screenshot({ path: path.join(SHOTS, `need-list-${name}.png`) });
      await p.click('[data-view-back]'); await p.waitForTimeout(300);
      check(`${name} back to board`, (await p.$$eval('.card', els => els.filter(e => !e.hidden && e.offsetParent).length)) === 399);

      // Editing: change a status, see the counts move, survive a reload, export, reset, import.
      const num = k => p.textContent(`[data-count="${k}"]`).then(x => x.trim());
      await p.click('.card[data-slug="dicks-picks-volume-8"]'); await p.waitForTimeout(300);
      check(`${name} editor opens`, await p.isVisible('#editor h2') && (await p.textContent('#editor h2')).includes("Dick's Picks, Volume 8"));
      await p.click('#editor .ed-seg[aria-label="CD status"] button[data-value="have"]'); await p.waitForTimeout(200);
      check(`${name} edit moves counts`, (await num('official-have')) === '53' && (await num('dead-have')) === '44', `${await num('official-have')} / ${await num('dead-have')}`);
      await p.fill('#editor input[data-field="pricePaid"]', '24'); await p.press('#editor input[data-field="pricePaid"]', 'Tab'); await p.waitForTimeout(200);
      check(`${name} card chip updates`, (await p.textContent('.card[data-slug="dicks-picks-volume-8"] .chip.have')).includes('CD'));
      await p.keyboard.press('Escape'); await p.waitForTimeout(300);
      check(`${name} escape closes editor`, await p.isHidden('#editor-wrap'));
      await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(800);
      check(`${name} edit survives reload`, (await num('official-have')) === '53');
      const [dl] = await Promise.all([p.waitForEvent('download'), p.click('#export')]);
      const exported = path.join(SHOTS, `export-${name}.json`);
      await dl.saveAs(exported);
      const ex = JSON.parse(fs.readFileSync(exported, 'utf8'));
      const dp8 = ex.titles.find(t => t.slugKey === 'dicks-picks-volume-8');
      check(`${name} export round-trips`, ex.titles.length === 399 && dp8.cdStatus === 'have' && dp8.pricePaid === '24' && Array.isArray(ex.excluded));
      await p.click('.card[data-slug="dicks-picks-volume-8"]'); await p.waitForTimeout(300);
      await p.click('#editor [data-reset]'); await p.waitForTimeout(200);
      check(`${name} reset to catalog`, (await num('official-have')) === '52');
      await p.keyboard.press('Escape'); await p.waitForTimeout(300);
      await p.setInputFiles('#import-file', exported); await p.waitForTimeout(400);
      const preview = await p.textContent('#import-body');
      check(`${name} import preview`, /1 title change/.test(preview) && /52 of 462/.test(preview) && /53 of 462/.test(preview), preview.replace(/\s+/g, ' ').slice(0, 160));
      await p.click('.imp-go'); await p.waitForTimeout(400);
      check(`${name} import applies`, (await num('official-have')) === '53');
      fs.writeFileSync(path.join(SHOTS, 'bad.json'), '{not json');
      await p.setInputFiles('#import-file', path.join(SHOTS, 'bad.json')); await p.waitForTimeout(300);
      check(`${name} bad import refused`, (await p.textContent('#toast')).includes('not valid JSON') && (await num('official-have')) === '53');
      await p.evaluate(() => localStorage.clear()); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(800);
      check(`${name} cleared back to catalog`, (await num('official-have')) === '52');
      check(`${name} no page errors`, !errors.length, errors.join(' | '));
      check(`${name} no missing files`, !missing.length, missing.join(' | '));
      await p.screenshot({ path: path.join(SHOTS, `header-${name}.png`) });
      await p.evaluate(() => window.scrollTo(0, document.querySelector('#board').offsetTop + 300));
      await p.waitForTimeout(700);
      await p.screenshot({ path: path.join(SHOTS, `board-${name}.png`) });
      await p.click('#fbtn'); await p.click('.opt[data-series="daves"]'); await p.click('[data-own="need"]'); await p.waitForTimeout(500);
      await p.evaluate(() => window.scrollTo(0, document.querySelector('#board').offsetTop));
      await p.waitForTimeout(500);
      await p.screenshot({ path: path.join(SHOTS, `board-filtered-${name}.png`) });
      await p.click('.opt[data-series="any"]'); await p.click('[data-own="need"]'); await p.click('#fbtn');
      await p.evaluate(() => window.scrollTo(0, 0));
      await p.click('.card[data-slug="for-the-faithful"]'); await p.waitForTimeout(500);
      await p.screenshot({ path: path.join(SHOTS, `editor-${name}.png`) });
      await p.keyboard.press('Escape'); await p.waitForTimeout(300);
      await p.click('.appendix summary');
      await p.waitForTimeout(300);
      await p.screenshot({ path: path.join(SHOTS, `full-${name}.png`), fullPage: true });
      await ctx.close();
    }
  } catch (e) { check('run', false, e.message); }
  await browser.close();
  server.close();
  console.log(failed ? `${failed} failed` : 'all ok');
  process.exit(failed ? 1 : 0);
});
