# Chromatix Tesla fork

Tesla-optimized fork of [Chromatix](https://github.com/chromatix-app/chromatix-app), a web music player for Plex and Jellyfin.

This tree is based on Chromatix **1.0.0** (upstream tag `1.0.0`). Tesla-oriented behaviour is the default everywhere: there is no user-agent sniffing and no `html[data-is-tesla]` flag at runtime.

Official Chromatix: [chromatix.app](https://chromatix.app/)

## What's different from upstream (chromatix-app/chromatix-app)

This fork is maintained for the Tesla in-car browser (split pane, background tabs, Media Session). The changes below are in this tree and are not in [upstream Chromatix](https://github.com/chromatix-app/chromatix-app).

### Start page and in-car UI

- The web app opens on the **login form** (`PageLogin`) instead of the upstream marketing page, so the first screen in the car is a login. The Electron desktop app still uses the shorter landing page with login buttons.
- **Plex login without redirects or popups:** the login page shows only a short 4-character code (enter it on the phone at `plex.tv/link`; the app polls until it is authorised, ~15 min validity, "Neuen Code holen" button) and, below it, Plex e-mail/password with a 2FA code field when Plex asks for it. The old redirect to app.plex.tv is gone from this page; the Jellyfin login stays available via a small link.
- **Staying logged in:** token, service, cached account and Plex client identifier are stored in localStorage plus cookie and IndexedDB copies and repaired on startup. Network errors, timeouts and 5xx while loading the account never log out (retry with backoff, cached account for offline starts); a 401/403 logs out only if a counter-check against plex.tv also fails. Debug lines start with `AUTH `.
- Larger back/forward **nav arrows**: a 24×24 icon inside a 52×48 touch target.
- Compact ControlBar for the Tesla split-browser pane: **52px** play and stop buttons (44px for the other transport buttons), 108px bar height, and a full-width scrubber under the controls. From 1100px wide the bar steps up (60px play and stop buttons).
- Larger sidebar **search field** (16px text, 46px minimum height).
- Album-card **queue and play buttons** are always visible (no hover), 40px hits, with the queue button in the primary colour. The Library section stays expanded (no collapse chevron).
- **AlphabetNav** letter jump bar on artist lists, in a reserved gutter so letters do not overlay cards.

### Playback and Media Session

- Background playback continues when the tab is minimized, including auto-next. Native playback preloads the next track on a standby `<audio>` element and, while the tab is hidden, starts it before the current track ends so the car cannot freeze JavaScript on `ended`.
- A near-silent keep-alive (Web Audio oscillator plus a looping silent `<audio>` element) holds Tesla media focus.
- Pause and seek restore the same position after a stall or a dropped connection. Keep-alive does not auto-resume a track the user paused.
- **Dead zones (e.g. border crossing):** a pause, stall, or fetch/segment error caused by the network is a _network stall_ (`networkStall.ts`), never a pause lock. Playback stays "playing" and resumes at the same position when the connection is back (`online` event or retry backoff 2/4/8/15/30 s, up to 10 minutes; after that it pauses normally). Offline load errors no longer skip through the queue. A manual pause, the Stop button, a Tesla-bar pause, or a Grok pause cancels the auto-resume. Debug lines: `NET stall begin`, `NET retry`, `NET resumed`, `NET give-up`.
- **Seek after a mid-song resume:** pending seek targets land on `loadedmetadata` / dash.js stream init, are cleared on `seeked`, and are retired once playback passes them, so a later recovery cannot jump back. A seek pushes the new position to the Tesla bar at once, is saved immediately, and re-seeds the wall-clock track end. Tesla-bar seek (`seekforward`/`seekbackward`/`seekto`) also works during a normal pause; only Stop and external (Grok/OS) pauses still block it. The live position is also saved on `pagehide` / tab hidden. Debug line: `SEEK native|dash target=…`.
- **Album year in the media bar:** line 2 reads `Artist - Album (Year)` when the release year is known (Plex `parentYear`, Jellyfin `PremiereDate` / `ProductionYear`); without a year there are no brackets.
- **2 second Media Session pause guard** (`playIntentPauseGuardMs`): the car often sends a spurious `pause` within ~30 ms after playback resumes from another source; that pause is ignored.
- **Stop / resume from the Tesla media bar is verified working** in the car: the first tap on the centre square pauses and keeps the card; a second tap resumes. There is no play triangle — that is a Tesla limitation (the silent keep-alive stays playing so the card is not dropped after a stop or a Grok call). Only a duplicate pause event delivered within 200 ms of the same tap is ignored; a deliberate second tap after that is a normal resume (there is no double-tap stop). This toggle applies only when the pause came from the Tesla bar, not from the in-app pause button.
- **Persistent pause lock & external pauses (Grok/OS):** manual pauses, Tesla-bar pauses, external pauses (when the car/Grok pauses `<audio>` outside the 4 s tab-minimize grace window), and exit signals engage a persistent pause lock (`pauseLock.ts`, stored in `localStorage`). While locked, unsolicited Media Session `play`/skip/seek events, direct `<audio> play`/`playing` restarts, `ended`/auto-next, `visibilitychange`/`pageshow`/`focus`/`online` hooks, and keep-alive recovery are suppressed and logged as `PHANTOM PLAY suppressed`.
- **Exit signal (Stop button) & return:** the ControlBar Stop button (also in the fullscreen player) triggers an `EXIT-SIGNAL` hard stop. Normal playback and a normal pause keep the silent keep-alive running; only Stop ends everything. The hard stop: it releases the audio stream, stops the silent keep-alive completely, keeps Media Session metadata with `playbackState = 'paused'`, preserves queue/position/volume/shuffle/repeat (flushed synchronously to `localStorage`), and arms a timed exit lock (default 2 minutes, `?pauseLockMin=2`). During that lock window, vehicle/Bluetooth Media Session events are ignored (in-page Play still works immediately). Once the lock expires, a single tap on the Tesla square or Play button resumes immediately at the saved position — even after a page reload or tab discard (reloaded pages stay paused without auto-play). Known limit: whether Tesla keeps the media card visible without the silent keep-alive running depends on vehicle firmware; if the card disappears, resume via the in-page Play button (all state is preserved).
- Adjacent-album autoplay (default: continue to the older album by release year) and queue-insert of that album.

### Library pages and media card

- **Recently Added** and **Random Albums** sidebar pages (not in upstream). Their list headers are sticky in the same way as the Albums tab (the title block is passed as `ViewList` / `ViewGrid` children).
- The album page reuses cached album info and artwork from `allArtistAlbums` and similar lists (IDs compared with `String()`), so the header can appear immediately with a known thumb. The large header uses the 680px `thumbMd` image, with the 360px thumb as a fallback until that loads.
- Media Session **title is the track title only**; the second line is **Artist - Album** when an album is present (`teslaArtworkFix.ts`). Unicode, including umlauts, is left as-is. Artwork is taken from the track's medium or small thumb. Identical Media Session metadata is not written again (the player and the ControlBar hook both call `teslaSetMetadataFromTrack`; a second write can cancel Tesla's in-flight cover load). A follow-up update without artwork keeps the cover already on the card. A known residual: on some Tesla firmware the cover may still appear only from the second track.

### Debug overlay

The opt-in overlay lives permanently on `main`. It is hidden unless enabled:

- `?debug=1` — show the overlay (remembered in `localStorage`); the header includes the app version
- `?debug=0` or the `×` button — hide it
- The overlay **Images** button (next to LOG / Clear / Mark) shows cover, thumbnail, album-change, and Media Session artwork lines (`MS artwork action=set|skip|preserve`)
- While the overlay is on, the same events (including image load/failure with HTTP status, album changes, and Media Session / playback lines) are batched to `POST /__chromatix-debug-log` and appended on the Tesla host at `~/logs/chromatix-debug.log`. Nothing is sent or written when debug is off
- `?msSilent=0` — pause the silent keep-alive during a held pause (experiment; the card may disappear after a Grok call or a stop)
- `?msHold=0` — tear down keep-alive on pause
- `?msStop=1` — register Media Session `stop` as a session-preserving pause (may change the car's centre icon)
- `?pauseLock=0` — disable the persistent pause lock and external-pause locking (debug/rollback switch; default `1`)
- `?pauseLock=strict` (or `?pauseLockStrict=1`) — keep Media Session play/pause blocked even after the exit lock expires (in-page Play only)
- `?pauseLockMin=2` — timed exit-signal lock duration in minutes (`0`–`60`, default `2`)

### Hosting and branches

- `npm run build:win` produces a CRA-style `build/` tree (`index.html`, `static/{js,css,media}`, `icon/`, `images/`, `asset-manifest.json`) for Tesla static hosting. Do not deploy Vite's raw `assets/` output. Web builds use absolute asset URLs (`/static/...`, `/icon/...`, `"homepage": "/"`) so reloading deep routes like `/artists/123` works; `VITE_ELECTRON=1` keeps relative `./` paths for Electron.
- On the self-hosted nginx server, `index.html` is served with `Cache-Control: no-cache` (the car caches HTML aggressively otherwise) and `/static` assets with a long immutable cache.
- `@vercel/analytics` is mounted only on `*.vercel.app`. On the self-hosted server it is omitted so the car does not load `/_vercel/insights/script.js` (that path falls back to `index.html` and throws `Unexpected token '<'`).
- Upstream updates are merged from tags (see [`UPSTREAM_SYNC.md`](UPSTREAM_SYNC.md)). Snapshot branches `release/<version>` keep the last three versions: `release/1.0.0` (upstream Chromatix 1.0.0, plus Tesla work through the Artist - Album media-card line), `release/0.74.0`, and `release/0.73.0`. Later Media Session pause/resume work is on `main`.

### Known limits

- The Tesla media bar does not show a play triangle while this fork keeps the silent keep-alive playing (required so the card stays after a stop or a Grok call). Resume is the second tap on the stop square.
- Tesla Light Sync does not work with browser audio. That is a vehicle limit, not something this fork can enable.
- This fork does not transliterate umlauts in Media Session text, and it does not use an aggressive artwork re-apply path (tried, did not help, reverted).

Details and a file checklist: [`TESLA_CUSTOMIZATIONS_REAPPLY.md`](TESLA_CUSTOMIZATIONS_REAPPLY.md)  
Merging a new upstream tag: [`UPSTREAM_SYNC.md`](UPSTREAM_SYNC.md)

## Getting started

```bash
npm install
npm start
```

Dev server: Vite on port 4000.

## Tesla build

```bash
npm install
npm run build:win
```

That produces a CRA-style tree under `build/` (`index.html`, `static/{css,js,media}`, `icon/`, `images/`, `asset-manifest.json`). Upload the **entire** `build/` contents to the Tesla host `www` directory. Do not deploy Vite’s raw `assets/` output.

Local preview:

```bash
npx serve -s build -l 4173
```

## Tech stack

Same as upstream Chromatix: Vite 8, React 18, Rematch (Redux), Sass, Radix UI, Tanstack Virtual. Player code lives in `src/js/services/player*.ts`; playback policy is in `src/js/store/models.player.js`.

## License

This is a personal fork of Chromatix for Tesla use. Upstream is open source for transparency, but **not** for redistribution. You may download, modify, and build it for personal use.

If the [upstream repo](https://github.com/chromatix-app/chromatix-app) goes more than 12 months without commits, upstream grants permission to use and distribute the code without limitation from 12 months after that last commit.

Not affiliated with the Chromatix author. For official Chromatix issues and the roadmap, use [Featurebase](https://chromatix.featurebase.app/roadmap) or the [upstream repo](https://github.com/chromatix-app/chromatix-app).

## Support

If you like Chromatix for Tesla, you can leave a few euros here: [Donate via PayPal](https://www.paypal.com/ncp/payment/PLB-DRUQZYE9S9QC)

Chromatix for Tesla is based on [Chromatix](https://github.com/chromatix-app/chromatix-app) by Alex ([@alexb148](https://github.com/alexb148)). If you'd like to support the original project, you can do so [on GitHub Sponsors](https://github.com/sponsors/alexb148) or [on Ko-fi](https://ko-fi.com/chromaticnova).
