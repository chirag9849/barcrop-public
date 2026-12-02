# Changelog

Newest first. From v2.0.2 on, release numbers match the extension version in `manifest.json`.

## v2.0.2 - 2026-12-02

- README: says who it's for, works for any wide screen (not one screen size), adds a Limits
  section and a screenshot of the popup.
- Automated browser test (`tools/browser_test.js`) that loads the extension and checks Auto zoom.
- No change to how the extension behaves.

## v0.1.0 - 2026-12-02

- Contained extension version 2.0.1.

- First public release.
- Auto mode: measures black bars baked into a video and zooms to match (fill width, fill screen or fit picture).
- Manual zoom from the toolbar popup (default 110%).
- Alt + mouse wheel zoom, Alt + 0 reset, Alt + M mode switch, Alt + B on/off, Alt + = / Alt + - zoom.
- Per-site remembered zoom for copy-protected (DRM) sites.
- BarCrop button in the YouTube player bar.
