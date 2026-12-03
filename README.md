# BarCrop

A browser extension that removes black bars baked into videos (YouTube and other sites) by
zooming the picture. On a screen wider than 16:9, such as an ultrawide monitor or a projector
set to a custom wide resolution, full-screen films then fill the whole width instead of showing
bars on all four sides. It is also useful on a normal 16:9 screen for letterboxed films and
trailers.

![A 2.39:1 film on a 21:9 screen: BarCrop off (top) and on (bottom). Test pattern, not a real film.](docs/before-after.png)

*A 2.39:1 film on a 21:9 screen: BarCrop off (top) and on (bottom). Test pattern, not a real film.*

**Who it's for:** anyone who watches video in Brave, Chrome or Edge and is tired of black bars,
especially on wide screens and projectors.

## What it needs

A Chromium browser (Brave, Chrome or Edge) that supports Manifest V3 extensions, on Windows,
macOS or Linux. The same folder works on all of them. There is no build step and no package to
install. It has been tried on Windows (Brave) and on Linux (Chromium, in the automated test). It
has not been tried on a Mac yet. On a Mac, the Alt key in the shortcuts below is the Option key.

## Install

1. Download the latest `barcrop-vX.Y.Z.zip` from the [Releases page](../../releases)
   and unzip it somewhere permanent (the browser loads it from there every time), or clone this
   repository with `git clone`.
2. Open the extensions page: `brave://extensions`, `chrome://extensions` or `edge://extensions`.
3. Turn on **Developer mode** (top right in Brave and Chrome, in the left panel in Edge).
4. Click **Load unpacked** and pick the folder that contains `manifest.json` (the unzipped folder,
   or the top folder of your clone).
5. Reload any tabs with video that were already open.

To remove it, click **Remove** on its card on the same extensions page. Its settings are removed
with it.

## Which sites

Any site with a video. On installing, Brave warns that the extension can "read and change
data on all websites": that's needed to find the video on every site. It only reads the
video's picture and never sends anything anywhere: it makes no network requests at all. Its
settings, and the zoom you set for each copy-protected site, stay in the browser's own extension
storage on your computer.

**Netflix, Prime Video, Hotstar and other copy-protected (DRM) video:** the browser
hides these pictures from extensions, so Auto can't measure the bars. Alt + scroll over
the video sets a zoom for that site instead, and it's remembered (Netflix keeps its own
zoom, Prime Video its own, and so on). Alt + 0 clears it.

## Which videos get zoomed

In **Auto**, only videos with black bars baked in at the **top and bottom** (letterboxed
films and trailers). Videos without those bars are left alone. BarCrop checks the picture
for a second or two after a video starts before deciding.

You can still zoom **any** video yourself with **Alt + mouse wheel**. That zoom is for the
current video only; the next video starts fresh, and **Alt + 0** undoes it. (On copy-protected
sites it is kept for the whole site instead, as described above.)

## Two modes

![The BarCrop popup: Auto mode found bars and zoomed to 133%](docs/screenshot.png)

- **Auto** (default): measures the black bars in each video and zooms to match.
  - *Fill width* (default): always fills the screen width; may trim a little off the top and bottom.
  - *Fill screen*: no black bars at all; very wide films (2.39:1) lose a strip on the left and right.
  - *Fit picture*: never cuts anything off, so videos narrower than the screen keep side bars.
- **Manual zoom** (popup): one fixed zoom for every video, with or without bars.
  The default is 110%. The popup's **Fill screen width** button sets the exact zoom that makes
  a 16:9 video fill your screen's width. For example, on a 2100×1080 screen a 16:9 video is
  drawn 1920 px wide, and 2100 / 1920 = 109.4%, so the button picks 110%. On a normal 16:9
  screen it picks 100%.

Moving the popup slider switches to Manual zoom. By default BarCrop only zooms in full screen
(untick "Only zoom in full screen" in the popup to change that).

## Shortcuts

Alt + mouse wheel works with the pointer over the video, or anywhere in full screen. With
"Only zoom in full screen" ticked (the default), the zoom you set shows when the video is in
full screen.

| Keys | What it does |
| --- | --- |
| Alt + mouse wheel | zoom this video in / out, 2% per notch (over the video, or anywhere in full screen) |
| Alt + 0 | undo your zoom on this video |
| Alt + M | switch Auto / Manual zoom |
| Alt + B | turn BarCrop on / off |
| Alt + = / Alt + - | zoom this video in / out by 2% (hold Shift for 10%) |

There is also a BarCrop button in the YouTube player bar, and the toolbar popup shows what
was detected.

## Limits

- Copy-protected (DRM) video, including YouTube Movies purchases and rentals, can't be
  measured, so Auto does nothing there. Use Alt + scroll (saved per site) or Manual zoom.
- The same goes for a video the site loads from another address that doesn't allow pages to
  read it. The popup then says "Can't read this video's picture".
- Very wide films (2.39:1) still show thin bars at the top and bottom in *Fill width* on most
  screens, because the film is wider than the screen. *Fill screen* removes them by trimming
  the sides.
- *Fill width* hides at most 15% of the picture height, so a 4:3 picture inside a widescreen
  frame keeps narrow side bars.
- Films that change shape between shots may re-zoom after about 15 seconds.
- Zooming a 1080p stream far past about 135% looks slightly soft. Set the stream quality
  by hand if the site picks a low one.
- When the video element itself is full screen (the player's own full screen button on a plain
  site), the on-screen zoom note can't be shown. The popup still shows the zoom.
- Players built as closed web components (a closed shadow root, which pages can't look into)
  are not found. Open ones are.
- Not in the Chrome Web Store: it is installed with Load unpacked, as above.

## Testing

The test files are in the repository, not in the release zip, so clone the repository to run
them. `node tools/browser_test.js` loads the extension into a headless Chromium and plays generated
test videos. It checks that only a video with bars is zoomed, that dark areas inside the picture
are not taken for bars, and that the zoom also works when the video element itself is in full
screen and when the video sits inside a web component (a shadow root). It needs Node.js 20 or
later and ffmpeg. `package.json` pins the version of Playwright (the browser automation library)
that the test uses. From the repository's top folder:

```bash
npm ci
npx playwright install --with-deps chromium
npm test
```

`--with-deps` also installs the system libraries Chromium needs on a fresh Linux machine. `npm ci`
adds a `node_modules` folder, so test in a separate clone from the one your browser loads.

The same test runs on GitHub Actions for every change to the extension's files
(`.github/workflows/test.yml`).

`npm run screenshots` runs the same test and also redraws the two pictures in `docs/`. A normal
run writes them to a temp folder, so the clone stays clean.

If headless Chromium won't load the extension on your system, run the test in a visible browser
on a virtual screen: `BC_HEADED=1 xvfb-run -a node tools/browser_test.js`. `BC_HEADED=1` opens a
normal browser window; `xvfb-run` gives it a virtual screen.

## Licence

MIT. See `LICENSE`.
