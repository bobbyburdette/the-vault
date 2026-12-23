// Open the board in a desktop and a phone browser, check the live counts, and save screenshots.
//
//   node tools/smoke_test.js [screenshot-dir]
//
// Serves the repo locally and exits 1 on a failed check, a page error or a missing local file.
// Needs Playwright. Run it before every push to main.
//
// The board checks run on a frozen copy of the catalog (tools/fixtures/catalog.json), because the owner's
// Have/Need edits publish to data/catalog.json and move the real numbers on purpose. One check loads the
// real catalog and compares the header with tools/check_counts.py. Sync runs against a fake GitHub API, and
// the Discogs check against a fake Discogs API.
const fs = require('fs'), path = require('path'), http = require('http'), { execFileSync } = require('child_process');
const { chromium, devices } = require(process.env.PW || 'playwright');

const ROOT = path.resolve(__dirname, '..');
const SHOTS = path.resolve(process.argv[2] || path.join(ROOT, 'screenshots'));
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const FIXTURE = path.join(__dirname, 'fixtures', 'catalog.json');
let useFixture = true;
// Header numbers for the frozen fixture.
const EXPECT = { 'dead-have': '43', 'dead-of': 'of 346 · 12%', 'phish-have': '9', 'phish-of': 'of 116 · 8%',
  'official-have': '52', 'official-of': 'of 462 official CDs, LPs and DVDs · 11%', 'unofficial-have': '9', 'unofficial-of': 'of 23 titles' };

const server = http.createServer((req, res) => {
  let f = path.join(ROOT, decodeURIComponent(req.url.split('?')[0]));
  if (useFixture && f === path.join(ROOT, 'data', 'catalog.json')) f = FIXTURE;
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
      // GitHub is out of reach for the board checks, so an owner device keeps its edits in this browser.
      await ctx.route('https://api.github.com/**', r => r.abort('internetdisconnected'));
      p.on('pageerror', e => errors.push(e.message));
      p.on('response', r => { if (r.url().startsWith(B) && r.status() >= 400) missing.push(`${r.status()} ${r.url()}`); });
      await p.goto(B + '/', { waitUntil: 'networkidle' });
      await p.waitForTimeout(900);
      // Home Screen app: the manifest and every icon it names load.
      const app = await p.evaluate(async () => {
        const href = document.querySelector('link[rel="manifest"]')?.getAttribute('href'), touch = document.querySelector('link[rel="apple-touch-icon"]')?.getAttribute('href');
        const m = await fetch(href).then(r => r.json());
        const ok = await Promise.all([touch, ...m.icons.map(i => i.src)].map(u => fetch(u).then(r => r.ok && /image\/png/.test(r.headers.get('content-type')))));
        return { name: m.name, display: m.display, icons: m.icons.length, ok: ok.every(Boolean) };
      });
      check(`${name} Home Screen icon and manifest`, app.name === 'The Vault' && app.display === 'standalone' && app.icons === 4 && app.ok, JSON.stringify(app));
      for (const [key, want] of Object.entries(EXPECT)) {
        const got = (await p.textContent(`[data-count="${key}"]`)).trim();
        check(`${name} ${key}`, got === want, got === want ? '' : `got "${got}", want "${want}"`);
      }
      // Board: every title has one card, toggles and search filter it.
      const visible = sel => p.$$eval(sel, els => els.filter(e => !e.hidden && e.offsetParent !== null).length);
      check(`${name} 375 cards`, (await p.$$eval('.card', els => els.length)) === 375);
      check(`${name} grids split 352/23, no circulating`, (await visible('#grid-official .card')) === 352 && (await visible('#grid-unofficial .card')) === 23 && !(await p.$('#grid-circulating')));
      check(`${name} result line has no circulating`, !/circulating/i.test(await p.textContent('#result')), await p.textContent('#result'));
      const covers = await p.$$eval('.card img.cover', els => els.length);
      check(`${name} every card has a cover (real or drawn)`, covers === 375, `${covers}`);
      check(`${name} filters open by default on desktop only`, (await p.isVisible('#fpanel')) === (name === 'desktop'));
      check(`${name} default sort is release year`, await p.isVisible('.opt.on[data-sort="year"]') || (name === 'mobile' && (await p.$eval('.opt.on[data-sort]', e => e.dataset.sort)) === 'year'));
      const years = await p.$$eval('#grid-official .card .meta span:last-child', els => els.slice(0, 40).map(e => Number(e.textContent) || 9999));
      const vols = await p.$$eval('#grid-official .card .title', els => els.map(e => e.textContent));
      const series = [/^Dave's Picks, Volume (\d+)$/, /^Dick's Picks, Volume (\d+)$/, /^Live Phish, Volume (\d+)$/, /^LP on LP (\d+)$/, /^Road Trips Vol\. (\d+) No\. (\d+)/];
      const outOfOrder = series.flatMap(re => { const n = vols.map(t => re.exec(t)).filter(Boolean).map(m => Number(m[1]) * 100 + Number(m[2] || 0)); return n.filter((v, i) => i && n[i - 1] > v).map(v => `${re.source.slice(1, 12)} ${v}`); });
      check(`${name} numbered series in volume order`, !outOfOrder.length, outOfOrder.join(', '));
      check(`${name} cards in release year order`, years.every((y, i) => !i || years[i - 1] <= y), years.slice(0, 6).join(','));
      await p.click('[data-band="phish"]'); await p.waitForTimeout(200);
      const phish = await visible('.card');
      check(`${name} Phish filter`, phish === 85, `${phish}`);
      await p.click('[data-band="all"]'); await p.click('[data-own="have"]'); await p.waitForTimeout(200);
      const have = await visible('.card');
      check(`${name} Have filter`, have === 59, `${have}`);
      await p.click('[data-own="have"]'); await p.fill('#q', 'cornell'); await p.waitForTimeout(400);
      const hits = await p.$$eval('.card:not([hidden]) .title', els => els.map(e => e.textContent));
      check(`${name} search cornell`, hits.some(h => /Cornell/.test(h)), hits.join(' | '));
      await p.fill('#q', 'zzzz nothing'); await p.waitForTimeout(400);
      check(`${name} empty state`, await p.isVisible('#empty'));
      await p.click('#clear'); await p.waitForTimeout(200);
      check(`${name} clear restores all`, (await visible('.card')) === 375);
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
      check(`${name} back to board`, (await p.$$eval('.card', els => els.filter(e => !e.hidden && e.offsetParent).length)) === 375);

      // Editing: change a status, see the counts move, survive a reload, export, reset, import.
      const num = k => p.textContent(`[data-count="${k}"]`).then(x => x.trim());

      // Visitors browse read-only: no edit tools, a details panel with nothing to change, and the write paths refuse.
      check(`${name} visitor sees no edit tools`, await p.isHidden('.quiet [data-add]') && await p.isHidden('.data-bar') && await p.isHidden('#owner-pill') && await p.isVisible('#owner-login'));
      check(`${name} visitor sort leaves out Recently acquired`, !(await p.$('.opt[data-sort="acquired"]')));
      await p.click('.card[data-slug="dicks-picks-volume-8"]'); await p.waitForTimeout(300);
      check(`${name} visitor details are read-only`, (await p.textContent('#editor h2')).includes("Dick's Picks, Volume 8")
        && !(await p.$('#editor input, #editor textarea, #editor .ed-seg, #editor [data-reset]')) && /CD · /.test(await p.textContent('#editor .ro-rows')));
      // eBay: each format's row has a search in that format's category and the same search's sold listings.
      const eb = await p.$$eval('#editor .ro-row', rows => rows.map(r => [r.querySelector('.chip').textContent, ...[...r.querySelectorAll('.eb a')].map(a => a.href)]));
      check(`${name} visitor eBay links per format`, eb.length >= 1 && eb.every(([c, find, sold]) => find && sold && find.startsWith('https://www.ebay.com/sch/i.html?_nkw=Grateful%20Dead%20Dick')
        && sold === find + '&LH_Sold=1&LH_Complete=1' && (!/^CD/.test(c) || find.endsWith('&_sacat=176984')) && (!/^LP/.test(c) || find.endsWith('&_sacat=176985'))), JSON.stringify(eb));
      // Track list: loaded when the panel opens, Dead songs link to First Last Best, a single show gets its show link.
      await p.waitForSelector('#ed-tracks:not([hidden]) .tr-list', { timeout: 4000 }).catch(() => {});
      const tl = await p.evaluate(() => ({ n: document.querySelectorAll('#ed-tracks .tr-list li').length, groups: document.querySelectorAll('#ed-tracks .tr-group').length,
        song: document.querySelector('#ed-tracks .tr-t a')?.href || '', show: document.querySelector('#ed-tracks .tr-show')?.href || '', src: document.querySelector('#ed-tracks .tr-src a')?.href || '' }));
      check(`${name} details show the track list`, tl.n >= 20 && tl.groups === 3 && /^https:\/\/firstlastbest\.com\/song\/[a-z0-9-]+\/$/.test(tl.song)
        && tl.show === 'https://firstlastbest.com/show/1970-05-02/' && /musicbrainz\.org\/release\//.test(tl.src), JSON.stringify(tl));
      await p.screenshot({ path: path.join(SHOTS, `details-visitor-${name}.png`) });
      await p.keyboard.press('Escape'); await p.waitForTimeout(300);
      // A big box folds each disc shut; a title with no track list says so instead of guessing.
      await p.evaluate(() => openEditor('30-trips-around-the-sun-80-cd-box'));
      await p.waitForSelector('#ed-tracks:not([hidden]) details', { timeout: 4000 }).catch(() => {});
      const box = await p.$$eval('#ed-tracks details', els => [els.length, els.filter(e => e.open).length]);
      check(`${name} a box folds its discs`, box[0] === 80 && box[1] === 0, box.join('/'));
      await p.keyboard.press('Escape'); await p.waitForTimeout(300);
      // A list from deaddisc.com (no MusicBrainz release) shows its sides, show link and source, with no song lengths.
      await p.evaluate(() => openEditor('boston-garden-may-7-1977'));
      await p.waitForSelector('#ed-tracks:not([hidden]) .tr-list', { timeout: 4000 }).catch(() => {});
      const dd = await p.evaluate(() => ({ n: document.querySelectorAll('#ed-tracks .tr-list li').length, groups: document.querySelectorAll('#ed-tracks .tr-group').length,
        show: document.querySelector('#ed-tracks .tr-show')?.href || '', src: document.querySelector('#ed-tracks .tr-src a')?.href || '',
        times: [...document.querySelectorAll('#ed-tracks .tr-s')].filter(e => e.textContent.trim()).length }));
      check(`${name} deaddisc track list`, dd.n === 20 && dd.groups === 10 && dd.show.endsWith('/show/1977-05-07/') && dd.src.includes('deaddisc.com') && dd.times === 0, JSON.stringify(dd));
      await p.keyboard.press('Escape'); await p.waitForTimeout(300);
      // A title not in data/tracks/index.json says so without asking for a file (long-strange-trip: no source lists its songs).
      const asked = []; p.on('request', q => { if (q.url().includes('/data/tracks/long-strange-trip')) asked.push(q.url()); });
      await p.evaluate(() => openEditor('long-strange-trip')); await p.waitForTimeout(500);
      check(`${name} missing track list says not found`, /Track list not found yet/.test(await p.textContent('#ed-tracks').catch(() => '')) && await p.isVisible('#ed-tracks') && !asked.length);
      await p.keyboard.press('Escape'); await p.waitForTimeout(300);
      const tamper = await p.evaluate(() => { setField('dicks-picks-volume-8', 'cdStatus', 'have'); openAdd(); return [localStorage.getItem('vault-v1') || '', document.querySelector('#add-wrap').hidden]; });
      check(`${name} visitor write paths refuse`, (await num('official-have')) === '52' && !tamper[0].includes('dicks-picks-volume-8') && tamper[1]);
      // A browser holding old owner edits shows the published collection until you log in, and keeps the edits stored.
      await p.evaluate(() => localStorage.setItem('vault-v1', JSON.stringify({ tracking: { 'dicks-picks-volume-8': { cdStatus: 'have', pricePaid: '99' } },
        custom: [{ slugKey: 'find-test', title: 'Private find', band: 'dead', grp: 'find', isCustom: true, mediums: 'cd', status: 'have', releaseYear: '1977' }] })));
      await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(800);
      check(`${name} old owner edits stay hidden and stored`, (await num('official-have')) === '52' && (await p.$$('#grid-finds .card')).length === 0
        && !(await p.textContent('body')).includes('Private find') && (await p.evaluate(() => localStorage.getItem('vault-v1'))).includes('"99"'));
      await p.evaluate(() => window.scrollTo(0, document.body.scrollHeight)); await p.click('#owner-login'); await p.waitForTimeout(200);
      check(`${name} owner login opens in the footer`, await p.isVisible('.site-foot #login') && await p.isVisible('#pw'));
      await p.click('#login-cancel');
      // A cover that will not load gives way to the drawn tile.
      await p.route('**/covers/aoxomoxoa.webp*', r => r.fulfill({ status: 404, body: '' }));
      await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(800);
      await p.$eval('.card[data-slug="aoxomoxoa"]', e => e.scrollIntoView()); await p.waitForTimeout(600);
      check(`${name} broken cover falls back to the tile`, !!(await p.$('.card[data-slug="aoxomoxoa"] .tile')) && !(await p.$('.card[data-slug="aoxomoxoa"] img')));
      await p.unroute('**/covers/aoxomoxoa.webp*');
      missing.splice(0, missing.length, ...missing.filter(m => !m.includes('aoxomoxoa')));

      // Owner from here on: this device has a key.
      await p.evaluate(() => { localStorage.clear(); localStorage.setItem('vault-key', 'test-key'); }); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(800);
      check(`${name} owner sees the tools`, await p.isVisible('.quiet [data-add]') && await p.isVisible('#owner-pill') && await p.isHidden('#owner-login') && !!(await p.$('.opt[data-sort="acquired"]')));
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
      check(`${name} export round-trips`, ex.titles.length === 375 && dp8.cdStatus === 'have' && dp8.pricePaid === '24' && Array.isArray(ex.excluded));
      await p.click('.card[data-slug="dicks-picks-volume-8"]'); await p.waitForTimeout(300);
      const foot = await p.textContent('#editor .ed-foot');
      check(`${name} no Reset button or change count`, !(await p.$('#editor [data-reset]')) && !/from the catalog/.test(foot) && /Saves here and syncs|Saved in this browser/.test(foot), foot);
      // Take the edit back out of storage so the import below has something to bring back.
      await p.evaluate(() => { const s = JSON.parse(localStorage.getItem('vault-v1')); delete s.tracking['dicks-picks-volume-8']; localStorage.setItem('vault-v1', JSON.stringify(s)); });
      await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(800);
      check(`${name} back to the catalog numbers`, (await num('official-have')) === '52');
      await p.keyboard.press('Escape'); await p.waitForTimeout(300);
      await p.setInputFiles('#import-file', exported); await p.waitForTimeout(400);
      const preview = await p.textContent('#import-body');
      check(`${name} import preview`, /1 title change/.test(preview) && /52 of 462/.test(preview) && /53 of 462/.test(preview), preview.replace(/\s+/g, ' ').slice(0, 160));
      await p.click('.imp-go'); await p.waitForTimeout(400);
      check(`${name} import applies`, (await num('official-have')) === '53');
      fs.writeFileSync(path.join(SHOTS, 'bad.json'), '{not json');
      await p.setInputFiles('#import-file', path.join(SHOTS, 'bad.json')); await p.waitForTimeout(300);
      check(`${name} bad import refused`, (await p.textContent('#toast')).includes('not valid JSON') && (await num('official-have')) === '53');
      await p.evaluate(() => { localStorage.clear(); localStorage.setItem('vault-key', 'test-key'); }); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(800);
      check(`${name} cleared back to catalog`, (await num('official-have')) === '52');

      // Add a find: own section, never counted, survives reload and export/import, deletes cleanly.
      const headerNums = async () => (await Promise.all(Object.keys(EXPECT).map(k => num(k)))).join('|');
      const baseline = await headerNums();
      await p.click('.quiet [data-add]'); await p.waitForTimeout(200);
      check(`${name} add dialog opens`, await p.isVisible('#add-body form'));
      await p.click('#add-body .imp-go'); await p.waitForTimeout(100);
      check(`${name} add needs a title`, await p.isVisible('#add-body .add-err'));
      await p.fill('#add-body [name="title"]', 'Barton Hall soundboard test pressing');
      await p.fill('#add-body [name="year"]', '1977');
      check(`${name} add error clears on typing`, await p.isHidden('#add-body .add-err'));
      await p.fill('#add-body [name="recorded"]', 'May 8, 1977, Barton Hall');
      await p.click('#add-body [data-fmt="cd"]');
      await p.screenshot({ path: path.join(SHOTS, `add-find-${name}.png`) });
      await p.click('#add-body .imp-go'); await p.waitForTimeout(400);
      check(`${name} find opens in editor`, (await p.textContent('#editor h2')).includes('Barton Hall soundboard'));
      check(`${name} find not counted`, (await headerNums()) === baseline, await headerNums());
      await p.click('#editor [data-fmt="dvd"]'); await p.waitForTimeout(200);
      await p.click('#editor .ed-seg[aria-label="DVD status"] button[data-value="need"]'); await p.waitForTimeout(200);
      await p.screenshot({ path: path.join(SHOTS, `find-editor-${name}.png`) });
      await p.keyboard.press('Escape'); await p.waitForTimeout(300);
      const findChips = await p.$$eval('#grid-finds .card .chip', els => els.map(e => e.className.split(' ')[1] + ':' + e.textContent.replace(/\W/g, '')));
      check(`${name} find card in its section`, await p.isVisible('#finds') && findChips.join(',') === 'have:CD,have:LP,need:DVD', findChips.join(','));
      check(`${name} result line counts finds`, (await p.textContent('#result')).includes('1 find'));
      check(`${name} still not counted`, (await headerNums()) === baseline);
      await p.evaluate(() => window.scrollTo(0, document.querySelector('#finds').offsetTop - 140)); await p.waitForTimeout(400);
      await p.screenshot({ path: path.join(SHOTS, `finds-${name}.png`) });
      await p.click('.quiet [data-view="need"]'); await p.waitForTimeout(300);
      check(`${name} need list has finds group`, (await p.textContent('#vlist')).includes('Your finds, hunting'));
      await p.click('.quiet [data-view="have"]'); await p.waitForTimeout(300);
      check(`${name} have list has finds group`, (await p.textContent('#vlist')).includes('Your finds'));
      await p.click('[data-view-back]'); await p.waitForTimeout(300);
      await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(800);
      check(`${name} find survives reload`, (await p.$$('#grid-finds .card')).length === 1 && (await headerNums()) === baseline);
      const [dl2] = await Promise.all([p.waitForEvent('download'), p.click('#export')]);
      const exported2 = path.join(SHOTS, `export-find-${name}.json`);
      await dl2.saveAs(exported2);
      const ex2 = JSON.parse(fs.readFileSync(exported2, 'utf8'));
      const f = ex2.titles.find(t => t.isCustom);
      check(`${name} find exports`, ex2.titles.length === 376 && f && f.grp === 'find' && f.mediums === 'cd,vinyl,dvd' && f.status === 'need');
      await p.click('#grid-finds .card'); await p.waitForTimeout(300);
      await p.click('#editor [data-delete]'); await p.waitForTimeout(100);
      check(`${name} delete asks twice`, (await p.$$('#grid-finds .card')).length === 1);
      await p.click('#editor [data-delete]'); await p.waitForTimeout(400);
      check(`${name} find deleted`, (await p.$$('#grid-finds .card')).length === 0 && await p.isHidden('#finds') && await p.isHidden('#editor-wrap'));
      await p.setInputFiles('#import-file', exported2); await p.waitForTimeout(400);
      check(`${name} import preview names finds`, (await p.textContent('#import-body')).includes('1 of your finds'));
      await p.click('.imp-go'); await p.waitForTimeout(400);
      check(`${name} find comes back on import`, (await p.$$('#grid-finds .card')).length === 1 && (await headerNums()) === baseline);
      // A find that claims to be an official studio album with Have still never counts.
      ex2.titles.find(t => t.isCustom).grp = 'studio';
      fs.writeFileSync(exported2, JSON.stringify(ex2));
      await p.setInputFiles('#import-file', exported2); await p.waitForTimeout(400);
      await p.click('.imp-go'); await p.waitForTimeout(400);
      check(`${name} disguised find not counted`, (await headerNums()) === baseline && (await p.$$('#grid-finds .card')).length === 1);
      await p.evaluate(() => { localStorage.clear(); localStorage.setItem('vault-key', 'test-key'); }); await p.reload({ waitUntil: 'networkidle' }); await p.waitForTimeout(800);
      check(`${name} no page errors`, !errors.length, errors.join(' | '));
      check(`${name} no missing files`, !missing.length, missing.join(' | '));
      await p.screenshot({ path: path.join(SHOTS, `header-${name}.png`) });
      await p.evaluate(() => window.scrollTo(0, document.querySelector('#board').offsetTop + 300));
      await p.waitForTimeout(700);
      await p.screenshot({ path: path.join(SHOTS, `board-${name}.png`) });
      if (await p.isHidden('#fpanel')) await p.click('#fbtn');
      await p.click('.opt[data-series="daves"]'); await p.click('[data-own="need"]'); await p.waitForTimeout(500);
      await p.evaluate(() => window.scrollTo(0, document.querySelector('#board').offsetTop));
      await p.waitForTimeout(500);
      await p.screenshot({ path: path.join(SHOTS, `board-filtered-${name}.png`) });
      // The logo goes home and resets search, filters, sort and view.
      await p.fill('#q', 'winterland'); await p.click('.opt[data-sort="title"]'); await p.waitForTimeout(300);
      await p.click('.card:not([hidden])'); await p.waitForTimeout(300);
      await p.evaluate(() => document.querySelector('.home').click()); await p.waitForTimeout(400);
      check(`${name} logo resets everything`, (await p.inputValue('#q')) === '' && await p.isHidden('#editor-wrap') && (await visible('.card')) === 375
        && (await p.$eval('.opt.on[data-sort]', e => e.dataset.sort)) === 'year' && (await p.$eval('.opt.on[data-series]', e => e.dataset.series)) === 'any'
        && new URL(p.url()).search === '' && (await p.evaluate(() => scrollY)) === 0 && (await p.isVisible('#fpanel')) === (name === 'desktop'));
      // Count tiles filter the board to what you have. Fixture: 41 Dead titles, 9 Phish, 50 in all.
      const officialShown = () => p.$$eval('#grid-official .card:not([hidden])', els => els.length);
      const tileChecks = [];
      // Format chips on the band cards filter to that band's haves in that format. Fixture: 33 Dead LPs.
      for (const [tile, n, band] of [['dead', 41, 'dead'], ['phish', 9, 'phish'], ['official', 50, 'all'], ['dead-vinyl', 33, 'dead']]) {
        await p.click(`[data-tile="${tile}"]`); await p.waitForTimeout(400);
        tileChecks.push(`${tile}:${await officialShown()}`);
        const ok = (await officialShown()) === n && await p.$eval(`[data-tile="${tile}"]`, e => e.classList.contains('on'))
          && (await p.$eval('[data-own="have"]', e => e.classList.contains('on'))) && (await p.$eval('.cbar [data-band].on', e => e.dataset.band)) === band;
        check(`${name} ${tile} tile shows your haves`, ok, tileChecks.join(' '));
      }
      if (name === 'desktop') {
        await p.click('[data-tile="dead"]'); await p.waitForTimeout(400);
        await p.evaluate(() => window.scrollTo(0, 0)); await p.waitForTimeout(300);
        await p.screenshot({ path: path.join(SHOTS, `tile-dead-${name}.png`) });
      } else {
        await p.click('[data-tile="dead"]'); await p.waitForTimeout(700);
        await p.screenshot({ path: path.join(SHOTS, `tile-dead-${name}.png`) });
      }
      await p.click('[data-tile="dead"]'); await p.waitForTimeout(400);
      check(`${name} clicking the tile again clears it`, (await visible('.card')) === 375 && !(await p.$('[data-tile].on')));
      // Back to top: hidden near the top, shows two screens down, takes you up, hides under the editor.
      const pillShown = () => p.$eval('#totop', e => e.classList.contains('show'));
      await p.evaluate(() => scrollTo(0, 0)); await p.waitForTimeout(300);
      const hiddenAtTop = !(await pillShown()) && !(await p.$eval('#tobottom', e => e.classList.contains('show')));
      await p.evaluate(() => scrollTo(0, innerHeight * 6)); await p.waitForTimeout(500);
      const shownDown = await pillShown();
      await p.screenshot({ path: path.join(SHOTS, `totop-${name}.png`) });
      await p.evaluate(() => { for (let y = innerHeight / 2; y < innerHeight; y += 20) { const c = document.elementFromPoint(innerWidth / 3, y).closest('.card'); if (c) return c.click(); } }); await p.waitForTimeout(400);
      const hiddenUnderEditor = !(await pillShown());
      await p.keyboard.press('Escape'); await p.waitForTimeout(400);
      // Closing the editor leaves you where you were, even if a tile had focus before.
      check(`${name} closing the editor keeps your place`, (await p.evaluate(() => scrollY)) > 0, String(await p.evaluate(() => scrollY)));
      const backAfterEditor = await pillShown();
      // Bottom: shows partway down, takes you to the end, then hides.
      const bottomShown = () => p.$eval('#tobottom', e => e.classList.contains('show'));
      const bottomDown = await bottomShown();
      if (bottomDown) { await p.click('#tobottom'); await p.waitForTimeout(1800); }
      const atEnd = await p.evaluate(() => document.documentElement.scrollHeight - innerHeight - scrollY < 4);
      check(`${name} bottom pill`, bottomDown && atEnd && !(await bottomShown()) && await pillShown(), `shown:${bottomDown} end:${atEnd}`);
      if (backAfterEditor) { await p.click('#totop'); await p.waitForTimeout(2500); }
      check(`${name} back to top pill`, hiddenAtTop && shownDown && hiddenUnderEditor && backAfterEditor && (await p.evaluate(() => scrollY)) === 0 && !(await pillShown()),
        `top:${hiddenAtTop} down:${shownDown} editor:${hiddenUnderEditor} back:${backAfterEditor} y:${await p.evaluate(() => scrollY)}`);
      await p.evaluate(() => window.scrollTo(0, 0));
      await p.click('.card[data-slug="for-the-faithful"]'); await p.waitForTimeout(500);
      await p.screenshot({ path: path.join(SHOTS, `editor-${name}.png`) });
      // The close button is always on screen, even scrolled to the bottom of the editor.
      const closeBox = () => p.$eval('#editor .ed-close', e => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && r.width >= 40; });
      const atTop = await closeBox();
      await p.$eval('#editor', e => { e.scrollTop = e.scrollHeight; }); await p.waitForTimeout(200);
      const atBottom = await closeBox();
      await p.screenshot({ path: path.join(SHOTS, `editor-scrolled-${name}.png`) });
      check(`${name} close button stays on screen`, atTop && atBottom, `top:${atTop} bottom:${atBottom}`);
      await p.click('#editor .ed-close'); await p.waitForTimeout(400);
      await p.click('.card[data-slug="dicks-picks-volume-8"]'); await p.waitForTimeout(400);
      check(`${name} next album opens at the top`, (await p.$eval('#editor', e => e.scrollTop)) === 0, String(await p.$eval('#editor', e => e.scrollTop)));
      await p.click('#editor .ed-close'); await p.waitForTimeout(400);
      check(`${name} close button closes`, await p.isHidden('#editor-wrap') && !new URL(p.url()).searchParams.has('t'));
      // Phones: no text box under 16px (iPhone zooms in on those and the page goes loose), and nothing wider than the screen.
      if (name === 'mobile') {
        await p.click('.card[data-slug="for-the-faithful"]'); await p.waitForTimeout(400);
        const small = await p.$$eval('input:not([type=hidden]):not(.sr-only), textarea, select', els => els.filter(e => parseFloat(getComputedStyle(e).fontSize) < 16).map(e => e.id || e.dataset.field || e.className));
        const locked = await p.$eval('#editor', e => getComputedStyle(e).overflowX === 'hidden' && e.scrollWidth <= e.clientWidth);
        check(`${name} album panel cannot slide sideways`, locked);
        await p.click('#editor .ed-close'); await p.waitForTimeout(400);
        const wide = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        check(`${name} no zoom-in text boxes and no sideways scroll`, !small.length && wide <= 0, `small:${small.join(',')} wide:${wide}`);
      }
      // The phone's Back gesture closes the editor and stays on the page.
      const before = p.url();
      await p.click('.card[data-slug="for-the-faithful"]'); await p.waitForTimeout(400);
      await p.goBack(); await p.waitForTimeout(500);
      check(`${name} back closes the editor`, await p.isHidden('#editor-wrap') && p.url() === before, p.url());
      await p.click('.card[data-slug="for-the-faithful"]'); await p.waitForTimeout(400);
      await p.keyboard.press('Escape'); await p.waitForTimeout(400);
      check(`${name} escape still closes`, await p.isHidden('#editor-wrap') && p.url() === before, p.url());
      await p.click('.appendix summary');
      await p.waitForTimeout(300);
      await p.screenshot({ path: path.join(SHOTS, `full-${name}.png`), fullPage: true });
      await ctx.close();
    }
    await realCatalog(browser, B);
    await syncTests(browser, B);
    await discogsTests(browser, B);
  } catch (e) { check('run', false, e.stack || e.message); }
  await browser.close();
  server.close();
  console.log(failed ? `${failed} failed` : 'all ok');
  process.exit(failed ? 1 : 0);
});

// The real, published catalog: the header must agree with the Python rules.
async function realCatalog(browser, B) {
  useFixture = false;
  const py = JSON.parse(execFileSync('python3', [path.join(__dirname, 'check_counts.py'), '--json']).toString());
  const ctx = await browser.newContext(), p = await ctx.newPage();
  // Logged in, offline: the Extras checks below edit a status.
  await ctx.route('https://api.github.com/**', r => r.abort('internetdisconnected'));
  await ctx.addInitScript(() => localStorage.setItem('vault-key', 'test-key'));
  await p.goto(B + '/', { waitUntil: 'networkidle' }); await p.waitForTimeout(800);
  const n = k => p.textContent(`[data-count="${k}"]`).then(x => x.trim());
  const ok = (await n('official-have')) === String(py.have) && (await n('official-of')) === `of ${py.slots} official CDs, LPs and DVDs · ${Math.round(100 * py.have / py.slots)}%`
    && (await n('dead-have')) === String(py.dead[0]) && (await n('phish-have')) === String(py.phish[0])
    && (await n('unofficial-have')) === String(py.unofficial_have) && (await n('unofficial-of')) === `of ${py.unofficial_have + py.unofficial_hunting} titles`;
  check('real catalog header matches check_counts', ok, `${await n('official-have')} ${await n('official-of')}`);
  check('real catalog cards', (await p.$$('.card')).length === py.titles);
  const chips = await p.$$eval('[data-fmts] [data-fmt]', els => els.map(e => `${e.closest('[data-fmts]').dataset.fmts}-${e.dataset.fmt} ${e.querySelector('i').textContent}`));
  const wantChips = ['dead', 'phish'].flatMap(b => ['cd', 'vinyl', 'dvd'].filter(f => py[`${b}-${f}`]).map(f => `${b}-${f} ${py[`${b}-${f}`][0]}/${py[`${b}-${f}`][1]}`));
  check('band cards show a chip per format matching check_counts', chips.join('|') === wantChips.join('|'), chips.join('|'));
  await extrasTests(p, py, n);
  await ctx.close();
  useFixture = true;
}

// A stand-in for the GitHub contents API: files with shas, ETags, 409 on a stale sha, 401 on a bad key.
function fakeGitHub() {
  let n = 0;
  const sha = () => `sha${++n}`;
  const files = new Map([['bobbyburdette/the-vault/data/catalog.json', { text: fs.readFileSync(FIXTURE, 'utf8'), sha: sha() }]]);
  const gh = { files, commits: [], offline: false, failNextPut: 0, puts: 0 };
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': 'GET, PUT', 'Access-Control-Expose-Headers': 'ETag' };
  gh.route = async route => {
    const req = route.request();
    if (gh.offline) return route.abort('internetdisconnected');
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const m = /^\/repos\/([^/]+\/[^/]+)\/contents\/(.+)$/.exec(new URL(req.url()).pathname);
    const id = `${m[1]}/${m[2]}`, f = files.get(id);
    // The site repo is public: anyone can read it. Writing, and reading the private repo, need the key.
    const open = req.method() === 'GET' && m[1] === 'bobbyburdette/the-vault' && !req.headers().authorization;
    if (!open && req.headers().authorization !== 'Bearer good-key') return route.fulfill({ status: 401, headers: cors, body: '{"message":"Bad credentials"}' });
    if (req.method() === 'GET') {
      if (!f) return route.fulfill({ status: 404, headers: cors, body: '{}' });
      if (/raw/.test(req.headers().accept || '')) return route.fulfill({ status: 200, headers: { ...cors, 'Content-Type': 'text/plain' }, body: f.text });
      const etag = `"${f.sha}"`;
      if (req.headers()['if-none-match'] === etag) return route.fulfill({ status: 304, headers: { ...cors, ETag: etag } });
      return route.fulfill({ status: 200, headers: { ...cors, ETag: etag, 'Content-Type': 'application/json' }, body: JSON.stringify({ sha: f.sha, encoding: 'base64', content: Buffer.from(f.text).toString('base64') }) });
    }
    const body = JSON.parse(req.postData());
    gh.puts++;
    if (gh.failNextPut > 0) { gh.failNextPut--; return route.fulfill({ status: 409, headers: cors, body: '{}' }); }
    if (f ? body.sha !== f.sha : body.sha) return route.fulfill({ status: 409, headers: cors, body: '{}' });
    const next = { text: Buffer.from(body.content, 'base64').toString('utf8'), sha: sha() };
    files.set(id, next);
    gh.commits.push({ id, message: body.message, before: f ? f.text : '', after: next.text });
    return route.fulfill({ status: f ? 200 : 201, headers: { ...cors, 'Content-Type': 'application/json' }, body: JSON.stringify({ content: { sha: next.sha } }) });
  };
  gh.json = id => { const f = files.get(id); return f && JSON.parse(f.text); };
  return gh;
}

async function syncTests(browser, B) {
  const gh = fakeGitHub();
  const PUB = 'bobbyburdette/the-vault/data/catalog.json', PRIV = 'bobbyburdette/the-vault-data/vault.json';
  const errors = [];
  const device = async opts => {
    const ctx = await browser.newContext(opts);
    await ctx.route('https://api.github.com/**', gh.route);
    await ctx.addInitScript(() => localStorage.setItem('vault-sync-delay', '300'));
    const p = await ctx.newPage();
    p.on('pageerror', e => errors.push(e.message));
    p.num = k => p.textContent(`[data-count="${k}"]`).then(x => x.trim());
    p.bar = () => p.textContent('#data-state');
    p.settle = async () => { await p.waitForTimeout(400); await p.waitForFunction(() => !/Syncing|waiting/.test(document.querySelector('#data-state').textContent), null, { timeout: 8000 }); await p.waitForTimeout(200); };
    return { ctx, p };
  };
  const desk = { viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2 };

  // Device A, the Mac: the setup link connects it and seeds the private copy.
  const A = await device(desk);
  await A.p.goto(B + '/#k=good-key', { waitUntil: 'networkidle' }); await A.p.settle();
  check('sync: setup link stores the key and leaves the address bar', (await A.p.evaluate(() => localStorage.getItem('vault-key'))) === 'good-key' && !A.p.url().includes('#'));
  check('sync: first sync creates the private file', !!gh.json(PRIV));
  check('sync: bar says synced', /^Synced/.test(await A.p.bar()), await A.p.bar());

  // A marks a CD as Have and enters a price: the status goes public, the price stays private.
  await A.p.click('.card[data-slug="dicks-picks-volume-8"]'); await A.p.waitForTimeout(300);
  await A.p.click('#editor .ed-seg[aria-label="CD status"] button[data-value="have"]');
  await A.p.fill('#editor input[data-field="pricePaid"]', '24'); await A.p.press('#editor input[data-field="pricePaid"]', 'Tab');
  await A.p.settle();
  const pub = gh.json(PUB).titles.find(t => t.slugKey === 'dicks-picks-volume-8');
  const priv = gh.json(PRIV);
  check('sync: status published', pub.cdStatus === 'have' && (await A.p.num('official-have')) === '53');
  check('sync: price kept private', pub.pricePaid === '' && priv.tracking['dicks-picks-volume-8'].pricePaid === '24' && !('cdStatus' in priv.tracking['dicks-picks-volume-8']));
  const pubCommit = gh.commits.filter(c => c.id === PUB).pop();
  const changedLines = pubCommit.after.split('\n').filter((l, i) => l !== pubCommit.before.split('\n')[i]).length;
  check('sync: public commit touches one line and names the title', changedLines === 1 && /Dick's Picks, Volume 8/.test(pubCommit.message), `${changedLines} lines, "${pubCommit.message}"`);
  await A.p.keyboard.press('Escape');
  await A.p.evaluate(() => scrollTo(0, document.querySelector('.data-bar').offsetTop - 300)); await A.p.waitForTimeout(300);
  await A.p.screenshot({ path: path.join(SHOTS, 'sync-desktop.png') });

  // Device B, the phone: opening the setup link pulls everything A did.
  const Bp = await device({ ...devices['iPhone 13'] });
  await Bp.p.goto(B + '/#k=good-key', { waitUntil: 'networkidle' }); await Bp.p.settle();
  check('sync: phone sees the published status', (await Bp.p.num('official-have')) === '53');
  await Bp.p.click('.card[data-slug="dicks-picks-volume-8"]'); await Bp.p.waitForTimeout(300);
  check('sync: phone sees the private price', (await Bp.p.inputValue('#editor input[data-field="pricePaid"]')) === '24');
  await Bp.p.keyboard.press('Escape'); await Bp.p.waitForTimeout(300);

  // B goes offline, edits, and catches up when the signal comes back.
  gh.offline = true; await Bp.ctx.setOffline(true);
  await Bp.p.click('.card[data-slug="for-the-faithful"]'); await Bp.p.waitForTimeout(300);
  await Bp.p.fill('#editor textarea[data-field="userNotes"]', 'Zebra test note'); await Bp.p.press('#editor textarea[data-field="userNotes"]', 'Tab');
  await Bp.p.click('#editor .ed-seg[aria-label="CD status"] button[data-value="ordered"]');
  await Bp.p.keyboard.press('Escape'); await Bp.p.waitForTimeout(800);
  check('sync: offline edits wait on the device', /Offline\. 1 change/.test(await Bp.p.bar()), await Bp.p.bar());
  await Bp.p.evaluate(() => scrollTo(0, document.querySelector('.data-bar').offsetTop - 200)); await Bp.p.waitForTimeout(200);
  await Bp.p.screenshot({ path: path.join(SHOTS, 'sync-offline-mobile.png') });
  gh.offline = false; await Bp.ctx.setOffline(false); await Bp.p.waitForTimeout(300); await Bp.p.settle();
  check('sync: back online, the edits land', gh.json(PRIV).tracking['for-the-faithful']?.userNotes === 'Zebra test note' && gh.json(PUB).titles.find(t => t.slugKey === 'for-the-faithful').cdStatus === 'ordered');
  check('sync: notes never reach the public file', !fs.readFileSync(FIXTURE, 'utf8').includes('Zebra test note') && !gh.files.get(PUB).text.includes('Zebra test note'));

  // A reloads and sees B's work.
  await A.p.reload({ waitUntil: 'networkidle' }); await A.p.settle();
  await A.p.click('.card[data-slug="for-the-faithful"]'); await A.p.waitForTimeout(300);
  check('sync: Mac sees the phone edits', (await A.p.inputValue('#editor textarea[data-field="userNotes"]')) === 'Zebra test note'
    && (await A.p.getAttribute('#editor .ed-seg[aria-label="CD status"] button[data-value="ordered"]', 'aria-checked')) === 'true');
  await A.p.keyboard.press('Escape'); await A.p.waitForTimeout(300);

  // A save collides with another device: it reads again and retries, and nobody's change is lost.
  const other = gh.json(PRIV); other.tracking['american-beauty'] = { condition: 'VG+' };
  const cur = gh.files.get(PRIV); gh.files.set(PRIV, { text: JSON.stringify(other, null, 1) + '\n', sha: cur.sha + 'x' });
  gh.failNextPut = 1;
  await A.p.click('.card[data-slug="dicks-picks-volume-8"]'); await A.p.waitForTimeout(300);
  await A.p.fill('#editor input[data-field="condition"]', 'NM'); await A.p.press('#editor input[data-field="condition"]', 'Tab');
  await A.p.keyboard.press('Escape'); await A.p.settle();
  const after = gh.json(PRIV).tracking;
  check('sync: collision retried, both changes kept', after['american-beauty']?.condition === 'VG+' && after['dicks-picks-volume-8']?.condition === 'NM' && after['dicks-picks-volume-8']?.pricePaid === '24');

  // Finds sync privately and never go public.
  await A.p.click('.quiet [data-add]'); await A.p.fill('#add-body [name="title"]', 'Sync test find'); await A.p.click('#add-body .imp-go');
  await A.p.keyboard.press('Escape'); await A.p.settle();
  check('sync: finds go to the private file only', gh.json(PRIV).custom.length === 1 && !gh.files.get(PUB).text.includes('Sync test find'));

  // Password: the Mac sets one, then a new phone logs in with it. No token, no link.
  const LOCKF = 'bobbyburdette/the-vault/data/vault-lock.json';
  check('sync: connected device offers a password', (await A.p.textContent('#pw-open')).trim() === 'Set password' && !(await A.p.isHidden('#pw-open')) && /Set a password/.test(await A.p.bar()), await A.p.bar());
  await A.p.click('#pw-open');
  await A.p.fill('#pw', 'short'); await A.p.fill('#pw2', 'short'); await A.p.click('#login-go'); await A.p.waitForTimeout(200);
  check('sync: short password refused', /at least 12/.test(await A.p.textContent('#login-note')) && !gh.files.get(LOCKF));
  await A.p.fill('#pw', 'copper tuba sunset gravel'); await A.p.fill('#pw2', 'copper tuba sunset grave'); await A.p.click('#login-go'); await A.p.waitForTimeout(200);
  check('sync: mismatched passwords refused', /do not match/.test(await A.p.textContent('#login-note')) && !gh.files.get(LOCKF));
  await A.p.fill('#pw2', 'copper tuba sunset gravel');
  await A.p.evaluate(() => scrollTo(0, document.querySelector('.data-bar').offsetTop - 300)); await A.p.waitForTimeout(200);
  await A.p.screenshot({ path: path.join(SHOTS, 'sync-password-desktop.png') });
  await A.p.click('#login-go'); await A.p.waitForFunction(() => document.querySelector('#login').hidden, null, { timeout: 15000 });
  const lockText = gh.files.get(LOCKF)?.text || '';
  check('sync: password saves a lock, never the key itself', /"ct"/.test(lockText) && !lockText.includes('good-key') && gh.commits.pop().message === 'Vault: set login password');
  check('sync: button turns into change password', (await A.p.textContent('#pw-open')).trim() === 'Change password' && !/Set a password/.test(await A.p.bar()));

  const L = await device({ ...devices['iPhone 13'] });
  await L.p.goto(B + '/', { waitUntil: 'networkidle' }); await L.p.waitForTimeout(300);
  check('sync: new device shows only the owner login', !(await L.p.isHidden('#owner-login')) && (await L.p.isHidden('.data-bar')));
  // This browser has an edit from before it was ever logged in.
  await L.p.evaluate(() => localStorage.setItem('vault-v1', JSON.stringify({ tracking: { 'american-beauty': { cdStatus: 'have' } }, custom: [] })));
  await L.p.reload({ waitUntil: 'networkidle' }); await L.p.waitForTimeout(300);
  await L.p.click('#owner-login');
  check('sync: log in warns about unsynced changes', /1 unsynced change/.test(await L.p.textContent('#login-note')), await L.p.textContent('#login-note'));
  await L.p.fill('#pw', 'copper tuba sunset gravle'); await L.p.click('#login-go');
  await L.p.waitForFunction(() => /did not work/.test(document.querySelector('#login-note').textContent), null, { timeout: 15000 });
  check('sync: wrong password refused', (await L.p.evaluate(() => localStorage.getItem('vault-key'))) === null);
  await L.p.fill('#pw', 'copper tuba sunset gravel');
  await L.p.evaluate(() => scrollTo(0, document.querySelector('.site-foot').offsetTop - 120)); await L.p.waitForTimeout(200);
  await L.p.screenshot({ path: path.join(SHOTS, 'sync-login-mobile.png') });
  await L.p.click('#login-go'); await L.p.waitForFunction(() => document.querySelector('#login').hidden, null, { timeout: 15000 }); await L.p.settle();
  await L.p.click('.card[data-slug="dicks-picks-volume-8"]'); await L.p.waitForTimeout(300);
  check('sync: password logs the phone in with everything', (await L.p.evaluate(() => localStorage.getItem('vault-key'))) === 'good-key'
    && (await L.p.inputValue('#editor input[data-field="pricePaid"]')) === '24' && (await L.p.num('official-have')) === '53' && /^Synced/.test(await L.p.bar()), `${await L.p.num('official-have')} | ${await L.p.bar()}`);
  await L.p.keyboard.press('Escape'); await L.p.waitForTimeout(300);

  // A wrong key: the device still works on its own and says what is wrong.
  const C = await device(desk);
  await C.p.goto(B + '/#k=bad-key', { waitUntil: 'networkidle' }); await C.p.waitForTimeout(1200);
  check('sync: bad key explained', /did not accept this login/.test(await C.p.bar()), await C.p.bar());
  await C.p.click('.card[data-slug="american-beauty"]'); await C.p.waitForTimeout(300);
  await C.p.click('#editor .ed-seg[aria-label="CD status"] button[data-value="have"]'); await C.p.waitForTimeout(300);
  check('sync: bad key device still edits locally', (await C.p.num('official-have')) === '53');

  // Log out: the key goes, the data stays.
  await A.p.click('#disconnect'); await A.p.click('#disconnect'); await A.p.waitForTimeout(300);
  const kept = () => A.p.evaluate(() => JSON.parse(localStorage.getItem('vault-v1')).tracking['dicks-picks-volume-8']?.pricePaid);
  check('sync: log out goes public and keeps the data', !(await A.p.isHidden('#owner-login')) && (await A.p.isHidden('.data-bar')) && (await A.p.evaluate(() => localStorage.getItem('vault-key'))) === null
    && !(await A.p.evaluate(() => document.body.classList.contains('owner'))) && (await kept()) === '24');
  await A.p.reload({ waitUntil: 'networkidle' }); await A.p.waitForTimeout(400);
  await A.p.click('.card[data-slug="dicks-picks-volume-8"]'); await A.p.waitForTimeout(300);
  check('sync: after log out and refresh, still read-only and private fields hidden', !(await A.p.$('#editor input')) && !(await A.p.textContent('#editor')).includes('Price paid') && (await kept()) === '24');
  await A.p.keyboard.press('Escape');

  check('sync: no page errors', !errors.length, errors.join(' | '));
  for (const d of [A, Bp, C, L]) await d.ctx.close();
}

// A stand-in for the Discogs API: one good token, a small collection served four to a page.
const DG_TOKEN = 'dgood0token0for0tests0only';
function fakeDiscogs() {
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization', 'Access-Control-Allow-Methods': 'GET' };
  const rel = (id, title, artist, fmts, date, img = '') => ({ id, instance_id: id * 10, date_added: `${date}T10:00:00-08:00`,
    basic_information: { id, master_id: 0, title, year: 2020, cover_image: img, artists: [{ name: artist }], formats: fmts.map(name => ({ name, qty: '1', descriptions: [] })) } });
  const dgx = { calls: 0, items: [
    rel(101, "Dick's Picks Volume Eight", 'Grateful Dead', ['CD'], '2019-03-02'),
    rel(102, 'American Beauty (50th Anniversary Deluxe Edition)', 'The Grateful Dead', ['Vinyl'], '2025-04-13'),
    rel(103, "Dave's Picks Volume 1: Mosque, Richmond, VA 5/25/77", 'Grateful Dead', ['CD', 'Box Set'], '2012-02-01'),
    rel(104, 'Billy Breathes', 'Phish', ['CD'], '2001-06-15'),
    rel(105, "Workingman's Dead Demos", 'Grateful Dead', ['Vinyl'], '2021-01-01', 'https://i.discogs.com/test/workingmans-dead.webp'),
    rel(106, 'Dead In Paris 1990', 'Grateful Dead', ['Vinyl'], '2018-05-05', 'https://i.discogs.com/test/missing.webp'),
    rel(107, 'Live At The Fillmore', 'Some Other Band', ['Vinyl'], '2025-04-13'),
    rel(108, "Europe '72", 'Grateful Dead', ['Cassette'], '2025-04-13'),
    rel(109, 'Terrapin Station', 'Grateful Dead', ['Vinyl'], '2025-04-13'),
    rel(110, 'Zebra Session Tapes', 'Phish', ['CD'], '2022-08-08'),
    rel(111, 'Terrapin Station', 'Grateful Dead', ['CD'], '2025-04-13'),
    rel(112, 'View From The Vault', 'Grateful Dead', ['DVD'], '2016-07-07'),
  ] };
  dgx.route = async route => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    dgx.calls++;
    if (dgx.reject || req.headers().authorization !== `Discogs token=${DG_TOKEN}`) return route.fulfill({ status: 401, headers: cors, body: '{"message":"You must authenticate to access this resource."}' });
    const u = new URL(req.url());
    if (u.pathname === '/oauth/identity') return route.fulfill({ status: 200, headers: cors, contentType: 'application/json', body: '{"id":1,"username":"bobbyburdette"}' });
    const page = Number(u.searchParams.get('page') || 1), per = 4, pages = Math.ceil(dgx.items.length / per);
    return route.fulfill({ status: 200, headers: cors, contentType: 'application/json',
      body: JSON.stringify({ pagination: { page, pages, per_page: per, items: dgx.items.length }, releases: dgx.items.slice((page - 1) * per, page * per) }) });
  };
  return dgx;
}

async function discogsTests(browser, B) {
  const gh = fakeGitHub(), dgx = fakeDiscogs();
  const PUB = 'bobbyburdette/the-vault/data/catalog.json', PRIV = 'bobbyburdette/the-vault-data/vault.json';
  const errors = [];
  const device = async opts => {
    const ctx = await browser.newContext(opts);
    await ctx.route('https://api.github.com/**', gh.route);
    await ctx.route('https://api.discogs.com/**', dgx.route);
    // Discogs pictures of your copies: one that loads, one that is gone.
    await ctx.route('https://i.discogs.com/**', route => {
      const f = path.join(ROOT, 'covers', path.basename(new URL(route.request().url()).pathname));
      return fs.existsSync(f) ? route.fulfill({ status: 200, contentType: 'image/webp', body: fs.readFileSync(f) }) : route.fulfill({ status: 404, body: '' });
    });
    await ctx.addInitScript(() => localStorage.setItem('vault-sync-delay', '300'));
    const p = await ctx.newPage();
    p.on('pageerror', e => errors.push(e.message));
    p.num = k => p.textContent(`[data-count="${k}"]`).then(x => x.trim());
    p.settle = async () => { await p.waitForTimeout(400); await p.waitForFunction(() => !/Syncing|waiting/.test(document.querySelector('#data-state').textContent), null, { timeout: 8000 }); await p.waitForTimeout(200); };
    p.card = () => p.$eval('#dg-body .dq-card', e => ({ kind: [...e.classList].filter(c => c !== 'dq-card').join(' '), step: (e.querySelector('.dq-step') || {}).textContent || '',
      q: e.querySelector('h2').textContent.replace(/\s+/g, ' ').trim(), text: e.textContent.replace(/\s+/g, ' ').trim() }));
    p.tap = async sel => { await p.click(`#dg-body ${sel}`); await p.waitForTimeout(250); };
    p.store = () => p.evaluate(() => JSON.parse(localStorage.getItem('vault-v1')));
    return { ctx, p };
  };
  const desk = { viewport: { width: 1440, height: 1000 }, deviceScaleFactor: 2 };

  // Someone looking at the public site: no Discogs button, and albums link to a Discogs search.
  const P = await device(desk);
  await P.p.goto(B + '/', { waitUntil: 'networkidle' }); await P.p.waitForTimeout(300);
  await P.p.click('.card[data-slug="billy-breathes"]'); await P.p.waitForTimeout(300);
  const pubLinks = await P.p.$$eval('#editor .ed-dg a', els => els.map(a => a.textContent.trim() + ' ' + a.href));
  check('discogs: visitors get a find link, no Discogs button', (await P.p.isHidden('#dg-open')) && pubLinks.length === 1 && /^Find on Discogs/.test(pubLinks[0]) && /discogs\.com\/search\/\?q=Phish%20Billy%20Breathes/.test(pubLinks[0]), pubLinks.join(' | '));

  // The Mac connects Discogs once.
  const A = await device(desk);
  await A.p.goto(B + '/#k=good-key', { waitUntil: 'networkidle' }); await A.p.settle();
  check('discogs: logged-in device offers to connect', (await A.p.textContent('#dg-open')).trim() === 'Connect Discogs' && await A.p.isHidden('#dg-notice'));
  await A.p.click('#dg-open');
  await A.p.fill('#dg-token', 'short'); await A.p.click('#dg-go'); await A.p.waitForTimeout(200);
  check('discogs: junk token refused before asking Discogs', /does not look like/.test(await A.p.textContent('#dg-note')) && dgx.calls === 0);
  await A.p.fill('#dg-token', 'wrongtoken000000000000000'); await A.p.click('#dg-go');
  await A.p.waitForFunction(() => /did not accept/.test(document.querySelector('#dg-note').textContent), null, { timeout: 5000 });
  check('discogs: wrong token explained', !(await A.p.evaluate(() => (JSON.parse(localStorage.getItem('vault-v1')).discogs || {}).token)));
  await A.p.evaluate(() => scrollTo(0, document.querySelector('.data-bar').offsetTop - 300)); await A.p.waitForTimeout(200);
  await A.p.screenshot({ path: path.join(SHOTS, 'discogs-token-desktop.png') });
  await A.p.fill('#dg-token', DG_TOKEN); await A.p.click('#dg-go');
  await A.p.waitForSelector('#dg-wrap:not([hidden])', { timeout: 8000 }); await A.p.waitForTimeout(300);
  const notice = (await A.p.textContent('#dg-notice')).replace(/\s+/g, ' ').trim();
  check('discogs: notice is one count', notice === 'Discogs 5 records to go through →', notice);
  const byDate = await A.p.evaluate(() => { dgBuildIndex(currentTitles()); return [
    dgMatch({ id: 901, title: 'Veterans Memorial Coliseum 5.5.77' }, 'dead', ['vinyl']),
    dgMatch({ id: 902, title: 'Portland Memorial Coliseum 5/19/74' }, 'dead', ['vinyl']),
    dgMatch({ id: 903, title: 'Some Other Hall 5.5.77' }, 'dead', ['vinyl'])]; });
  const named = await A.p.evaluate(() => [
    dgMatch({ id: 904, title: 'Origins' }, 'dead', ['vinyl']),
    dgMatch({ id: 905, title: 'Phish New Year\u2019s Eve 1993 / Live at Worcester Centrum' }, 'phish', ['vinyl']),
    dgMatch({ id: 906, title: 'Grateful Dead' }, 'dead', ['vinyl']),
    dgMatch({ id: 907, title: 'The Grateful Dead' }, 'dead', ['cd']),
    dgMatch({ id: 908, title: 'The Grateful Dead Movie' }, 'dead', ['dvd'])]);
  check('discogs: band name up front is ignored', named[0]?.slug === 'grateful-dead-origins' && named[0].sure && named[1]?.slug === 'new-years-eve-1993-live-at-worcester-centrum' && named[1].sure && named[4]?.slug === 'grateful-dead-movie' && named[4].sure, JSON.stringify([named[0], named[1], named[4]]));
  check('discogs: a title that is just the band name asks which album', !named[2].sure && named[2].alts.includes('grateful-dead-skull-and-roses') && named[2].alts.includes('the-grateful-dead') && !named[3].sure && /more than one/.test(named[2].why), JSON.stringify([named[2], named[3]]));
  check('discogs: matches a show by its date however it is written', byDate[0]?.slug === 'veterans-memorial-coliseum-new-haven-may-5-1977' && byDate[0].sure
    && byDate[1]?.slug === 'portland-memorial-coliseum-may-19-1974' && byDate[1].sure && byDate[2] && !byDate[2].sure && /Same show date/.test(byDate[2].why), JSON.stringify(byDate));

  // One record at a time. Card 1: close name, one likely album, two covers side by side.
  let c = await A.p.card();
  check('discogs: first card asks about the close name', c.kind === 'dq-same' && c.step === '1 of 5' && c.q === 'Same record?' && /Your copy/.test(c.text) && /In the Vault/.test(c.text)
    && /Why it's asking: the names start the same/.test(c.text) && /Yes fills in Jan 1, 2021, the day you added it to Discogs\. No leaves it unmatched; it shows in the list at the end\./.test(c.text), JSON.stringify(c));
  check('discogs: your copy shows its Discogs picture', (await A.p.$$eval('#dg-body .dq-pair img.dq-cover', els => els.map(e => e.complete && e.naturalWidth > 0))).join() === 'true,true');
  check('discogs: nothing to go back to on the first card', await A.p.isHidden('#dg-body [data-dq="back"]'));
  await A.p.screenshot({ path: path.join(SHOTS, 'discogs-card-same-desktop.png') });
  check('discogs: a whole-title match needs no question', !/Terrapin/.test(c.text));
  await A.p.tap('[data-dq="yes"]');
  c = await A.p.card();
  let st = await A.p.store();
  check('discogs: yes saves at once and moves on', c.kind === 'dq-which' && c.step === '2 of 5' && st.discogs.picks['105'] === 'workingmans-dead' && st.tracking['workingmans-dead']?.dateAcquired === '2021-01-01', JSON.stringify(c) + JSON.stringify(st.tracking['workingmans-dead']));
  await A.p.tap('[data-dq="back"]');
  c = await A.p.card(); st = await A.p.store();
  check('discogs: back undoes the answer', c.kind === 'dq-same' && c.step === '1 of 5' && st.discogs.picks['105'] === '' && !st.tracking['workingmans-dead']?.dateAcquired, JSON.stringify(st.discogs.picks) + JSON.stringify(st.tracking['workingmans-dead']));
  await A.p.tap('[data-dq="yes"]');
  // Card 2: the title fits several albums, so you tap the cover.
  c = await A.p.card();
  const alts = await A.p.$$eval('#dg-body [data-dq="pick"]', els => els.map(e => e.dataset.slug));
  check('discogs: a tie offers each album to pick from', c.q === 'Which one do you have?' && alts.includes('view-from-the-vault-1') && alts.length > 1 && !!(await A.p.$('#dg-body .none[data-dq="no"]')), alts.join(','));
  await A.p.screenshot({ path: path.join(SHOTS, 'discogs-card-which-desktop.png') });
  await A.p.tap('[data-dq="pick"][data-slug="view-from-the-vault-1"]');
  // Card 3: a sure match the Vault has as Need. The date rides along.
  c = await A.p.card();
  check('discogs: mark it owned, date along for the ride', c.kind === 'dq-have' && c.step === '3 of 5' && /Dick's Picks/.test(c.text) && /as Need\. Mark it owned\?/.test(c.q) && /Date acquired fills in as Mar 2, 2019\. Private/.test(c.text), JSON.stringify(c));
  await A.p.screenshot({ path: path.join(SHOTS, 'discogs-card-have-desktop.png') });
  await A.p.tap('[data-dq="yes"]');
  await A.p.tap('[data-dq="skip"]');
  c = await A.p.card();
  check('discogs: skip moves on', c.kind === 'dq-have' && c.step === '5 of 5' && /Billy Breathes/.test(c.text), JSON.stringify(c));
  await A.p.tap('[data-dq="no"]');
  // Dead and Phish records the Vault does not have are never asked about (no "add to my finds"); the done screen lists them.
  // Done: what changed, the skipped one, and the quiet heads-up.
  c = await A.p.card();
  check('discogs: done screen sums it up', c.kind === 'dq-done' && c.q === 'Done for now' && /Matched to the Vault\s*2/.test(c.text) && /Marked owned\s*1/.test(c.text) && /Dates filled in\s*3/.test(c.text)
    && !/finds/i.test(c.text) && /2 Dead or Phish on your Discogs the Vault doesn't track/.test(c.text) && /Official have\s*52\s*→\s*53/.test(c.text) && /1 skipped\. It comes back/.test(c.text) && /56 marked Have here but not on your Discogs/.test(c.text) && /12 items in your Discogs collection/.test(c.text), c.text);
  const untracked = await A.p.$$eval('#dg-body .dq-heads .dg-main b', els => els.map(e => e.textContent.trim()));
  check('discogs: done screen lists what the Vault does not track', untracked.includes('Dead In Paris 1990') && untracked.includes('Zebra Session Tapes'), untracked.join(' | '));
  await A.p.screenshot({ path: path.join(SHOTS, 'discogs-card-done-desktop.png') });
  await A.p.tap('[data-dg="close"]'); await A.p.settle();
  const synced = () => { const d = gh.json(PRIV), pk = d.discogs?.picks || {}; return ['105', '112'].every(k => pk[k]) && d.tracking?.['dicks-picks-volume-8']; };
  for (let i = 0; i < 75 && !synced(); i++) await A.p.waitForTimeout(200);
  const pub = gh.json(PUB).titles, by = s => pub.find(t => t.slugKey === s), priv = gh.json(PRIV);
  check('discogs: yes publishes, skip and no do not', by('dicks-picks-volume-8').cdStatus === 'have' && by('daves-picks-volume-1').cdStatus === 'need' && by('billy-breathes').cdStatus === 'need');
  check('discogs: counts move by exactly what was answered', (await A.p.num('official-have')) === '53' && (await A.p.num('dead-have')) === '44' && (await A.p.num('phish-have')) === '9', `${await A.p.num('official-have')} ${await A.p.num('dead-have')} ${await A.p.num('phish-have')}`);
  check('discogs: dates fill blanks, privately', priv.tracking['dicks-picks-volume-8']?.dateAcquired === '2019-03-02' && priv.tracking['view-from-the-vault-1']?.dateAcquired === '2016-07-07' && !priv.tracking['terrapin-station']?.dateAcquired && !by('dicks-picks-volume-8').dateAcquired);
  check('discogs: no is remembered', priv.discogs.no['have:billy-breathes:cd'] === 1 && priv.discogs.no['date:billy-breathes'] === 1 && !priv.discogs.no['have:daves-picks-volume-1:cd']);
  check('discogs: token and pressings saved privately', priv.discogs?.token === DG_TOKEN && priv.discogs.links['dicks-picks-volume-8']?.cd === '101' && priv.discogs.links['american-beauty']?.vinyl === '102');
  check('discogs: token never reaches the public repo', [...gh.files.entries()].every(([id, f]) => id === PRIV || !f.text.includes(DG_TOKEN)));
  check('discogs: answers remembered for every device', priv.discogs.picks['105'] === 'workingmans-dead' && priv.discogs.picks['112'] === 'view-from-the-vault-1', JSON.stringify(priv.discogs.picks));
  check('discogs: never adds a find', !(priv.custom || []).length && !priv.discogs.picks['106'] && !priv.discogs.picks['110'], JSON.stringify(priv.discogs.picks) + ' finds:' + (priv.custom || []).map(t => t.title).join(','));
  await A.p.click('.card[data-slug="dicks-picks-volume-8"]'); await A.p.waitForTimeout(300);
  const own = await A.p.$$eval('#editor .ed-dg a', els => els.map(a => a.textContent.trim() + ' ' + a.href));
  check('discogs: album links to your exact copy', own.some(l => /^Your CD on Discogs/.test(l) && /discogs\.com\/release\/101$/.test(l)) && own.some(l => /^Find on Discogs/.test(l)), own.join(' | '));
  await A.p.screenshot({ path: path.join(SHOTS, 'discogs-album-desktop.png') });
  await A.p.keyboard.press('Escape'); await A.p.waitForTimeout(300);

  // The phone never types the token. It checks Discogs on open and raises a quiet notice for what is left.
  const M = await device({ ...devices['iPhone 13'] });
  await M.p.goto(B + '/#k=good-key', { waitUntil: 'networkidle' }); await M.p.settle();
  await M.p.waitForSelector('#dg-notice:not([hidden])', { timeout: 8000 });
  check('discogs: phone gets the token from sync', (await M.p.textContent('#dg-open')).trim() === 'Discogs');
  check('discogs: phone notice counts what is left', (await M.p.textContent('#dg-notice')).replace(/\s+/g, ' ').trim() === 'Discogs 1 record to go through →', await M.p.textContent('#dg-notice'));
  await M.p.screenshot({ path: path.join(SHOTS, 'discogs-notice-mobile.png') });
  await M.p.click('#dg-notice'); await M.p.waitForSelector('#dg-wrap:not([hidden])'); await M.p.waitForTimeout(300);
  c = await M.p.card();
  const fits = await M.p.$eval('#dg-body', e => e.scrollWidth <= e.clientWidth && e.getBoundingClientRect().right <= innerWidth);
  check('discogs: the skipped one comes back, and fits the phone', fits && c.kind === 'dq-have' && c.step === '1 of 1' && /Dave's Picks/.test(c.text), JSON.stringify(c));
  await M.p.screenshot({ path: path.join(SHOTS, 'discogs-card-mobile.png') });
  await M.p.click('#dg-body .ed-close'); await M.p.waitForTimeout(200);
  check('discogs: review closes', await M.p.isHidden('#dg-wrap'));
  check('discogs: no Change token button', !(await M.p.$('[data-dg="token"]')));
  // Discogs stops taking the token: the notice says so and the Discogs button opens the box for a new one.
  dgx.reject = true;
  await M.p.evaluate(() => dgCheck({ quiet: true })); await M.p.waitForTimeout(300);
  const rejectNote = await M.p.textContent('#dg-notice');
  await M.p.evaluate(() => scrollTo(0, document.body.scrollHeight)); await M.p.click('#dg-open'); await M.p.waitForTimeout(200);
  check('discogs: rejected token opens the paste box', /stopped accepting/.test(rejectNote) && await M.p.isVisible('#dg-form'), rejectNote);
  await M.p.click('#dg-cancel');
  dgx.reject = false;

  check('discogs: no page errors', !errors.length, errors.join(' | '));
  for (const d of [P, A, M]) await d.ctx.close();
}

// Extras: singles and bonus discs. Own strip, counted per pressing, never in official math, not matched to Discogs.
async function extrasTests(p, py, n) {
  const official = async () => `${await n('official-have')} ${await n('official-of')} ${await n('dead-have')} ${await n('phish-have')} ${await n('unofficial-have')}`;
  const base = await official();
  check('singles and bonus disc pills match check_counts', (await n('singles-have')) === String(py.single[0]) && (await n('singles-of')) === `of ${py.single[1]} pressings`
    && (await n('bonus-have')) === String(py.bonus[0]) && (await n('bonus-of')) === `of ${py.bonus[1]}` && py.single[1] + py.bonus[1] === py.extras_have + py.extras_hunting,
    `${await n('singles-have')} ${await n('singles-of')} · ${await n('bonus-have')} ${await n('bonus-of')}`);
  check('no Extras label left on the page', !/\bextras\b/i.test(await p.textContent('main') + await p.textContent('#result')) && !(await p.$('#extras')));
  const singles = await p.$$eval('#grid-singles .card', els => els.length), bonus = await p.$$eval('#grid-bonus .card', els => els.length);
  check('extras split singles/bonus', singles === 55 && bonus === 40, `${singles}/${bonus}`);
  check('official grid has no extras', (await p.$$('#grid-official .card.extra')).length === 0);
  const tog = '.card[data-slug="single-touch-of-grey-my-brother-esau"]';
  const chips = await p.$$eval(`${tog} .chip`, els => els.map(e => e.textContent.trim()));
  check('single chips name each pressing', chips.length === 7 && chips[0].includes('Original 7"') && chips.some(c => c.includes('Promo 12"')), chips.join(' | '));
  const pc = '.card[data-slug="bonus-postcards-of-the-hanging-bonus-cd"]';
  check('bonus disc has badge and parent cover', (await p.isVisible(`${pc} .xbadge`)) && !!(await p.$(`${pc} img`)));
  check('bonus disc names what it came with', /Postcards/i.test(await p.textContent(`${pc} .body`)));
  await p.click(tog); await p.waitForTimeout(300);
  check('single editor says not in official math', (await p.textContent('#editor')).includes('Single, not in official math'));
  const rows = await p.$$eval('#editor .ed-format', els => els.map(e => Math.round(e.getBoundingClientRect().height)));
  check('extra editor rows do not overlap', rows.length === 7 && rows.every(h => h > 40), rows.join(','));
  const ebx = await p.$$eval('#editor .ed-fhead', hs => hs.map(h => [h.querySelector('.ed-flabel').textContent, ...[...h.querySelectorAll('.eb a')].map(a => a.href)]));
  check('pressing eBay links: vinyl or CD category, promo searched as promo', ebx.length === 7 && ebx.every(([l, find, sold]) => find && sold
    && find.includes(/\bCD\b/.test(l) ? '_sacat=176984' : /Cassette/.test(l) ? '_sacat=176983' : '_sacat=176985') && (/promo/i.test(l) === /%20promo&/.test(find))), JSON.stringify(ebx));
  await p.locator('#editor .ed-seg').first().locator('button[data-value="have"]').click(); await p.waitForTimeout(200);
  check('single edit moves the Singles pill only', (await n('singles-have')) === String(py.single[0] + 1) && (await n('bonus-have')) === String(py.bonus[0]) && (await official()) === base,
    `${await n('singles-have')} · ${await official()}`);
  await p.keyboard.press('Escape'); await p.waitForTimeout(300);
  check('extra chip shows have', ((await p.textContent(`${tog} .chip.have`).catch(() => '')) || '').includes('Original 7"'));
  const dg = await p.evaluate(() => { dgBuildIndex(currentTitles()); return dgIndex.words.some(w => w.t.grp === 'extra'); }).catch(e => 'err ' + e.message);
  check('Discogs matching skips extras', dg === false, String(dg));
}
