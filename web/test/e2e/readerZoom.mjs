// Reader geometry and real touch input against the web app with an isolated, in-browser API fixture.
// Start `npm run dev`, then BASE=http://127.0.0.1:3000 node test/e2e/readerZoom.mjs.
// CHROME may point at an installed Chromium browser. No backend or account is changed.
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer';

const BASE = process.env.BASE || 'http://127.0.0.1:3000';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const browser = await puppeteer.launch({ headless: true, executablePath: process.env.CHROME || undefined });
const book = { id: 'zoom-book', seriesId: 'zoom-series', seriesTitle: 'Zoom fixture', name: 'Chapter 1', number: 1, metadata: { title: 'Chapter 1' } };

async function fixture({ mode = 'paged', rtl = false, crop = false, widthOnly = false, missing = false, joined = false, unknown = false } = {}) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await page.setBypassServiceWorker(true);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const reader = { mode, spread: true, pagedDirection: rtl ? 'rtl' : 'ltr', cropBorders: crop, pagedFitWidth: widthOnly, coverEdges: false, joinSplit: joined, autoMode: false };
  const settings = { reader, readerSeries: { 'zoom-series': { zoom: 1, spreadShift: true } } };
  const imageHeight = widthOnly ? 3000 : 900;
  const user = { id: 'zoom-user', username: 'zoom', displayName: 'Zoom', role: 'member', perms: { canDownload: false }, settings };
  await page.evaluateOnNewDocument((settings) => {
    localStorage.setItem('yomi_reader_prefs', JSON.stringify(settings.reader));
    localStorage.setItem('yomi_rs_zoom-series', JSON.stringify(settings.readerSeries['zoom-series']));
  }, settings);
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    const json = (body) => request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (path.startsWith('/img/')) {
      const number = Number(path.split('/').at(-1)) || 1;
      return void request.respond({ status: 200, contentType: 'image/svg+xml', body:
        `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="${imageHeight}"><rect width="600" height="${imageHeight}" fill="${number % 2 ? '#ee4444' : '#4488ee'}"/><text x="240" y="450" font-size="80">${number}</text></svg>` });
    }
    if (path === '/auth/refresh') return void json({ accessToken: 'fixture', user });
    if (path === '/auth/me') return void json(user);
    if (path === '/api/settings') return void json(settings);
    if (path === '/api/books/zoom-book') return void json(book);
    if (path === '/api/books/zoom-book/pages') return void json(Array.from({ length: 10 }, (_, i) => ({
      number: i + 1, width: unknown ? null : 600, height: unknown ? null : imageHeight,
      missing: missing && i === 1, join: joined && i === 0 ? 'ltr' : undefined,
    })));
    if (path === '/api/series/zoom-series') return void json({ id: 'zoom-series', name: 'Zoom fixture', metadata: { readingDirection: rtl ? 'RIGHT_TO_LEFT' : 'LEFT_TO_RIGHT' } });
    if (path === '/api/series/zoom-series/books') return void json({ content: [book], totalElements: 1 });
    if (path === '/api/series/zoom-series/gaps') return void json({ gaps: [] });
    if (path === '/api/series/zoom-series/color') return void json({ color: null });
    if (path.startsWith('/api/')) return void json({ content: [], available: false });
    void request.continue();
  });
  await page.goto(`${BASE}/reader/?book=zoom-book&page=1`, { waitUntil: 'networkidle0' });
  await page.waitForSelector('[data-chapter="zoom-book"] img[alt="Page 1"]');
  await page.waitForFunction(() => [...document.querySelectorAll('[data-chapter] img')].every((img) => img.complete));
  await sleep(400);
  assert.deepEqual(errors, [], 'reader fixture renders without runtime errors');
  const cdp = await page.createCDPSession();
  const touch = (type, points) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: points.map(([x, y], id) => ({ x, y, id })) });
  const tap = async () => { await touch('touchStart', [[195, 422]]); await touch('touchEnd', []); };
  const doubleTap = async () => { await tap(); await sleep(70); await tap(); await sleep(400); };
  const drag = async (dx, dy = 0, back = false) => {
    // The round trip starts on a page-turning edge, where incorrectly recognizing a tap would turn the page.
    const x = back ? 300 : 195;
    await touch('touchStart', [[x, 422]]);
    for (let n = 1; n <= 6; n++) { await touch('touchMove', [[x + dx * n / 6, 422 + dy * n / 6]]); await sleep(20); }
    if (back) for (let n = 5; n >= 0; n--) { await touch('touchMove', [[x + dx * n / 6, 422 + dy * n / 6]]); await sleep(10); }
    await touch('touchEnd', []);
    await sleep(400);
  };
  const geometry = () => page.evaluate(() => {
    const root = document.querySelector('[data-chapter]');
    const img = root.querySelector('img[alt="Page 1"]');
    const other = root.querySelector('img[alt="Page 2"]');
    const rect = (el) => { const r = el.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right }; };
    const track = root.querySelector('[data-lenis-prevent]');
    return { a: rect(img), b: rect(other), page: root.dataset.page, left: track.scrollLeft, top: track.scrollTop, touch: getComputedStyle(track).touchAction };
  });
  return { page, context, errors, geometry, doubleTap, drag };
}

try {
  for (const options of [{}, { rtl: true }, { crop: true }, { missing: true }, { joined: true }, { crop: true, unknown: true }, { widthOnly: true }]) {
    const f = await fixture(options);
    try {
      const before = await f.geometry();
      await f.doubleTap();
      const zoomed = await f.geometry();
      assert.ok(Math.abs(zoomed.a.width / before.a.width - 2) < 0.05, 'double-tap zooms to 2x');
      const [left, right] = [zoomed.a, zoomed.b].sort((a, b) => a.x - b.x);
      assert.ok(left.right <= right.x + 1, `spread pages never overlap: ${JSON.stringify(options)}`);
      await f.drag(-100, -60);
      const moved = await f.geometry();
      assert.ok(moved.a.x < zoomed.a.x - 50, 'finger pans the image left');
      assert.ok(moved.a.y < zoomed.a.y - 20, `finger pans the image up: ${JSON.stringify({ zoomed, moved })}`);
      assert.equal(moved.page, zoomed.page, 'panning does not turn the page');
      assert.equal(moved.left, zoomed.left, 'panning does not scroll the page-turning track');
      await f.drag(100, 60);
      const returned = await f.geometry();
      assert.ok(returned.a.x > moved.a.x + 50, 'finger pans the image right');
      await f.drag(70, 0, true);
      assert.equal((await f.geometry()).page, zoomed.page, 'a drag back to its start never becomes a page tap');
      await f.doubleTap();
      const reset = await f.geometry();
      assert.ok(Math.abs(reset.a.width - before.a.width) < 1, 'double-tap resets zoom');
      assert.ok(Math.abs(reset.a.x - before.a.x) < 1, 'reset zoom recentres the spread');
      assert.deepEqual(f.errors, []);
      console.log('PASS paged zoom and pan', options);
    } finally { await f.context.close(); }
  }
  const f = await fixture({ mode: 'vertical' });
  try {
    await f.doubleTap();
    const zoomed = await f.geometry();
    await f.drag(-100);
    const left = await f.geometry();
    assert.ok(left.left > zoomed.left + 40, 'zoomed Webtoon accepts horizontal touch scrolling');
    await f.drag(100);
    const right = await f.geometry();
    assert.ok(right.left < left.left - 40, 'Webtoon pans back in the other direction');
    await f.drag(0, -150);
    assert.ok((await f.geometry()).top > right.top + 40, 'Webtoon still scrolls vertically');
    assert.deepEqual(f.errors, []);
    console.log('PASS Webtoon horizontal and vertical touch scrolling');
  } finally { await f.context.close(); }
} finally { await browser.close(); }
