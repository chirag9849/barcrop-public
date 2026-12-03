'use strict';

const DEFAULTS = {
  enabled: true,
  mode: 'auto',
  manualZoom: 110,
  fill: 'width',
  fullscreenOnly: true,
  showButton: true,
};

const MODE_HINTS = {
  auto: 'Zooms only videos with black bars at the top and bottom. Alt + scroll zooms any video, just for that video.',
  manual: 'Uses the zoom below for every video, with or without bars.',
};
const FILL_HINTS = {
  width: 'Always fills the screen width. Can trim a little off the top and bottom.',
  screen: 'No black bars anywhere. Very wide films lose a strip on the left and right.',
  fit: 'Never cuts anything off, so narrower videos keep bars at the sides.',
};

const $ = (id) => document.getElementById(id);
let settings = { ...DEFAULTS };
let lastStatus = null;
let dragging = false;

const isManual = () => settings.mode === 'manual';

// Zoom that makes a 16:9 video fill this screen's width (2100x1080 -> 110%).
function fillWidthZoom() {
  const { width: sw, height: sh } = window.screen;
  if (!sw || !sh) return DEFAULTS.manualZoom;
  return Math.min(200, Math.max(100, Math.ceil((sw / sh) / (16 / 9) * 100 - 0.01)));
}

function shownZoom() {
  if (isManual()) return settings.manualZoom;
  if (lastStatus && lastStatus.state !== 'off') return Math.max(100, Math.round(lastStatus.scale * 100));
  return 100;
}

function render() {
  $('enabled').checked = !!settings.enabled;
  document.body.classList.toggle('off', !settings.enabled);
  document.body.classList.toggle('manual', isManual());

  for (const b of document.querySelectorAll('#mode button')) {
    b.setAttribute('aria-pressed', String(b.dataset.value === settings.mode));
  }
  for (const b of document.querySelectorAll('#fill button')) {
    b.setAttribute('aria-pressed', String(b.dataset.value === settings.fill));
  }
  $('modeHint').textContent = MODE_HINTS[settings.mode] || '';
  $('fillHint').textContent = FILL_HINTS[settings.fill] || '';

  if (!dragging) $('zoom').value = shownZoom();
  $('zoomOut').textContent = `${dragging ? $('zoom').value : shownZoom()}%`;
  const fw = fillWidthZoom();
  $('fillWidth').textContent = `Fill screen width (${fw}%)`;
  $('fillWidth').title = `Makes a 16:9 video exactly as wide as your ${screen.width}×${screen.height} screen`;
  $('zoomHint').textContent = isManual()
    ? 'Applies to every video until you switch back to Auto.'
    : 'Moving the slider switches to Manual (every video).';

  $('fullscreenOnly').checked = !!settings.fullscreenOnly;
  $('showButton').checked = !!settings.showButton;
}

function save(patch) {
  Object.assign(settings, patch);
  chrome.storage.local.set(patch);
  render();
  setTimeout(refreshStatus, 120);
}

function fmtAspect(a) {
  if (!a || !isFinite(a)) return '?';
  const named = [[16 / 9, '16:9'], [4 / 3, '4:3'], [9 / 16, '9:16'], [1, '1:1']];
  for (const [v, n] of named) if (Math.abs(a - v) / v < 0.015) return n;
  return `${a.toFixed(2)}:1`;
}

function barsText(c) {
  const pct = (f) => `${Math.round(f * 100)}%`;
  const parts = [];
  if (c.t) parts.push(`${pct(c.t)} top`);
  if (c.b) parts.push(`${pct(c.b)} bottom`);
  if (c.l) parts.push(`${pct(c.l)} left`);
  if (c.r) parts.push(`${pct(c.r)} right`);
  return parts.length ? `Bars: ${parts.join(', ')}` : '';
}

function renderStatus(st) {
  let tone = 'idle';
  let title;
  let detail = '';

  if (!st) {
    title = 'No video in this tab';
    detail = 'Start a video on any site and this shows what BarCrop is doing.';
  } else {
    const waitingForFs = settings.fullscreenOnly && !st.fullscreen;
    const zoom = waitingForFs
      ? 'zooms in full screen'
      : st.scale > 1.004 ? `zoom ${Math.round(st.scale * 100)}%` : 'no zoom needed here';
    switch (st.state) {
      case 'off':
        title = 'Off';
        detail = 'Turn it on with the switch or Alt+B.';
        break;
      case 'manual':
        tone = 'good';
        title = `Manual zoom ${settings.manualZoom}% (every video)`;
        detail = waitingForFs ? 'zooms in full screen' : '';
        break;
      case 'waiting':
        tone = 'busy';
        title = 'Looking for black bars…';
        detail = 'Needs a couple of seconds of the video playing.';
        break;
      case 'dark':
        tone = 'busy';
        title = 'Waiting for a brighter scene';
        detail = 'Too dark to measure right now. If this never changes, use Manual zoom.';
        break;
      case 'protected':
      case 'blocked': {
        // protected = copy-protected (DRM); blocked = served from another site that doesn't let pages read it
        const what = st.state === 'protected' ? 'Protected video (DRM)' : "Can't read this video's picture";
        if (st.siteZoom) {
          tone = 'good';
          title = `${what}: ${st.host} zoom ${st.siteZoom}%`;
          detail = 'Remembered for this site. Alt + scroll to change it, Alt+0 to clear it.';
        } else {
          tone = 'busy';
          title = what;
          detail = (st.state === 'protected' ? '' : 'The site serves it from another address that blocks reading. ') +
            `Auto can't see this picture. Alt + scroll over it to set a zoom for ${st.host}; it's remembered.`;
        }
        break;
      }
      case 'none':
        tone = 'good';
        title = 'No black bars in this video';
        detail = `${st.videoW}×${st.videoH} (${fmtAspect(st.frameAspect)}) · not zoomed`;
        break;
      case 'bars':
        tone = 'good';
        if (st.letterboxed) {
          title = `Bars found: picture is ${fmtAspect(st.pictureAspect)}`;
          detail = [barsText(st.crop), zoom].filter(Boolean).join(' · ');
        } else {
          title = 'No black bars at top and bottom';
          detail = `${barsText(st.crop)} · not zoomed`;
        }
        break;
      default:
        title = 'Working…';
    }
  }

  if (st && st.enabled && st.override != null) {
    tone = 'good';
    title = `Zoom ${st.override}% for this video`;
    detail = 'Set with Alt + scroll. Alt+0 undoes it; the next video starts fresh.';
  }

  $('status').dataset.tone = tone;
  $('statusTitle').textContent = title;
  $('statusDetail').textContent = detail;
}

async function refreshStatus() {
  let st = null;
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && tab.id != null) st = await chrome.tabs.sendMessage(tab.id, { type: 'barcrop:status' });
  } catch {
    st = null;
  }
  lastStatus = st || null;
  renderStatus(lastStatus);
  render();
}

$('enabled').addEventListener('change', (e) => save({ enabled: e.target.checked }));
for (const b of document.querySelectorAll('#mode button')) {
  b.addEventListener('click', () => save({ mode: b.dataset.value }));
}
for (const b of document.querySelectorAll('#fill button')) {
  b.addEventListener('click', () => save({ fill: b.dataset.value }));
}
$('zoom').addEventListener('pointerdown', () => { dragging = true; });
$('zoom').addEventListener('change', () => { dragging = false; render(); });
$('zoom').addEventListener('input', (e) => {
  save({ enabled: true, mode: 'manual', manualZoom: Number(e.target.value) });
});
$('fillWidth').addEventListener('click', () => save({ enabled: true, mode: 'manual', manualZoom: fillWidthZoom() }));
$('fullscreenOnly').addEventListener('change', (e) => save({ fullscreenOnly: e.target.checked }));
$('showButton').addEventListener('change', (e) => save({ showButton: e.target.checked }));

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  for (const [key, { newValue }] of Object.entries(changes)) {
    if (key in DEFAULTS) settings[key] = newValue === undefined ? DEFAULTS[key] : newValue;
  }
  render();
});

chrome.storage.local.get(DEFAULTS, (stored) => {
  settings = { ...DEFAULTS, ...stored };
  render();
});

refreshStatus();
setInterval(refreshStatus, 800);
