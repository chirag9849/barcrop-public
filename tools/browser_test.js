// Usage: node tools/browser_test.js
// Loads the unpacked extension in Chromium (Playwright), plays generated test videos from a local
// page and checks auto-zoom: letterboxed video gets zoomed, full-frame video does not.
// Also writes docs/screenshot.png (the popup). Needs: node, playwright, ffmpeg, (xvfb-run if headless fails).
'use strict';
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const REPO = path.resolve(__dirname, '..');
const SHOT = path.join(REPO, 'docs', 'screenshot.png');
const VIEW = { width: 2560, height: 1080 }; // wider than 16:9 so bar removal has something to fill
let failed = false;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'}: ${msg}`); if (!ok) failed = true; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeVideos(dir) {
  const run = (out, vf) => execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi',
    '-i', 'testsrc2=size=1280x720:rate=25:duration=10', '-vf', vf, '-c:v', 'libvpx-vp9', '-b:v', '2M',
    '-deadline', 'realtime', '-cpu-used', '8', '-pix_fmt', 'yuv420p', path.join(dir, out)]);
  // picture only in the middle 1280x536 band (2.39:1); black above and below
  run('letterboxed.webm', 'scale=1280:536,setsar=1,pad=1280:720:0:92:black,setsar=1');
  run('full.webm', 'setsar=1');
}

function serve(dir) {
  const server = http.createServer((req, res) => {
    const u = req.url.split('?')[0];
    if (u === '/page') {
      const f = new URL(req.url, 'http://x').searchParams.get('v');
      res.setHeader('content-type', 'text/html');
      return res.end(`<!doctype html><body style="margin:0;background:#000"><div id="p" style="width:100vw;height:100vh">` +
        `<video src="/${f}.webm" muted autoplay loop playsinline style="width:100%;height:100%"></video></div>`);
    }
    const file = path.join(dir, path.basename(u));
    if (!fs.existsSync(file)) { res.statusCode = 404; return res.end(); }
    const size = fs.statSync(file).size, range = req.headers.range;
    res.setHeader('content-type', 'video/webm'); res.setHeader('accept-ranges', 'bytes');
    if (range) {
      const m = /bytes=(\d+)-(\d*)/.exec(range);
      const s = +m[1], e = m[2] ? +m[2] : size - 1;
      res.statusCode = 206; res.setHeader('content-range', `bytes ${s}-${e}/${size}`);
      res.setHeader('content-length', e - s + 1);
      return fs.createReadStream(file, { start: s, end: e }).pipe(res);
    }
    res.setHeader('content-length', size);
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}

const scaleOf = (page) => page.evaluate(() => {
  const v = document.querySelector('video');
  const m = /scale\(([\d.]+)\)/.exec(getComputedStyle(v).transform === 'none' ? '' : (v.style.transform || ''));
  const t = new DOMMatrix(getComputedStyle(v).transform);
  return { attr: v.hasAttribute('data-barcrop'), a: t.a, playing: !v.paused && v.currentTime > 0, size: v.videoWidth + 'x' + v.videoHeight };
});

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'barcrop-test-'));
  let server, ctx;
  try {
    makeVideos(tmp);
    server = await serve(tmp);
    const base = `http://127.0.0.1:${server.address().port}`;
    // Extensions need the new headless mode; --headless=new via args with the full chromium channel.
    ctx = await chromium.launchPersistentContext(path.join(tmp, 'profile'), {
      ...(process.env.BC_HEADED ? { headless: false } : { channel: 'chromium', headless: true }), viewport: VIEW, deviceScaleFactor: 1,
      args: [`--disable-extensions-except=${REPO}`, `--load-extension=${REPO}`, '--autoplay-policy=no-user-gesture-required'],
    });
    // The extension has no background worker, so derive the id of an unpacked extension from its path
    // (sha256 of the path, first 32 hex digits mapped to a-p) and verify the popup page really loads.
    const extId = [...require('crypto').createHash('sha256').update(fs.realpathSync(REPO)).digest('hex').slice(0, 32)]
      .map((c) => String.fromCharCode(97 + parseInt(c, 16))).join('');

    // fullscreenOnly=false via chrome.storage.local.set from the extension's own popup page
    const pop = await ctx.newPage();
    await pop.goto(`chrome-extension://${extId}/popup.html`);
    check(await pop.evaluate(() => typeof chrome !== 'undefined' && !!chrome.storage), `extension loaded (id ${extId})`);
    await pop.evaluate(() => new Promise((r) => chrome.storage.local.set({ fullscreenOnly: false }, r)));

    // letterboxed
    const lb = await ctx.newPage();
    await lb.goto(`${base}/page?v=letterboxed`);
    let r;
    const t0 = Date.now();
    while (Date.now() - t0 < 10000) { r = await scaleOf(lb); if (r.a > 1.3) break; await sleep(250); }
    console.log(`letterboxed: ${JSON.stringify(r)} after ${Date.now() - t0} ms`);
    await sleep(1000); r = await scaleOf(lb);
    // expected: 2560x1080 player, picture 1920x1080 minus bars -> fit = min(2560/1920, 1080/804) = 1.333
    check(r.attr && r.a >= 1.25 && r.a <= 1.45, `letterboxed video zoomed, scale ${r.a.toFixed(4)} (expected ~1.33, range 1.25-1.45)`);

    // full-frame
    const fu = await ctx.newPage();
    await fu.goto(`${base}/page?v=full`);
    await sleep(6500);
    r = await scaleOf(fu);
    console.log(`full: ${JSON.stringify(r)}`);
    check(r.playing, 'full-frame video is playing');
    check(r.a === 1 || Math.abs(r.a - 1) < 0.005, `full-frame video not zoomed, scale ${r.a.toFixed(4)}`);

    // screenshot of the popup. Popup asks for the active tab's status; point it at the letterboxed tab.
    await lb.bringToFront();
    const lbTabId = await pop.evaluate(async () => { // first tab (the letterboxed one) whose content script answers
      for (const t of (await chrome.tabs.query({})).sort((a, b) => a.id - b.id)) {
        const st = await chrome.tabs.sendMessage(t.id, { type: 'barcrop:status' }).catch(() => null);
        if (st) return t.id;
      }
      return null;
    });
    console.log('status tab id: ' + lbTabId);
    const shot = await ctx.newPage();
    await shot.setViewportSize({ width: 360, height: 800 });
    await shot.addInitScript((id) => {
      if (typeof chrome !== 'undefined' && chrome.tabs) {
        const q = chrome.tabs.query.bind(chrome.tabs);
        chrome.tabs.query = (info, cb) => { const p = q({}).then((all) => all.filter((t) => t.id === id)); return cb ? p.then(cb) : p; };
      }
    }, lbTabId);
    await shot.goto(`chrome-extension://${extId}/popup.html`);
    await shot.waitForTimeout(2000);
    // re-open at deviceScaleFactor 2 via a fresh context-less screenshot: use CDP emulation
    const cdp = await ctx.newCDPSession(shot);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 800, deviceScaleFactor: 2, mobile: false });
    await shot.waitForTimeout(500);
    const box = await shot.evaluate(() => ({ h: Math.ceil(Math.max(...[...document.body.querySelectorAll('*')].map((e) => e.getBoundingClientRect().bottom))) + 12 }));
    fs.mkdirSync(path.dirname(SHOT), { recursive: true });
    await shot.screenshot({ path: SHOT, clip: { x: 0, y: 0, width: 360, height: box.h } });
    console.log(`screenshot: ${SHOT} (360x${box.h} css px @2x) status: ${await shot.evaluate(() => document.getElementById('statusTitle').textContent)}`);
  } catch (e) {
    console.log('FAIL: ' + (e && e.stack || e)); failed = true;
  } finally {
    if (ctx) await ctx.close().catch(() => {});
    if (server) server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  console.log(failed ? 'RESULT: FAIL' : 'RESULT: PASS');
  process.exit(failed ? 1 : 0);
})();
