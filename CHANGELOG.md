# Changelog

Newest first. From v2.0.2 on, release numbers match the extension version in `manifest.json`.

## v2.0.3 - 2026-12-03

Fixes:

- Zoom now works when the video element itself is in full screen (the player's own full
  screen button on plain sites). The browser blocks zooming that element, so BarCrop crops
  the picture instead.
- A dark area on one side of the picture (a night sky, a dark wall) is no longer taken for a
  black bar. Before, it could zoom far in and push the picture off centre for a few seconds.
  Bars that really are off centre (more black at the bottom than at the top) are still removed
  in full: the even part at once, the rest once they have stayed the same for about 8 seconds.
- Videos inside web components (open shadow roots) are found and zoomed, also when that
  video itself is in full screen.
- After a video from another address that can't be read, the next video on the page is read
  normally again. Before, Auto stayed off for the rest of the page.
- The popup no longer calls such a video "Protected video (DRM)". It says "Can't read this
  video's picture".
- Shortcuts are ignored while typing in a text box inside a web component.
- The on-screen zoom note is no longer drawn hidden behind a full-screen video.

Docs and tests:

- README opens with a before/after picture, lists Windows, macOS and Linux, adds Edge, how to
  remove it and where it keeps its settings.
- The browser test covers every fix above, pins Playwright in `package.json`, leaves the clone
  clean, and runs on GitHub Actions.

## v2.0.2 - 2026-12-02

The first release on this repository's Releases page.

What the extension does:

- Auto mode: measures black bars baked into a video and zooms to match (fill width, fill screen
  or fit picture).
- Manual zoom from the toolbar popup (default 110%), with a button that picks the zoom that
  fills your screen's width.
- Alt + mouse wheel zoom, Alt + 0 reset, Alt + M mode switch, Alt + B on/off, Alt + = / Alt + -
  zoom.
- A remembered zoom per site for copy-protected (DRM) sites.
- A BarCrop button in the YouTube player bar.

Changes from 2.0.1:

- README: says who it's for, works for any wide screen (not one screen size), adds a Limits
  section and a screenshot of the popup.
- Automated browser test (`tools/browser_test.js`) that loads the extension and checks Auto zoom.
- No change to how the extension behaves.

## 2.0.1 - 2026-12-02

- First public version. It was released as v0.1.0, which is no longer on the Releases page.
