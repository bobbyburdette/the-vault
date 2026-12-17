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
      p.on('pageerror', e => errors.push(e.message));
      p.on('response', r => { if (r.url().startsWith(B) && r.status() >= 400) missing.push(`${r.status()} ${r.url()}`); });
      await p.goto(B + '/', { waitUntil: 'networkidle' });
      await p.waitForTimeout(900);
      for (const [key, want] of Object.entries(EXPECT)) {
        const got = (await p.textContent(`[data-count="${key}"]`)).trim();
        check(`${name} ${key}`, got === want, got === want ? '' : `got "${got}", want "${want}"`);
      }
      check(`${name} no page errors`, !errors.length, errors.join(' | '));
      check(`${name} no missing files`, !missing.length, missing.join(' | '));
      await p.screenshot({ path: path.join(SHOTS, `header-${name}.png`) });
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
