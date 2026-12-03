// Usage: node tools/browser_test.js [--screenshots]   (or: npm test / npm run screenshots)
// Loads the unpacked extension in Chromium (Playwright), plays generated test videos from a local
// page and checks auto-zoom: letterboxed video gets zoomed, full-frame video does not.
// With --screenshots it also redraws docs/screenshot.png (the popup) and docs/before-after.png
// (the effect); without it, those pictures go to a temp folder and the clone stays clean.
// Needs: node, playwright, ffmpeg. If headless Chromium won't load the extension, run it in a
// visible browser on a virtual screen: BC_HEADED=1 xvfb-run -a node tools/browser_test.js
'use strict';
const { chromium } = require('playwright');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const REPO = path.resolve(__dirname, '..');
const SHOTS = process.argv.includes('--screenshots'); // the maintainer's refresh of the README pictures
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
  // off-centre letterboxing: 90 px black on top, 130 px at the bottom (picture 1280x500)
  run('offcentre.webm', 'scale=1280:500,setsar=1,pad=1280:720:0:90:black,setsar=1');
  // letterboxed, with the right 3/8 and the top 200 px of the picture black for the first 6 s
  // (a dark wall and a night sky in a shot)
  run('darkside.webm', "scale=1280:536,setsar=1,pad=1280:720:0:92:black," +
    "drawbox=x=800:y=92:w=480:h=536:color=black:t=fill:enable='lt(t,6)'," +
    "drawbox=x=0:y=92:w=1280:h=200:color=black:t=fill:enable='lt(t,6)',setsar=1");
  // full-frame, with a dark top (240 px) and a smaller dark bottom (100 px) from 3 s to 8 s: a dark
  // shot, not bars. Lopsided frames wait ~8 s before they may crop (as in 2.0.1), so this never zooms.
  run('darkscene.webm', "setsar=1,drawbox=x=0:y=0:w=1280:h=240:color=black:t=fill:enable='between(t,3,8)'," +
    "drawbox=x=0:y=620:w=1280:h=100:color=black:t=fill:enable='between(t,3,8)',setsar=1");
}

function serve(dir) {
  const server = http.createServer((req, res) => {
    const u = req.url.split('?')[0];
    if (u === '/page') {
      const q = new URL(req.url, 'http://x').searchParams;
      const f = q.get('v');
      const player = `<div id="p" style="width:100vw;height:100vh">` +
        `<video src="/${f}.webm" muted autoplay loop playsinline controls style="width:100%;height:100%"></video></div>`;
      res.setHeader('content-type', 'text/html');
      if (q.get('shadow')) { // a web-component player: the video sits in a shadow root, next to a text box;
        // a tiny page-level <video> (like a hidden preview) must not hide it
        return res.end(`<!doctype html><body style="margin:0;background:#000"><video muted style="width:8px;height:8px;position:fixed"></video>` +
          `<x-player id="h"></x-player><script>` +
          `document.getElementById('h').attachShadow({ mode: 'open' }).innerHTML = ${JSON.stringify('<input id="in">' + player)};</script>`);
      }
      return res.end(`<!doctype html><body style="margin:0;background:#000">${player}`);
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
  const h = document.getElementById('h');
  const v = (h ? h.shadowRoot : document).querySelector('video');
  const m = /scale\(([\d.]+)\)/.exec(getComputedStyle(v).transform === 'none' ? '' : (v.style.transform || ''));
  const t = new DOMMatrix(getComputedStyle(v).transform);
  return { attr: v.hasAttribute('data-barcrop'), a: t.a, dx: t.e, dy: t.f, crop: getComputedStyle(v).objectViewBox, playing: !v.paused && v.currentTime > 0, size: v.videoWidth + 'x' + v.videoHeight };
});

(async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'barcrop-test-'));
  const docs = SHOTS ? path.join(REPO, 'docs') : tmp;
  const SHOT = path.join(docs, 'screenshot.png');
  const BEFORE_AFTER = path.join(docs, 'before-after.png');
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

    // Before / after picture: the same letterboxed test pattern with BarCrop off, then on.
    const label = (text) => lb.evaluate((t) => {
      let el = document.getElementById('bc-label');
      if (!el) {
        el = document.createElement('div'); el.id = 'bc-label';
        el.style.cssText = 'position:fixed;left:40px;top:36px;z-index:2147483647;padding:10px 26px;' +
          'font:600 52px/1.2 system-ui,sans-serif;color:#fff;background:rgba(0,0,0,.72);border-radius:14px';
        document.body.appendChild(el);
      }
      el.textContent = t;
    }, text);
    const setEnabled = (on) => pop.evaluate((v) => new Promise((res) => chrome.storage.local.set({ enabled: v }, res)), on);
    await setEnabled(false); await sleep(1500);
    const offScale = (await scaleOf(lb)).a;
    await label('BarCrop off');
    await lb.screenshot({ path: path.join(tmp, 'off.png') });
    await setEnabled(true);
    const t2 = Date.now();
    while (Date.now() - t2 < 10000) { r = await scaleOf(lb); if (r.a > 1.3) break; await sleep(250); }
    await sleep(800);
    await label('BarCrop on');
    await lb.screenshot({ path: path.join(tmp, 'on.png') });
    await lb.evaluate(() => document.getElementById('bc-label').remove());
    check(Math.abs(offScale - 1) < 0.005 && r.a >= 1.25 && r.a <= 1.45,
      `turning BarCrop off and on again: scale ${offScale.toFixed(4)} then ${r.a.toFixed(4)}`);
    // Stack the two at 1280 px wide with a thin gap, in 256 colours so the file stays small.
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', path.join(tmp, 'off.png'), '-i', path.join(tmp, 'on.png'),
      '-filter_complex', '[0]scale=1280:-2:flags=lanczos[a];[1]scale=1280:-2:flags=lanczos,pad=iw:ih+8:0:8:white[b];' +
      '[a][b]vstack,split[x][y];[x]palettegen=max_colors=256[p];[y][p]paletteuse=dither=none',
      '-frames:v', '1', BEFORE_AFTER]);
    console.log(`before/after: ${BEFORE_AFTER} (${fs.statSync(BEFORE_AFTER).size} bytes)`);

    // full-frame
    const fu = await ctx.newPage();
    await fu.goto(`${base}/page?v=full`);
    await sleep(6500);
    r = await scaleOf(fu);
    console.log(`full: ${JSON.stringify(r)}`);
    check(r.playing, 'full-frame video is playing');
    check(r.a === 1 || Math.abs(r.a - 1) < 0.005, `full-frame video not zoomed, scale ${r.a.toFixed(4)}`);

    // a zoom set for this video (Alt + Shift + =) ends when the page plays another video
    await fu.bringToFront();
    await fu.mouse.click(VIEW.width / 2, VIEW.height / 2);
    await fu.keyboard.press('Alt+Shift+Equal'); await sleep(800);
    const zoomed = (await scaleOf(fu)).a;
    await fu.evaluate(() => { const v = document.querySelector('video'); v.src = '/full.webm?next'; v.play(); });
    await sleep(2500);
    r = await scaleOf(fu);
    check(zoomed > 1.05 && Math.abs(r.a - 1) < 0.005,
      `zoom for one video ends with a new source: ${zoomed.toFixed(4)} then ${r.a.toFixed(4)}`);
    await fu.close();

    // the <video> element itself in full screen (a plain player's own button): the browser forces
    // transform:none on it, so the zoom must show up as a crop (object-view-box)
    await pop.evaluate(() => new Promise((r) => chrome.storage.local.set({ fullscreenOnly: true }, r)));
    await lb.bringToFront();
    const cdp0 = await ctx.newCDPSession(lb);
    await cdp0.send('Runtime.evaluate', { expression: "document.querySelector('video').requestFullscreen()", userGesture: true, awaitPromise: true });
    await sleep(1500);
    r = await scaleOf(lb);
    check(/inset/.test(r.crop), `video element full screen: picture cropped (object-view-box ${r.crop})`);
    await lb.evaluate(() => document.exitFullscreen()); await sleep(800);
    r = await scaleOf(lb);
    check(r.crop === 'none' && r.a === 1, 'out of full screen: no crop, no zoom (only zoom in full screen)');
    await pop.evaluate(() => new Promise((r) => chrome.storage.local.set({ fullscreenOnly: false }, r)));

    // a dark area on one side of a letterboxed picture must not count as a side bar
    const ds = await ctx.newPage();
    await ds.goto(`${base}/page?v=darkside`);
    let max = 0, shift = 0;
    for (let i = 0; i < 40; i++) {
      await sleep(250);
      const d = await scaleOf(ds);
      max = Math.max(max, d.a); shift = Math.max(shift, Math.abs(d.dx), Math.abs(d.dy));
    }
    check(max <= 1.45, `dark areas not taken for bars: highest zoom ${max.toFixed(4)} (expected ~1.33)`);
    check(shift < 20, `picture stays centred: largest shift ${shift.toFixed(1)} px`);
    await ds.close();

    // a lopsided dark shot in a full-frame video must not start a zoom within 5 s
    const dk = await ctx.newPage();
    await dk.goto(`${base}/page?v=darkscene`);
    let dmax = 0;
    for (let i = 0; i < 36; i++) { await sleep(250); dmax = Math.max(dmax, (await scaleOf(dk)).a); }
    check(dmax < 1.005, `5 s lopsided dark shot in a full-frame video: no zoom (highest ${dmax.toFixed(4)})`);
    await dk.close();

    // off-centre bars: centred part first, then the bars as they are once steady (~8 s), so the
    // picture ends up centred on screen with no black strip left on one side (as in 2.0.1)
    const oc = await ctx.newPage();
    await oc.goto(`${base}/page?v=offcentre`);
    const t3 = Date.now();
    while (Date.now() - t3 < 16000) { r = await scaleOf(oc); if (r.dy > 20) break; await sleep(250); }
    await sleep(1000); r = await scaleOf(oc);
    console.log(`off-centre: ${JSON.stringify(r)} after ${Date.now() - t3} ms`);
    // expected: scale 2560/1920 = 1.333 (width filled) and the picture moved down by ~40 px
    check(r.a >= 1.25 && r.a <= 1.45 && r.dy > 30 && r.dy < 50,
      `off-centre bars removed and picture centred: scale ${r.a.toFixed(4)}, shift ${r.dy.toFixed(1)} px (expected ~40)`);
    await oc.close();

    // video inside a shadow root (web-component players)
    const sh = await ctx.newPage();
    await sh.goto(`${base}/page?v=letterboxed&shadow=1`);
    const t1 = Date.now();
    while (Date.now() - t1 < 10000) { r = await scaleOf(sh); if (r.a > 1.3) break; await sleep(250); }
    check(r.attr && r.a >= 1.25 && r.a <= 1.45, `video in a shadow root zoomed, scale ${r.a.toFixed(4)}`);
    // Alt + M typed in that component's text box is typing, not a shortcut
    await sh.evaluate(() => document.getElementById('h').shadowRoot.getElementById('in').focus());
    await sh.keyboard.press('Alt+KeyM'); await sleep(300);
    const mode = await pop.evaluate(() => new Promise((r) => chrome.storage.local.get({ mode: 'auto' }, (o) => r(o.mode))));
    check(mode === 'auto', `Alt+M in a text box inside a shadow root left alone (mode ${mode})`);
    // that component's <video> itself in full screen: the document only reports the host
    await pop.evaluate(() => new Promise((r) => chrome.storage.local.set({ fullscreenOnly: true }, r)));
    const cdp1 = await ctx.newCDPSession(sh);
    await cdp1.send('Runtime.evaluate', { expression: "document.getElementById('h').shadowRoot.querySelector('video').requestFullscreen()", userGesture: true, awaitPromise: true });
    await sleep(1500);
    r = await scaleOf(sh);
    check(/inset/.test(r.crop), `video in a shadow root in full screen: picture cropped (object-view-box ${r.crop})`);
    await sh.evaluate(() => document.exitFullscreen()); await sleep(500);
    await pop.evaluate(() => new Promise((r) => chrome.storage.local.set({ fullscreenOnly: false }, r)));
    await sh.close();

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
    // Sharp (2x) picture, and a 2100x1080 screen so "Fill screen width" shows the README's 110% example.
    // The popup reads the screen size when it opens, so it is reloaded after the change.
    const cdp = await ctx.newCDPSession(shot);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 360, height: 800, deviceScaleFactor: 2, mobile: false,
      screenWidth: 2100, screenHeight: 1080 });
    await shot.reload();
    await shot.waitForTimeout(2000);
    const fillBtn = await shot.evaluate(() => (document.getElementById('fillWidth') || {}).textContent || '');
    check(/110%/.test(fillBtn), `popup on a 2100x1080 screen offers "${fillBtn.trim()}" (expected 110%)`);
    const box = await shot.evaluate(() => ({ h: Math.ceil(Math.max(...[...document.body.querySelectorAll('*')].map((e) => e.getBoundingClientRect().bottom))) + 12 }));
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
