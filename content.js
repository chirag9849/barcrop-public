/*
 * BarCrop - content script (runs on every site)
 *
 * Looks at the video frames, finds black bars that are part of the picture itself
 * (letterboxing), and scales the <video> element so the real picture fills the
 * player. In full screen on a screen wider than 16:9 this turns "bars on all four
 * sides" into a picture that spans the full width of the screen.
 *
 * Copy-protected (DRM) videos, as on Netflix, Prime Video or Hotstar, can't be
 * measured: the browser never shows their frames to extensions. For those, the zoom
 * you set with Alt + scroll is remembered for the site.
 */
(() => {
  'use strict';

  const DEFAULTS = {
    enabled: true,
    mode: 'auto',          // 'auto': measure the bars, 'manual': use manualZoom
    manualZoom: 110,       // percent; 110% fills a 2100x1080 screen with a 16:9 video (2100 / 1920 = 1.094)
    fill: 'width',         // auto mode: 'width' = always fill the width, 'screen' = no bars at all,
                           //            'fit' = whole picture visible
    fullscreenOnly: true,
    showButton: true,
    siteZoom: {},          // { 'netflix.com': 112, ... } zoom for protected videos, per site
  };
  const HOST = location.hostname.replace(/^www\./, '');
  const IS_YT = /(^|\.)youtube(-nocookie)?\.com$/.test(location.hostname);
  const MIN_VIDEO_AREA = 240 * 135; // ignore thumbnails and tiny previews
  const MANUAL_MAX = 200;
  const ZOOM_STEP = 2;          // percent per wheel notch or key press
  const WHEEL_NOTCH = 50;       // wheel delta that counts as one step (a mouse notch is ~100)

  // Detection tuning. Fractions are of the frame's height (rows) or width (columns).
  const TICK_MS = 500;          // how often a frame is checked while the video plays
  const SAMPLE_LONG_SIDE = 384; // frames are measured at this size
  const LUMA_T = 36;            // pixels brighter than this (0-255) count as picture
  const LINE_MIN = 0.02;        // a row/column is picture if over 2% of it is bright
  const GAP_TOL = 0.03;         // dark gaps up to 3% inside the picture are bridged
  const DARK_FRAME = 0.03;      // frames with under 3% bright pixels are skipped
  const MIN_PICTURE = 0.3;      // results leaving under 30% of the frame are ignored
  const MIN_BAR = 0.01;         // bars thinner than 1% are treated as no bar
  const TRIM = 0.005;           // extra trim on barred edges so no dark line is left
  const TOL = 0.012;            // two measurements within 1.2% are "the same"
  const SYM_TOL = 0.02;         // bars within 2% of each other count as symmetric
  const HITS_FIRST = 3;         // matching frames needed to start cropping (~1.5 s)
  const HITS_TIGHTEN = 6;       // ...to crop further later on (~3 s)
  const HITS_ASYM = 16;         // ...when the bars are lopsided (~8 s)
  const HITS_SETTLED = 30;      // ...once this video has shown a taller picture (~15 s), so
                                //    films that switch shape between shots don't pump the zoom
  const HITS_EXPAND = 2;        // frames showing picture inside the cropped area before backing off
  const MAX_FILL_CROP = 0.15;   // "fill width" hides at most 15% of the picture height
  const MAX_COVER_CROP = 0.25;  // "fill screen" hides at most 25% of the picture width or height
  const SNAP_MS = 700;          // no zoom animation right after the player resizes
  const ZERO = Object.freeze({ t: 0, b: 0, l: 0, r: 0 });

  const BASE_CSS = `
video[data-barcrop]{transition:transform .2s ease-out}
.barcrop-osd{position:fixed;top:7%;left:50%;transform:translateX(-50%);z-index:2147483647;max-width:80%;padding:8px 14px;border-radius:8px;background:rgba(12,12,12,.8);color:#fff;font:500 15px/1.35 Roboto,"Segoe UI",Arial,sans-serif;text-align:center;pointer-events:none;opacity:0;transition:opacity .2s}
.barcrop-osd.show{opacity:1}
.barcrop-btn svg{pointer-events:none}
.barcrop-btn:not(.on) svg{opacity:.4!important}
`;

  let settings = { ...DEFAULTS };
  let player = null;
  let video = null;
  let alive = true;
  let timer = 0;

  // detection state
  let crop = ZERO;            // bars currently cropped, as fractions of the frame
  let locked = false;         // true once a first measurement has been confirmed
  let candidate = null;
  let candidateHits = 0;
  let expandHits = 0;
  let expanded = false;       // the crop has had to back off at least once in this video
  let override = null;        // zoom % set with Alt + scroll for the current video only
  let lastFrameTime = -1;
  let lastSrc = '';
  let detectState = 'waiting'; // waiting | dark | none | bars | blocked | protected

  // output state
  let applied = { s: 1, tx: 0, ty: 0 };
  let lastCss = null;
  let snapUntil = 0;
  let button = null;
  let osdEl = null;
  let osdTimer = 0;

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true, alpha: false });

  const styleEl = document.createElement('style');
  styleEl.id = 'barcrop-style';

  const ro = new ResizeObserver(() => { snap(); layout(); });

  // ---------------------------------------------------------------- settings

  function extensionAlive() {
    try { return !!(chrome.runtime && chrome.runtime.id); } catch { return false; }
  }

  function onStorageChange(changes, area) {
    if (area !== 'local') return;
    const prevMode = settings.mode;
    for (const [key, { newValue }] of Object.entries(changes)) {
      if (key in DEFAULTS) settings[key] = newValue === undefined ? DEFAULTS[key] : newValue;
    }
    void prevMode; // detection runs in both modes, so switching keeps what was measured
    layout();
    updateButton();
  }

  function loadSettings() {
    try {
      chrome.storage.local.get(DEFAULTS, (stored) => {
        settings = { ...DEFAULTS, ...stored };
        layout();
        updateButton();
      });
      chrome.storage.onChanged.addListener(onStorageChange);
    } catch { /* extension reloaded; teardown happens on the next tick */ }
  }

  function saveSettings(patch) {
    Object.assign(settings, patch);
    try { chrome.storage.local.set(patch); } catch { /* ignore */ }
    layout();
    updateButton();
  }

  // ---------------------------------------------------------------- measuring

  // Measures one frame. Returns bar sizes {t,b,l,r} as fractions, {dark:true} when
  // the frame can't be judged, or null when there is no frame yet.
  function measure(v) {
    const vw = v.videoWidth, vh = v.videoHeight;
    if (!vw || !vh) return null;
    const k = SAMPLE_LONG_SIDE / Math.max(vw, vh);
    const w = Math.max(16, Math.round(vw * k));
    const h = Math.max(16, Math.round(vh * k));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    ctx.drawImage(v, 0, 0, w, h);
    const px = ctx.getImageData(0, 0, w, h).data; // throws SecurityError if the frame is off-limits

    const rows = new Uint32Array(h);
    const cols = new Uint32Array(w);
    let bright = 0;
    for (let y = 0, i = 0; y < h; y++) {
      for (let x = 0; x < w; x++, i += 4) {
        if (((px[i] * 54 + px[i + 1] * 183 + px[i + 2] * 19) >> 8) > LUMA_T) {
          rows[y]++; cols[x]++; bright++;
        }
      }
    }
    if (bright < w * h * DARK_FRAME) return { dark: true };

    const rr = mainRun(rows, w * LINE_MIN, Math.round(h * GAP_TOL));
    const cr = mainRun(cols, h * LINE_MIN, Math.round(w * GAP_TOL));
    if (!rr || !cr || rr[1] - rr[0] + 1 < h * MIN_PICTURE || cr[1] - cr[0] + 1 < w * MIN_PICTURE) {
      return { dark: true };
    }
    const z = (f) => (f < MIN_BAR ? 0 : f);
    return {
      t: z(rr[0] / h),
      b: z((h - 1 - rr[1]) / h),
      l: z(cr[0] / w),
      r: z((w - 1 - cr[1]) / w),
    };
  }

  // Longest stretch of picture lines, bridging short dark gaps, so burned-in
  // subtitles or a logo sitting inside a bar don't count as picture.
  function mainRun(counts, min, gap) {
    let best = null, start = -1, last = -1;
    for (let i = 0; i < counts.length; i++) {
      if (counts[i] <= min) continue;
      if (start < 0 || i - last - 1 > gap) start = i;
      last = i;
      if (!best || last - start > best[1] - best[0]) best = [start, last];
    }
    return best;
  }

  const same = (a, b) =>
    Math.abs(a.t - b.t) <= TOL && Math.abs(a.b - b.b) <= TOL &&
    Math.abs(a.l - b.l) <= TOL && Math.abs(a.r - b.r) <= TOL;
  const exposes = (d, c) => d.t < c.t - TOL || d.b < c.b - TOL || d.l < c.l - TOL || d.r < c.r - TOL;
  const symmetric = (d) => Math.abs(d.t - d.b) <= SYM_TOL && Math.abs(d.l - d.r) <= SYM_TOL;
  const isZero = (c) => !c.t && !c.b && !c.l && !c.r;

  function resetDetection() {
    crop = ZERO;
    locked = false;
    candidate = null;
    candidateHits = 0;
    expandHits = 0;
    expanded = false;
    override = null;            // a new video starts back on Auto / Manual
    lastFrameTime = -1;
    detectState = 'waiting';
  }

  function setCrop(c) {
    crop = { t: c.t, b: c.b, l: c.l, r: c.r };
    locked = true;
    candidate = null;
    candidateHits = 0;
    expandHits = 0;
    detectState = isZero(crop) ? 'none' : 'bars';
    layout();
  }

  function vote(d, need) {
    if (candidate && same(candidate, d)) candidateHits++;
    else { candidate = d; candidateHits = 1; }
    if (candidateHits >= need) setCrop(d);
  }

  // Bars are steady while the picture keeps changing, so a new crop is only taken
  // after several matching frames. If picture shows up inside the cropped area,
  // the crop backs off quickly so nothing real stays hidden.
  function feed(r) {
    if (!r) return;
    if (r.dark) {
      if (!locked) detectState = 'dark';
      return;
    }
    if (!locked) {
      detectState = 'waiting';
      vote(r, symmetric(r) ? HITS_FIRST : HITS_TIGHTEN);
      return;
    }
    if (exposes(r, crop)) {
      candidate = null;
      candidateHits = 0;
      if (++expandHits >= HITS_EXPAND) {
        expanded = true;
        setCrop({
          t: Math.min(crop.t, r.t), b: Math.min(crop.b, r.b),
          l: Math.min(crop.l, r.l), r: Math.min(crop.r, r.r),
        });
      }
      return;
    }
    expandHits = 0;
    if (same(r, crop)) {
      candidate = null;
      candidateHits = 0;
      return;
    }
    vote(r, !symmetric(r) ? HITS_ASYM : expanded ? HITS_SETTLED : HITS_TIGHTEN);
  }

  // ---------------------------------------------------------------- zooming

  function isFullscreen() {
    return !!(document.fullscreenElement || document.webkitFullscreenElement);
  }

  // True when the video has black bars baked in at both the top and the bottom.
  // Only these videos are ever zoomed.
  function letterboxed() {
    return locked && crop.t > 0 && crop.b > 0;
  }

  function effectiveCrop() {
    if (!video || !locked) return ZERO;
    const tr = (v) => (v > 0 ? Math.min(0.45, v + TRIM) : 0);
    return { t: tr(crop.t), b: tr(crop.b), l: tr(crop.l), r: tr(crop.r) };
  }

  function offsetIn(el, ancestor) {
    let x = 0, y = 0, n = el;
    while (n && n !== ancestor) {
      x += n.offsetLeft;
      y += n.offsetTop;
      n = n.offsetParent;
      if (n && n !== ancestor && !ancestor.contains(n)) return null;
    }
    return n === ancestor ? { x, y } : null;
  }

  // A copy-protected video can't be measured, so the site's remembered zoom is used.
  function isProtected() { return detectState === 'protected' || detectState === 'blocked'; }
  function siteZoom() {
    const z = Number(settings.siteZoom && settings.siteZoom[HOST]);
    return z >= 100 ? z : null;
  }

  function computeTransform() {
    const none = { s: 1, tx: 0, ty: 0 };
    if (!video || !player || !video.isConnected || !settings.enabled) return none;
    if (settings.fullscreenOnly && !isFullscreen()) return none;
    // Auto only zooms videos with black bars at the top and bottom, or protected
    // videos on a site where you've set a zoom. Your own zoom (this-video zoom or
    // Manual mode) applies to any video.
    if (override == null && settings.mode === 'auto' && !letterboxed() &&
        !(isProtected() && siteZoom())) return none;

    const vw = video.videoWidth, vh = video.videoHeight;
    const ew = video.offsetWidth, eh = video.offsetHeight;
    const pw = player.clientWidth, ph = player.clientHeight;
    if (!vw || !vh || !ew || !eh || !pw || !ph) return none;

    const c = effectiveCrop();
    const k = Math.min(ew / vw, eh / vh);            // picture as drawn inside the element
    const rw = vw * k, rh = vh * k;

    let s;
    if (override != null) {
      s = override / 100;
    } else if (settings.mode === 'manual') {
      s = (Number(settings.manualZoom) || 100) / 100;
    } else if (isProtected()) {
      s = siteZoom() / 100;
    } else {
      const cw = rw * (1 - c.l - c.r);               // picture without its bars
      const ch = rh * (1 - c.t - c.b);
      const fit = Math.min(pw / cw, ph / ch);        // whole picture visible
      if (settings.fill === 'screen') {              // no bars anywhere, trims the long side
        s = Math.max(fit, Math.min(Math.max(pw / cw, ph / ch),
          pw / (cw * (1 - MAX_COVER_CROP)), ph / (ch * (1 - MAX_COVER_CROP))));
      } else if (settings.fill === 'width') {        // full width, may trim top and bottom
        s = Math.max(fit, Math.min(pw / cw, ph / (ch * (1 - MAX_FILL_CROP))));
      } else {
        s = fit;
      }
    }
    if (s < 1.005) return none;

    // Scale around the element's centre, then move the picture's centre to the player's centre.
    const pos = offsetIn(video, player) || { x: (pw - ew) / 2, y: (ph - eh) / 2 };
    const offX = ((c.l - c.r) / 2) * rw;
    const offY = ((c.t - c.b) / 2) * rh;
    const tx = pw / 2 - (pos.x + ew / 2) - s * offX;
    const ty = ph / 2 - (pos.y + eh / 2) - s * offY;
    return { s, tx, ty };
  }

  function snap() { snapUntil = performance.now() + SNAP_MS; }

  function layout() {
    if (!alive) return;
    const t = computeTransform();
    applied = t;
    let css = BASE_CSS;
    if (t.s !== 1) {
      css += `video[data-barcrop]{transform:translate(${t.tx.toFixed(1)}px,${t.ty.toFixed(1)}px) scale(${t.s.toFixed(4)})!important;transform-origin:50% 50%!important}` +
             `[data-barcrop-player]{overflow:hidden!important}`;
    }
    if (performance.now() < snapUntil) css += 'video[data-barcrop]{transition:none!important}';
    if (css !== lastCss) { styleEl.textContent = css; lastCss = css; }
    if (!styleEl.isConnected) (document.head || document.documentElement).appendChild(styleEl);
  }

  // ---------------------------------------------------------------- player UI

  function makeButton() {
    const NS = 'http://www.w3.org/2000/svg';
    const b = document.createElement('button');
    b.className = 'ytp-button barcrop-btn';
    b.type = 'button';
    // Same build as YouTube's own icons (24x24 with width/height set), so their CSS
    // sizes and centres it. Picture: a wide band with a <-> cut out of it, and the
    // black bars it removes as faint strips above and below (matches the toolbar icon).
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('width', '24');
    svg.setAttribute('height', '24');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = (d, extra = {}) => {
      const el = document.createElementNS(NS, 'path');
      el.setAttribute('d', d);
      el.setAttribute('fill', '#fff');
      for (const [k, v] of Object.entries(extra)) el.setAttribute(k, v);
      return el;
    };
    const bars = path('M4 2.5h16a1 1 0 0 1 0 2H4a1 1 0 0 1 0-2zM4 19.5h16a1 1 0 0 1 0 2H4a1 1 0 0 1 0-2z',
      { 'fill-opacity': '0.55' });
    const band = path('M3 6.5h18a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2z' +
      'M5 12l3.5-3.5v2.5h7V8.5L19 12l-3.5 3.5V13h-7v2.5z', { 'fill-rule': 'evenodd' });
    svg.append(bars, band);
    b.append(svg);
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      saveSettings({ enabled: !settings.enabled });
      osd(describe());
    });
    return b;
  }

  function updateButton() {
    if (!alive) return;
    if (!IS_YT || !player || !settings.showButton) {
      if (button) { button.remove(); button = null; }
      return;
    }
    // Newer player splits the right side into -left / -right groups.
    const host = player.querySelector('.ytp-right-controls-left') || player.querySelector('.ytp-right-controls');
    if (!host) return;
    if (!button) button = makeButton();
    if (button.parentNode !== host) host.insertBefore(button, host.firstChild);
    const on = !!settings.enabled;
    button.classList.toggle('on', on);
    button.setAttribute('aria-pressed', String(on));
    const label = `BarCrop ${on ? 'on' : 'off'} (Alt+B)`;
    if (button.title !== label) {
      button.title = label;
      button.setAttribute('aria-label', label);
    }
  }

  function osd(text) {
    if (!player || !text) return;
    // Inside the full-screen element (or the page) so it shows on any site.
    const fs = document.fullscreenElement || document.webkitFullscreenElement;
    const host = IS_YT ? player : (fs && fs.tagName !== 'VIDEO' ? fs : document.body || document.documentElement);
    if (!osdEl || !osdEl.isConnected || osdEl.parentNode !== host) {
      if (osdEl) osdEl.remove();
      osdEl = document.createElement('div');
      osdEl.className = 'barcrop-osd';
      host.appendChild(osdEl);
    }
    osdEl.textContent = text;
    osdEl.classList.add('show');
    clearTimeout(osdTimer);
    osdTimer = setTimeout(() => osdEl && osdEl.classList.remove('show'), 1800);
  }

  function fmtAspect(a) {
    if (!a || !isFinite(a)) return '?';
    const named = [[16 / 9, '16:9'], [4 / 3, '4:3'], [9 / 16, '9:16'], [1, '1:1']];
    for (const [v, n] of named) if (Math.abs(a - v) / v < 0.015) return n;
    return `${a.toFixed(2)}:1`;
  }

  function pictureAspect(c) {
    const vw = video ? video.videoWidth : 0, vh = video ? video.videoHeight : 0;
    if (!vw || !vh) return 0;
    return (vw * (1 - c.l - c.r)) / (vh * (1 - c.t - c.b));
  }

  function describe() {
    if (!settings.enabled) return 'BarCrop off';
    if (override != null) return `Zoom ${override}% for this video · Alt+0 to undo`;
    if (settings.mode === 'manual') return `Manual zoom ${settings.manualZoom}% for every video`;
    if (isProtected()) {
      return siteZoom()
        ? `Protected video · ${HOST} zoom ${siteZoom()}% (remembered)`
        : `Protected video · Alt + scroll sets a zoom for ${HOST}`;
    }
    if (settings.fullscreenOnly && !isFullscreen()) return 'Auto · zooms in full screen';
    const fill = { width: 'fill width', screen: 'fill screen', fit: 'fit picture' }[settings.fill] || 'fill width';
    switch (detectState) {
      case 'bars': return letterboxed()
        ? `Auto · picture ${fmtAspect(pictureAspect(crop))} · ${fill}`
        : 'Auto · no black bars at top and bottom, not zoomed';
      case 'none': return 'Auto · no black bars, not zoomed';
      default: return `Auto · looking for bars · ${fill}`;
    }
  }

  // Alt + scroll / Alt+= / Alt+- zoom the current video only, with or without bars.
  // On a protected video (Auto can't see it) the zoom is remembered for the whole site.
  // Starts from the zoom on screen right now, so taking over from Auto doesn't jump.
  function zoomBy(step) {
    const forSite = isProtected() && settings.mode === 'auto';
    const current = settings.enabled ? Math.max(100, Math.round(applied.s * 100)) : 100;
    const base = forSite ? (siteZoom() || current) : override != null ? override : current;
    const z = Math.round(Math.min(MANUAL_MAX, Math.max(100, base + step)));
    if (!settings.enabled) saveSettings({ enabled: true });
    if (forSite) saveSettings({ siteZoom: { ...settings.siteZoom, [HOST]: z } });
    else override = z;
    layout();
    const note = settings.fullscreenOnly && !isFullscreen() ? ' (applies in full screen)' : '';
    return forSite
      ? `Zoom ${z}% for ${HOST}, remembered${note} · Alt+0 to reset`
      : `Zoom ${z}% for this video${note} · Alt+0 to undo`;
  }

  function clearOverride() {
    if (override == null && isProtected() && siteZoom()) {
      const rest = { ...settings.siteZoom };
      delete rest[HOST];
      saveSettings({ siteZoom: rest });
      return `Zoom for ${HOST} cleared`;
    }
    override = null;
    layout();
    return describe();
  }

  let wheelAcc = 0;
  let altUsed = false;

  // Alt + mouse wheel over the video (or anywhere in full screen), ZOOM_STEP% per notch.
  function overPlayer(e) {
    if (player.contains(e.target)) return true;
    // Other sites often lay their controls over the video in a separate element.
    const r = player.getBoundingClientRect ? player.getBoundingClientRect() : null;
    return !!r && e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
  }

  function onWheel(e) {
    if (!e.altKey || e.ctrlKey || e.metaKey || !player) return;
    if (!isFullscreen() && !overPlayer(e)) return;
    e.preventDefault();
    e.stopPropagation();
    altUsed = true;
    const raw = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
    const d = e.deltaMode === 1 ? raw * 33 : e.deltaMode === 2 ? raw * 400 : raw;
    let dir;
    if (Math.abs(d) >= WHEEL_NOTCH) {        // a mouse wheel notch: one step
      wheelAcc = 0;
      dir = Math.sign(d);
    } else {                                 // touchpad: add up the small movements
      wheelAcc += d;
      if (Math.abs(wheelAcc) < WHEEL_NOTCH) return;
      dir = Math.sign(wheelAcc);
      wheelAcc = 0;
    }
    osd(zoomBy(-dir * ZOOM_STEP));           // wheel up zooms in
  }

  // Letting go of Alt after a zoom shouldn't also count as a lone Alt press in the browser.
  function onKeyUp(e) {
    if (e.key === 'Alt' && altUsed) {
      altUsed = false;
      e.preventDefault();
    }
  }

  // ---------------------------------------------------------------- wiring

  function onNewSource() {
    resetDetection();
    layout();
  }

  // The main video: YouTube's player, or elsewhere the biggest visible <video>.
  function findVideo() {
    if (IS_YT) return document.querySelector('#movie_player video');
    let best = null, bestArea = MIN_VIDEO_AREA - 1;
    for (const v of document.querySelectorAll('video')) {
      const area = v.offsetWidth * v.offsetHeight;
      if (area > bestArea) { best = v; bestArea = area; }
    }
    // Keep the current one unless it's gone or something much bigger appeared,
    // so small previews starting up don't steal it.
    if (video && video.isConnected && video.offsetWidth * video.offsetHeight >= bestArea * 0.6) return video;
    return best;
  }

  // The box the video is shown in. Zoomed video is clipped to it.
  function findPlayer(v) {
    if (IS_YT) return v.closest('#movie_player');
    let p = v.parentElement;
    while (p && p !== document.body && (!p.clientWidth || !p.clientHeight)) p = p.parentElement;
    return p || null;
  }

  function attach() {
    const v = findVideo();
    if (v === video && (!v || v.isConnected)) return;
    if (video) {
      video.removeEventListener('emptied', onNewSource);
      video.removeEventListener('resize', layout);
      video.removeAttribute('data-barcrop');
    }
    if (player) player.removeAttribute('data-barcrop-player');
    if (button) { button.remove(); button = null; }
    ro.disconnect();

    video = v || null;
    player = v ? findPlayer(v) : null;
    if (!video || !player) { video = null; player = null; return; }

    video.setAttribute('data-barcrop', '');
    player.setAttribute('data-barcrop-player', '');
    video.addEventListener('emptied', onNewSource);
    video.addEventListener('resize', layout);
    ro.observe(player);
    ro.observe(video);
    lastSrc = video.currentSrc;
    resetDetection();
  }

  function tick() {
    if (!extensionAlive()) { teardown(); return; }
    attach();
    if (video) {
      if (!video.hasAttribute('data-barcrop')) video.setAttribute('data-barcrop', '');
      if (!player.hasAttribute('data-barcrop-player')) player.setAttribute('data-barcrop-player', '');
      if (video.currentSrc !== lastSrc) { lastSrc = video.currentSrc; resetDetection(); }
      // DRM (Netflix, Prime Video, Hotstar...): the browser hides the frames, so don't try.
      if (video.mediaKeys && detectState !== 'protected') {
        detectState = 'protected';
        crop = ZERO;
        locked = false;
      }
      if (settings.enabled && !isProtected() &&
          !document.hidden && video.readyState >= 2 && !video.seeking &&
          video.currentTime !== lastFrameTime) {
        lastFrameTime = video.currentTime;
        try {
          feed(measure(video));
        } catch (e) {
          if (e && e.name === 'SecurityError') detectState = 'blocked';
        }
      }
    }
    layout();
    updateButton();
  }

  function onKey(e) {
    if (!e.altKey || e.ctrlKey || e.metaKey || !player) return;
    const el = e.target;
    if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
    let msg;
    switch (e.code) {
      case 'KeyB':
        saveSettings({ enabled: !settings.enabled });
        msg = describe();
        break;
      case 'KeyM':
        saveSettings({ enabled: true, mode: settings.mode === 'manual' ? 'auto' : 'manual' });
        msg = describe();
        break;
      case 'Equal':
      case 'NumpadAdd':
        msg = zoomBy(e.shiftKey ? 10 : ZOOM_STEP);
        break;
      case 'Minus':
      case 'NumpadSubtract':
        msg = zoomBy(e.shiftKey ? -10 : -ZOOM_STEP);
        break;
      case 'Digit0':
      case 'Numpad0':
        msg = clearOverride();
        break;
      default:
        return;
    }
    altUsed = true;
    e.preventDefault();
    e.stopPropagation();
    osd(msg);
  }

  function onFullscreen() {
    snap();
    layout();
    setTimeout(layout, 150);
    setTimeout(layout, 500);
  }

  function getStatus() {
    const c = effectiveCrop();
    const vw = video.videoWidth, vh = video.videoHeight;
    return {
      enabled: !!settings.enabled,
      state: !settings.enabled ? 'off' : settings.mode === 'manual' ? 'manual' : detectState,
      videoW: vw,
      videoH: vh,
      frameAspect: vw && vh ? vw / vh : 0,
      pictureAspect: pictureAspect(c),
      crop: c,
      scale: applied.s,
      fullscreen: isFullscreen(),
      detect: detectState,
      letterboxed: letterboxed(),
      override,
      host: HOST,
      protected: isProtected(),
      siteZoom: siteZoom(),
    };
  }

  function onMessage(msg, _sender, sendResponse) {
    if (!msg || msg.type !== 'barcrop:status' || !video || !player) return;
    sendResponse(getStatus());
  }

  function teardown() {
    if (!alive) return;
    alive = false;
    clearInterval(timer);
    clearTimeout(osdTimer);
    ro.disconnect();
    window.removeEventListener('keydown', onKey, true);
    window.removeEventListener('keyup', onKeyUp, true);
    window.removeEventListener('wheel', onWheel, { capture: true });
    document.removeEventListener('fullscreenchange', onFullscreen);
    document.removeEventListener('webkitfullscreenchange', onFullscreen);
    try { chrome.runtime.onMessage.removeListener(onMessage); } catch { /* ignore */ }
    try { chrome.storage.onChanged.removeListener(onStorageChange); } catch { /* ignore */ }
    if (video) {
      video.removeEventListener('emptied', onNewSource);
      video.removeEventListener('resize', layout);
      video.removeAttribute('data-barcrop');
    }
    if (player) player.removeAttribute('data-barcrop-player');
    if (button) button.remove();
    if (osdEl) osdEl.remove();
    styleEl.remove();
  }

  function init() {
    (document.head || document.documentElement).appendChild(styleEl);
    loadSettings();
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKeyUp, true);
    window.addEventListener('wheel', onWheel, { capture: true, passive: false });
    document.addEventListener('fullscreenchange', onFullscreen);
    document.addEventListener('webkitfullscreenchange', onFullscreen);
    try { chrome.runtime.onMessage.addListener(onMessage); } catch { /* ignore */ }
    timer = setInterval(tick, TICK_MS);
    tick();
  }

  init();
})();
