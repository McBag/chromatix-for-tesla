# Chromatix Tesla Customizations

**Base version:** Chromatix `1.0.0` from [chromatix-app/chromatix-app](https://github.com/chromatix-app/chromatix-app) tag `1.0.0`  
**Tesla layer rooted on:** tag `0.66.0` + customizations, then merged forward through `0.67.0`, `0.68.0`, `0.70.0`, `0.71.0`, `0.72.0`, `0.73.0`, `0.74.0`, and `1.0.0`  
**Last updated:** 2026-11-23 (Tesla media-bar stop/resume verified in the car)  
**Build system:** Vite 8 + Rolldown (upstream) — **not** CRA  
**Reference tree (older port):** Chromatix Cursor (0.59.0 + Tesla)  
**Routine upgrades:** see **`UPSTREAM_SYNC.md`** (git merge workflow)

This document describes all Tesla customizations applied on top of stock Chromatix. Prefer git merge (`UPSTREAM_SYNC.md`) over full re-apply; use this file when conflicts need intent.

**Fork philosophy:** This tree is a Tesla-optimized Chromatix build. All former Tesla-only behavior (playback keep-alive, MediaSession sync, touch sizing, card controls) is the **default everywhere** — there is **no** `navigator.userAgent` Tesla detection and **no** `html[data-is-tesla]` attribute at runtime. Native playback **preloads the next track** on a standby `<audio>` and, while the tab is hidden, starts it before the current track ends so Tesla does not freeze JS on `ended` (DASH still routed via `player.ts` when needed).

A reader-facing overview of how this fork differs from upstream is in the [README](README.md).

Later additions (December 2026) are summarised in the README: startup fast-boot and SWR caching, boot recovery and auto-reconnect, single-track pre-buffering (1 upcoming track) and unified dual-`<audio>` gapless playback, Media Session / pause-lock hardening, and the optional remote control with 6-digit pairing. When re-applying, keep the new files listed in the checklist below.

**Explicitly not applied (and reverted if tried):**

- Umlaut transliteration for MediaSession (`ä`→`ae`, `ö`→`oe`, …). Tags keep real Unicode; any “missing umlaut” in Tesla was a bad tag, not a display fix.
- Aggressive first-track cover re-apply / preload / delayed `MediaMetadata` rebuilds (did not fix Tesla cover lag; can cancel artwork loads). Keep the simple `teslaSetMetadataFromTrack` path.

---

## What changed vs. older guides

| Topic | 0.59.0 Cursor (CRA) | 0.66.0 this tree (Vite) |
| ------------- | ----------------------------------- | ---------------------------------------------------------------- | --- | ------ |
| Bundler | Create React App | Vite 8 |
| Env vars | `REACT_APP_*` / `process.env` | `VITE_*` / `import.meta.env` |
| Build | `npm run build:win` → CRA `static/` | `npm run build:win` → Vite + **finalize to CRA layout** |
| Output | `build/static/js/main.*.js` | Same layout after finalize: `static/js                           | css | media` |
| Player router | Native only in Cursor fork | `player.ts` routes native + DASH; Tesla keep-alive on **native** |
| Settings home | `SettingsGeneral` playback block | `SettingsPlayback` (0.66 split) |

---

## Tesla hosting (CRA-compatible layout)

Tesla static hosting expects the **Create React App** deploy tree (as on the live host), **not** Vite’s flat `assets/`:

```
build/
  index.html
  asset-manifest.json
  manifest.json
  robots.txt
  sitemap.xml
  icon/
  images/
  static/
    css/     # *.css
    js/      # entry + chunks
    media/   # fonts, gifs, pngs, …
```

### Files

| File                          | Role                                                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `package.json`                | `"homepage": "/"`, script `"build:win": "node lib/build-win.mjs"`                                            |
| `vite.config.ts`              | `base: '/'` (web) or `'./'` with `VITE_ELECTRON=1`; emit into `static/js`, `static/css`, `static/media`      |
| `lib/build-win.mjs`           | Sets `VITE_VERSION` / `VITE_DATE`, runs `vite build`, then finalize                                          |
| `lib/finalize-cra-layout.mjs` | Ensures CRA folder layout, absolute asset paths via `lib/index-html-paths.mjs`, writes `asset-manifest.json` |
| `index.html`                  | Boot spinner (`#app-boot-loader`), absolute `/icon/…`, **no** manifest link (Tesla static hosting)           |

### Build

```powershell
# from the Tesla fork root
npm.cmd install
npm.cmd run build:win
```

### Deploy

Upload the **entire** `build/` folder contents into the Tesla host `www` directory:

- Replace `index.html`, `static/`, `icon/`, `images/`, `asset-manifest.json`, etc.
- Do **not** upload only `assets/` from a raw Vite build.

### Local preview

```powershell
npx serve -s build -l 4173
```

---

## Deep routes on reload

- Problem: with relative asset URLs (`./static/js/...`, `./icon/...`) a reload of `/artists/123` or
  `/albums/123/456` resolved them to `/artists/static/js/...` → white page.
- Fix: web builds use absolute root paths. `vite.config.ts` sets `base: '/'`, `index.html` links
  `/icon/...`, `package.json` has `"homepage": "/"`, and `lib/finalize-cra-layout.mjs` normalizes the
  built `index.html` to `/static/...`, `/icon/...` via `lib/index-html-paths.mjs` (it used to rewrite
  absolute paths back to relative ones).
- Electron (`file://`) keeps relative paths: build with `VITE_ELECTRON=1` (or `ELECTRON=1`).
- `routerBasename` in `src/index.tsx` is unchanged (`/debug` → `/debug`); `/debug/static/...` is served
  by the SPA fallback as HTML, so `/debug/` also needs the absolute `/static/...`.
- Test: `src/js/utils/indexHtmlPaths.test.ts`. Check after a build: `build/index.html` must contain
  `src="/static/js/index.*.js"` and `href="/icon/..."` and no `./static/`.

---

## Performance (initial load, Tesla browser)

Measured 2026-12-17 with `npm run build:win` (bytes raw / gzip -9):

| Loaded up front            | Before                                      | After                         |
| -------------------------- | ------------------------------------------- | ----------------------------- |
| JS (entry + modulepreload) | 2,113,265 / 591,913 (4 files, incl. dashjs) | 1,096,191 / 316,356 (4 files) |
| CSS                        | 205,733 / 28,692                            | 168,798 / 23,623              |

Local Playwright run (login page, 4× CPU throttle, 20 Mbit/s, 60 ms, no cache, no gzip, median of 7): app ready 1,726 → 1,049 ms, script time 458 → 254 ms, bytes until ready 2.52 → 1.37 MB.

- `player.dash.ts`: dash.js is loaded with `import('dashjs')`, prefetched ~4 s after init (idle) or at the first `loadTrack()`; loads/seeks/pause/resume issued before it is ready are queued. Public API and `player.ts` unchanged.
- `BrowserRouteSwitch.jsx`, `Modals.jsx`, `App.jsx` (FullPagePlayer): pages and modals are split via `js/utils/lazyWithPreload.ts` (`Home`, `ArtistArray`, and `ArtistDetail` stay eager so neither the logged-out `/` route nor the core artist browsing flow hits React 19's 300 ms Suspense throttle). All split chunks are fetched in the background ~2.5 s after start (`schedulePreloadLazyComponents`), imports are retried, and an already-loaded chunk renders without a Suspense flash, so navigation keeps working in dead zones. Page-only/modal-only components were removed from the `js/components` barrel and imported directly.
- `App.jsx`: `usePlaybackKeepAlive` / `useTeslaOptimization` run in a memoised sibling (`PlaybackMonitors`), so track / play-state changes no longer re-render the whole app; `AppMain` is memoised.
- Narrow selectors + `memo` in ControlBar, `usePlayerProgress`, Queue, SideBar, ViewGrid; memoised queue / playlist derivations (`useGetQueuedTracks`, `useGetGlobalData`).
- `decoding="async"` on list/grid/queue covers (already `loading="lazy"`); ControlBar / FullPagePlayer covers and MediaSession artwork untouched.
- `useNearTop`: rAF-throttled scroll handler; `useWindowSize`: passive listeners, no state update when the size is unchanged.
- **Logged-in Plex startup fast-path (Tesla LTE):**
  - `authStorage.ts`: `restoreAuthStorage()` checks `localStorage` and cookies synchronously first and returns immediately (`'fast'`) when a valid token is present, mirroring IndexedDB in the background instead of blocking boot on `indexedDB.open` (still awaits IDB when token is evicted from both `localStorage` and cookies).
  - `plexConnectionCache.ts` + `plexTools.js`: persists the last working **HTTPS** connection per `serverId` (`chromatix-plex-last-conn-v1`, plain `http://` is never cached and still only tried after every HTTPS route fails). `getBestConnection` probes a cached direct HTTPS URI immediately at `t = 0 ms` (avoiding the 2 s wait on blackholed private LAN IPs on cellular) with tighter fallback delays (400/600 ms direct, 800 ms cached relay), and supports `skipUris`.
  - `bridge.js` + `models.app.js` + `models.session.js`: Stale-While-Revalidate parallel boot for returning Plex users with a cached account (`optionKeepHomeUsersLoggedIn !== false`). Enters `loggedIn` immediately with the cached account and runs two tracks in parallel: (1) direct `GET /library/sections` (+ speculative landing view `Artists`/`Albums` prefetch) against the cached working HTTPS server URL, falling back to `getBestConnection` / refreshed `plex.tv` server credentials on failure without premature error screens; (2) parallel `plex.tv` revalidation (`getUserInfo`, `getAllUsers`, one-shot deduped `switchUser` → `getAllServers`). A 401/403 from `getUserInfo` still runs the `verifyToken()` counter-check and logs out cleanly on `'invalid'`.
  - `useGetGlobalData.js`: defers non-critical `getAllCollections()` (context menus) by 300 ms so the initial view and sidebar playlists don't compete on boot.
  - `bootTiming.ts`: emits short `BOOT <step> +<ms>ms` lines in the `?debug=1` overlay (no-op when debug is off, no hostnames/tokens).
  - Simulated Tesla LTE benchmark (`bridgeStartup.test.ts`, 150 ms IDB, 400 ms `plex.tv` RTT, 2 s blackholed LAN wait, 250 ms remote Plex RTT, 450 ms artists): UI ready **4,250 → 250 ms** (−4,000 ms), Artists visible **4,700 → 450 ms** (−4,250 ms).
- **ArtistDetail fast load (Tesla LTE):**
  - `ArtistDetail.jsx` + `useGetArtistDetail.js`: renders the Artist header immediately via `findCachedArtist` (full cache from `allArtists`/collections/tags, or lightweight `_isShell` from `searchResults`/`allAlbums`) and shows primary albums as soon as `getAllArtistAlbums` resolves instead of blocking on slow `getAllArtistRelatedAlbums` (`includeRelated=1`) and `getAllArtistAppearanceAlbums` (which merge in progressively without remounting or flickering). Singles/appearances-only artists keep the loader until releases arrive or all sections settle. Track view only waits on `artistTracks`; Grid/List view no longer fetches `getAllArtistTracks` eagerly (Play/Shuffle is enabled as soon as releases appear and loads tracks on demand via `playerLoadArtist`). Sorting and derived lists are memoised with narrow per-artist selectors.
  - `plexTools.js`: adds `excludeFields`/`excludeElements` to `getArtistDetails` and `getAllArtistTracks`, batches missing appearance album metadata into `/library/metadata/{id1,id2,...}` (chunks of 50 with per-album fallback) instead of N+1 requests, and deduplicates/caches the appearance track scan shared with `getAllArtistTracks`.
  - `bridge.js` + `models.app.js`: adds a 60 s SWR freshness window for artist detail fetches (0 network requests on back-navigation `Album → Artist`; background revalidation after 60 s skips Redux writes when unchanged), expands per-artist caches from 5 (FIFO) to 25 (LRU), and speculatively prefetches `getArtistDetails` + `getAllArtistAlbums` during Plex fast-boot on direct `/libraries/:id/artists/:artistId` reloads (including `/slim/`).
  - `artistTiming.ts`: emits short `ARTIST_LOAD <step> id=<id> +<ms>ms` lines in the `?debug=1` overlay (no-op when debug is off, no hostnames/tokens).
- Not changed: server compression. Static files are served without gzip; enabling gzip/brotli for `/static` on the own server would cut the initial JS transfer from ~1.10 MB to ~0.32 MB.
- Tests: `src/js/app/BrowserRouteSwitch.test.ts`, `src/js/pages/ArtistDetail.test.ts`, `src/js/utils/findCachedArtist.test.ts`, `src/js/utils/lazyWithPreload.test.ts`, lazy-loading cases in `src/js/services/player.dash.test.ts`, `src/js/services/plexConnectionCache.test.ts`, `src/js/services/bridgeStartup.test.ts`, fast-path cases in `src/js/services/plexTools.test.ts` and `src/js/services/authStorage.test.ts`.

---

## Background playback vs. stream cleanup (Tesla)

| Event / state                      | Playback                        | Audio unload (`playerUnload` / `src` cleared) |
| ---------------------------------- | ------------------------------- | --------------------------------------------- |
| Tab minimized / `document.hidden`  | **Continues** + auto-next track | **No**                                        |
| `pagehide` / `freeze` while hidden | **Continues** (poll + nudge)    | **No**                                        |
| User Pause                         | Stays paused (no auto-resume)   | **No** — position is snapshotted              |
| Network stall / `online` again     | Resume **same** song + position | **No** (reload same `src` at saved time)      |
| Tab close / navigate away          | Stops                           | **Yes** (`beforeunload` → `playerX.unload()`) |

### Files

| File                                   | Changes                                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/js/services/pauseLock.ts`         | Persistent `userPaused` / pause-lock state (`chromatix_pause_lock_v1`), pause-source tracking (`user`/`media-session`/`external`/`exit`/`init`), timed exit lock (`exitPauseLockMinutes`), `resolveMediaSessionPlayAction`, and `PHANTOM PLAY suppressed` debug logging                                                                                                                                                           |
| `src/js/services/playbackWatchdog.ts`  | Mid-song hang/stall watchdog shared across native & DASH (`buffering`/`silent`/`startup`/`seeking`); soft nudge then `forceReload` at saved position with 4/8/15/25/30 s backoff and 5-attempt cap; `STALL ...` debug logs; never overrides manual/external/Stop pause                                                                                                                                                            |
| `src/js/services/player.native.ts`     | Active + standby `<audio>`, next-track preload, **gapless** A/B handoff (~80 ms visible / ~320 ms hidden — not 2.5 s), track-end polling, `softRecoverFromStall` + non-starving waiting fallback, **dual keep-alive**, MediaSession helpers, long hide re-assert (≤2 min), **saved position** + seek restore + mid-track `ended` ignore, direct `<audio> play`/`playing` pause-lock guard, and external-pause detection (Grok/OS) |
| `src/js/services/player.dash.ts`       | Same saved-position / seek / false-`ended` recovery and pause-lock / external-pause guards as native; `loadTrack(..., durationMs)` from library metadata                                                                                                                                                                                                                                                                          |
| `src/js/services/player.ts`            | Re-exports Tesla + pause-lock helpers from native; routes DASH vs native; passes track `duration`; `recoverToSavedPosition()` on `window.online` (guarded by pause lock)                                                                                                                                                                                                                                                          |
| `src/js/store/store.ts`                | Exports `flushStorePersistence()` for immediate `localStorage` flush on pause/exit/seek/`pagehide`/`beforeunload`/`visibilitychange`                                                                                                                                                                                                                                                                                              |
| `src/js/store/models.player.js`        | `playerAutoNext` / `playerLoadAdjacentAlbum` pause-lock guards, `playerExternalPause`, `_manualPause` persisted across reload, `beforeunload` position snapshot + flush; **persist live progress on pause/stop/seek**; transient `MEDIA_ERR_NETWORK` / `DECODE` retry same track (≤5) instead of skip                                                                                                                             |
| `src/js/hooks/usePlaybackKeepAlive.ts` | Always on; Worker + main interval + cascading timeout when hidden; recovery bursts to 2 min; wall-clock end fallback **does not include pause time**; trusted duration (metadata if element duration collapsed); **no** pause/unload on hide                                                                                                                                                                                      |
| `src/js/hooks/useTeslaOptimization.ts` | MediaSession position/`playbackState` only (does **not** rebuild full metadata on poll)                                                                                                                                                                                                                                                                                                                                           |
| `src/js/hooks/useMediaControls.ts`     | MediaSession handlers; **ignore pause while `document.hidden`**; **hold session on manual/MS pause**; optional `stop`→pause flag; Tesla-bar tap pauses/resumes (200 ms duplicate guard only)                                                                                                                                                                                                                                      |
| `src/js/hooks/usePlayerProgress.ts`    | 250 ms progress interval when tab hidden; seek uses a ref + slider value on mouse/touch up so the target is not a stale React state                                                                                                                                                                                                                                                                                               |
| `src/js/components/RangeSlider/`       | `mouseUp` / `touchEnd` pass the live input value into the seek handler                                                                                                                                                                                                                                                                                                                                                            |
| `src/js/utils/trustedDuration.ts`      | Prefer live `HTMLAudioElement.duration` when complete; fall back to library metadata when the element duration collapsed after pause / a dropped connection                                                                                                                                                                                                                                                                       |
| `src/js/hooks/useMediaMeta.ts`         | Uses `teslaSetMetadataFromTrack`                                                                                                                                                                                                                                                                                                                                                                                                  |
| `src/js/app/App.jsx`                   | Calls `usePlaybackKeepAlive()` + `useTeslaOptimization()`; removes boot loader when `inited`                                                                                                                                                                                                                                                                                                                                      |

### Behavior notes

- **Manual pause:** `sessionModel._manualPause` set on `playerPause`; cleared on play/resume/new track list. KeepAlive does not auto-resume the **track** after user pause. With `mediaSessionPausePolicy.keepMediaSessionOnManualPause` (default on), pause does **not** call `stopAudioKeepAlive`: MediaMetadata stays, `playbackState` is `paused`, and `setPositionState` is kept. The silent keep-alive loop **keeps playing** by default (`keepSilentKeepAlivePlayingOnPause` on): turning it off made Tesla drop the media card after a stop or a Grok interruption. The car still often shows the stop square instead of Play, so a **second Media Session `pause` or `stop`** after a Tesla-bar pause resumes (`MS pause while manual-paused -> resume`). A 200 ms duplicate guard (`mediaSessionDuplicatePauseMs`) ignores the duplicate pause from the router + native path of the same tap; a deliberate later tap is a normal resume. There is no double-tap stop. In-app pause does **not** arm this toggle. The 2 s `playIntentPauseGuardMs` still wins first. `registerMediaSessionStopAsPause` stays off unless testing the icon. Flags live in `mediaSessionPausePolicy.ts`; with `?debug=1` the overlay has toggles, and `?msSilent=0`, `?msHold=0`, `?msStop=1` set them from the URL (storage key `chromatix_debug_ms_policy_v3`). `setManualPause` is idempotent. `playerPause` writes the **live** element position into `playingTrackProgress` (not the 30 s-throttled store value). **Verified in the car (2026-11-23):** the first tap on the Tesla centre square pauses and keeps the card; a second tap resumes. There is no play triangle (Tesla limitation).
- **Persistent pause lock & external pauses (Grok/OS):** `pauseLock.ts` maintains a persistent pause lock (`chromatix_pause_lock_v1` in `localStorage`, default on, `?pauseLock=0` to disable) covering manual UI pauses (`user`), Tesla-bar pauses (`media-session`), external `<audio>` pauses (`external`), exit signals (`exit`), and paused reload state (`init`). When the car or Grok pauses `<audio>` outside the 4 s minimize/track-start grace window (`externalPauseHideGraceMs`), `triggerExternalPause` engages `'external'` instead of running `pauseReassertDelaysMs` and syncs Redux (`playerExternalPause`). While locked, unsolicited Media Session `play`/next/prev/seek events, direct `<audio> play`/`playing` restarts (re-paused immediately and position restored), `ended`/auto-next, `visibilitychange`/`pageshow`/`focus`/`online`, and keep-alive ticks are suppressed and logged (`PHANTOM PLAY suppressed ...`). `teslaSetMetadataFromTrack` respects `isUserPaused()` so metadata refreshes never flip `playbackState` back to `'playing'`.
- **Hard stop / exit signal (Stop button) & return:** only the Stop button next to Play/Pause in `ControlBar` (also in the fullscreen player) hard-stops; the Tesla centre square only pauses/resumes (the former double-tap detection and `?msHardStop` / `HardStop 2×` overlay switch were removed). The silent keep-alive keeps running in normal playback and on a normal pause. `playerStop` snapshots the live position, sets `_manualPause`, flushes `localStorage` immediately via `flushStorePersistence()`, and calls `player.hardStop()`: DASH `reset()`, native `unload({ keepMediaSessionPaused: true })` plus `removeAttribute('src')` + `load()` on both elements, `stopAudioKeepAlive()`, preserving `lastGoodPositionSec` and Media Session metadata with `playbackState = 'paused'`, and arming the timed `'exit'` pause lock (default 2 minutes via `?pauseLockMin=2`). During that lock window all Media Session events are suppressed (in-page Play clears the lock early). Once the exit lock expires, a single tap (`ms-play` or `ms-pause`) triggers `RESUMED-BY-TAP` and reloads the saved track at the saved position unless `?pauseLock=strict` / `?pauseLockStrict=1` is set. Queue, track index, live position, volume/mute, shuffle/repeat and `_manualPause` are flushed on pause, stop, seek-while-paused, `pagehide`, `beforeunload`, and `visibilitychange -> hidden`, so reloading or tab discard restores the exact paused state without auto-play.
- **Pause time is not played time:** `usePlaybackKeepAlive` re-seeds `trackStartRef` on resume from `getPlaybackProgressMs()`. Wall-clock auto-next used to include the pause duration, so a long pause then play near the end skipped to the next song.
- **Saved position / seek:** native + DASH keep `lastGoodPositionSec` + `pendingSeekSec`. `resume` / `canplay` / `window.online` call `recoverToSavedPosition`. If `currentTime` jumps to 0 or a collapsed duration end, the saved point is restored (reload same `src` if the element `ended` or has an error).
- **False `ended`:** ignore `ended` when a mid-track position is far from the trusted duration (buffer death / Tesla stream drop). Immediate `ended` at ~0 still advances so broken files do not stall the queue.
- **Trusted duration:** `resolveTrustedDurationSec` prefers the live element when it looks complete; uses library metadata when the element duration collapsed (buffered length ≈ `currentTime`). Live duration that is only a few seconds longer than metadata is trusted (metadata can be short).
- **Track-end advance:** poll + `ended`; `requestTrackAdvance` latch once per track; callback → `playerAutoNext`. Wall-clock fallback only in the **last 2 s** (a stall at 85% is a network freeze, not the end).
- **Gapless A/B:** next src is preloaded on a standby `<audio>`. The next element `play()`s ~80 ms (visible) / ~320 ms (hidden) before the current one ends, then pointers swap. The old 2.5 s hidden warm-start is gone — it started song N+1 early and, after the latch reset in `loadTrack`, could skip another song. `commitGaplessHandoff` will not fire a second auto-next if Redux already adopted the standby. Keep-alive will not wall-clock-advance in the first 2.5 s after a swap.
- **Network stall (dead zone, `networkStall.ts`):** an app-external `<audio>` pause is a network stall, not an `'external'` pause lock, when the browser is offline, a stall or watchdog recovery is active, the element has `MEDIA_ERR_NETWORK` / `NETWORK_NO_SOURCE`, or the buffer is empty (`readyState <= 2`) within 15 s of `waiting`/`stalled`. 20 s of empty buffer without progress also starts a stall (timer is no longer reset/starved by repeated `waiting`/`stalled` events). An `'external'` lock younger than 5 s is reclassified when the network failure surfaces right after it (`reclassifyRecentExternalPause`); user, Tesla-bar, Stop and older external pauses are never touched. The controller retries on a 2/4/8/15/30 s backoff (soft `play()` first, then a forced reload via `playerNetworkRetry` → `playerLoadIndex({ forceReload })` with a fresh stream/manifest at the live position), immediately on `online`, waits without reloading while `navigator.onLine === false`, and gives up after 10 minutes (normal external pause, Play resumes). `isAudible` also checks `isWatchdogProgressFrozen()` so a frozen `readyState >= 3` element never falsely ends a stall. Any pause / Stop cancels it. Polling never hard-reloads during a stall. `playerError` uses `classifyPlaybackError`: network / offline / stall → stall mode; decode → same-track retry; dash.js and format errors probe the host with a `no-cors` HEAD first and only skip a track when the host is reachable. Keep-alive noise is unchanged.
- **Mid-song hang watchdog (`playbackWatchdog.ts`):** replaces the old unthrottled native `isZombiePlayback` pause/play loop and adds mid-song stall recovery for **both** native `<audio>` and DASH (`dash.js`). Detects when `currentTime` stops advancing while supposed to be playing (`buffering`: 6 s visible / 8 s hidden; `silent` freeze with `readyState >= 3` and no error/stalled event: 8 s / 10 s; `startup`: 10 s / 12 s; stuck `seeking`: 10 s). Attempt #1 performs a conservative soft nudge (`softRecoverFromStall`: intentional `pause()` + `play()` at saved position without dropping Bluetooth focus); attempts #2–#5 escalate to `playerNetworkRetry(positionMs)` (`forceReload: true` at the exact saved stall position) on a 4/8/15/25/30 s backoff, preserving the attempt count across `forceReload` until `currentTime` genuinely advances ≥0.5 s (`STALL recovered`). If offline, hands off directly to `networkStall`; after 5 failed attempts, pauses cleanly (`STALL give-up` → external pause at saved position, no infinite loop). Never acts while manually paused, externally paused, or hard-stopped; any pause/Stop cancels recovery immediately. Logged as `STALL ...` in `?debug=1`. Tests: `playbackWatchdog.test.ts`, `player.stallRecovery.test.ts`.
- **Playback errors:** ignore `MEDIA_ERR_ABORTED` (intentional `src` change). `MEDIA_ERR_NETWORK` / `MEDIA_ERR_DECODE` retry the **same** track at the saved position (≤5), including after pause if the user then resumes. Other errors / exhausted retries still `playerAutoNext` so a truly dead file does not freeze the queue. While `_manualPause` is set, a transient error only flags `playerTrackError` and waits for resume.
- **Seek after mid-song resume:** native applies `pendingSeekSec` on `loadedmetadata` + `canplay`, clears it on `seeked`, and retires it on `timeupdate` once playback passed it (a stale target used to pull a later recovery back). DASH seeks only through dash.js (`trySeek`, guarded by `isReady()`), keeps an un-issued target pending even when it is behind the current time, applies it on `STREAM_INITIALIZED` / `PLAYBACK_METADATA_LOADED` / `canplay`, and `resume` still plays when the seek has to wait. `player.ts` `setProgress` pushes `setPositionState` immediately, bumps `getSeekGeneration()` (re-seeds the wall-clock end in `usePlaybackKeepAlive`), and the store saves the position (`setSeekCallback`). Media Session `seekforward` / `seekbackward` / `seekto` are allowed during `user` / `media-session` / `init` pauses (`isSeekBlockedByPauseLock`) and blocked after Stop and external pauses. `models.player` also saves the live position on `pagehide` / hidden.
- **Seek UI:** `RangeSlider` passes the live input value on mouse/touch up; `usePlayerProgress` keeps a ref so debounce + React state cannot seek to the previous second. `playerProgress` always persists (including while paused).
- **`useTeslaOptimization`:** only `syncHiddenMediaSession` / nudge — **do not** recreate `MediaMetadata` on the poll (cancels cover image loads).
- **MediaSession title format:** plain track title via `formatMediaSessionTitle`. The `artist` field is `Artist - Album` via `formatMediaSessionArtist` when an album is present (real Unicode, no umlaut rewriting). The `album` field is still set separately.

---

## Plex login and staying logged in

- `src/js/components/PageLogin/PageLogin.jsx` renders only `PlexLogin` (`src/js/components/PlexLogin/`): link code (`POST plex.tv/api/v2/pins` with `strong: false`, poll `GET /pins/{id}` every 2.5 s, timeout = `expiresIn`, new-code button) and e-mail/password (`POST plex.tv/api/v2/users/signin`, error 1029 → 2FA field), plus a link to `/login-jellyfin`. No marketing text, downloads or social links. Upstream/Electron still use the app.plex.tv redirect (`plexTools.login`).
- `src/js/services/authStorage.ts`: durable copies of token, service, cached account and client identifier in localStorage, cookie (10 years) and IndexedDB; `restoreAuthStorage()` runs before `bridge.init` checks the login. `getPlexClientId()` keeps `chromatix.app` for installs that already have a token, new installs get a per-install id. Logout clears all copies.
- `plexTools.getUserInfo` no longer deletes the token on errors. `bridge.getUserInfo` (Plex only): network/timeout/5xx → keep token, retry 3/6/12/30/60 s, start with cached account if present; 401/403 → `verifyToken()` against plex.tv, logout only on `invalid`. Jellyfin behaviour unchanged.
- After an upstream merge, re-apply these files and keep the login page minimal.

## Adjacent album autoplay (Tesla-hardened)

### Session defaults (`models.session.js`)

```js
autoPlayPreviousAlbumOnAlbumEnd: true,   // master switch
autoPlayNextAlbumByReleaseYear: false,   // false = older album, true = newer
_adjacentAlbumLoading: false,
_adjacentAlbumPrefetched: false,
_lastQueuedAlbumId: null,
_manualPause: false,
```

### Tesla reliability (why PC worked but car did not)

| Issue                                                       | Fix                                                                |
| ----------------------------------------------------------- | ------------------------------------------------------------------ |
| Prefetch only on last 2 tracks + single `setTimeout(0)`     | Prefetch from remaining ≤4, multi-delay schedule, keep-alive kicks |
| Fallback to **all library albums** when discography missing | Same-artist only; never unfiltered library list                    |
| Failed prefetch marked “done forever”                       | Leave `_adjacentAlbumPrefetched` false so retries continue         |
| Album-end gap drops media focus                             | Hold MediaSession + audio keep-alive; long retry loops             |
| `playerLoadAdjacentAlbum` one-shot network                  | Retries with backoff; full `playerLoadAlbum` last resort           |
| Keep-alive never kicked prefetch                            | `usePlaybackKeepAlive` prefetches near album/queue end             |

Also Tesla-oriented defaults:

```js
menuShowBanners: false,
orderArtistAlbums: 'desc',
controlBarAlbum: true,
```

### Settings UI

- `src/js/components/SettingsPlayback/SettingsPlayback.jsx` — Playback section:
  - “Automatically continue with another album by the same artist.”
  - “Play the next album by release year (disable for previous album).” (disabled when first is off)

### Logic (`models.player.js` → adjacent album)

**Bugs that left the queue empty:**

1. Tracks had **no `artistId`** (only `artistLink`) → discography lookup failed when starting from album grid/detail.
2. Sort used non-existent `album.year` instead of **`releaseDate`** (YYYY…).
3. Fallback used `allAlbums[libraryId]` but `allAlbums` is a **flat array**.
4. End-of-album path called `playerLoadAlbum` (replace) instead of **queue insert**.

**Fix:**

1. Sort artist albums **always ascending by release year** (`releaseDate` / `year`), then title.
2. Coerce album IDs with `String(...)` (Plex/Jellyfin mix string/number).
3. `step = autoPlayNextAlbumByReleaseYear ? +1 : -1`
   - `false` (default): **previous / older** album
   - `true`: **next / newer** album
4. Resolve artist via `track.artistId`, `artistLink`, album library row, or session.
5. `prefetchAdjacentAlbum` loads the adjacent album **into the queue** while the current one plays.
6. On album end, `playerLoadAdjacentAlbum` queues (if needed) then `playerNext` — Queue UI shows the tracks.
7. Plex/Jellyfin track transpose sets **`artistId`** (album artist) for discography.

### Queue

- `addAlbumToQueue({ albumId })` inserts tracks **after the current album block** in the queue.
- Adjacent autoplay uses the same insert path (not a full queue replace).

---

## MediaSession artwork / title

### Files

- `src/js/utils/teslaArtworkFix.ts` — `teslaSetMetadataFromTrack`, `formatMediaSessionTitle`, `formatMediaSessionArtist`
- `src/js/hooks/useMediaMeta.ts`
- ControlBar builds `artwork[]` from `thumbMd` else `thumbSm`

### Tesla player lines

| Line | Field    | Value                                                                                      |
| ---- | -------- | ------------------------------------------------------------------------------------------ |
| 1    | `title`  | Track title (`formatMediaSessionTitle`)                                                    |
| 2    | `artist` | `Artist - Album (Year)` (`formatMediaSessionArtist`); no brackets when the year is unknown |

The year comes from `resolveMediaSessionYear` (`albumYear` / `parentYear` / `releaseDate` / `year`; Plex tracks carry `parentYear` as `releaseDate`, Jellyfin `PremiereDate` or `ProductionYear`). The `album` field is `Album (Year)`. `ControlBar` passes `releaseDate` into `useMediaMeta` so both metadata writers build identical metadata and the same-metadata guard still skips re-sends.

Metadata is set on track load (`teslaSetMetadataFromTrack` in `playerLoadTrackList` / `playerLoadIndex`) and via `useMediaMeta`. Unicode is kept as-is. The `album` field remains set even though Tesla line 2 already includes the album name. A second call with the same title, artist, album, and artwork URLs does not assign a new `MediaMetadata` (Tesla can cancel an in-flight cover load on album change). If a later update has no artwork, the existing cover is kept. With `?debug=1`, each update is logged as `MS artwork action=set|skip|preserve` (tokens redacted).

**Known residual:** Tesla system UI may still show cover only from the second track on some firmware builds. An experimental multi-reapply/preload path was tried and **reverted** (did not help).

---

## ControlBar layout

### Files

- `src/js/components/ControlBar/ControlBar.jsx` + `.module.scss`
- `src/js/components/SettingsControls/SettingsControls.jsx` — Album toggle (`controlBarAlbum`)
- `src/css/base/_wrap.scss` — `--control-bar-height` + slimmer sidebar below 1100px
- `src/css/base/_reset.scss` — `button { min-width: 0 }` so Tesla UA styles cannot stretch icon buttons into ovals

### Layout (Tesla split-browser first)

Tesla’s browser sits in the **right half** of the 15.4″ screen (~900–1100×700 CSS px). The previous 3 equal columns put transport **and** the scrubber in the left column, so the 5 large buttons overflowed and the play button became an oval.

| Area        | Content                                                         |
| ----------- | --------------------------------------------------------------- |
| Transport   | Shuffle / prev / play-pause / stop / next / repeat (auto width) |
| Now playing | Cover, title, artist, **album** (if enabled), favourite, rating |
| Secondary   | Full page, queue, volume                                        |
| Scrubber    | Full-width row under the three columns                          |

### Sizing

| Viewport        | Play / Stop | Other buttons | Bar height | Sidebar |
| --------------- | ----------- | ------------- | ---------- | ------- |
| default / Tesla | 52          | 44            | 108        | 168–180 |
| ≥ 1100px        | 60          | 48            | 120        | 200     |
| ≥ 1280px        | 60          | 48            | 120        | 220     |

Buttons are locked with `flex: 0 0 auto`, `min/max-width/height`, `aspect-ratio: 1`, `appearance: none` (same trick as album-card play buttons).

Stop uses the outline icon `StopIcon` (`icons/general-compressed/stop.svg`, rounded square, `<Icon … cover stroke />`) so it matches shuffle / prev / next / repeat; the 52 / 60 px hit area stays.

Play/Pause in `PrimaryControls` (shared by `ControlBar` and `FullPagePlayer`) always renders `PlayFilledIcon` or `PauseFilledIcon` directly from `playerPlaying` — never swapping the Pause icon for a loading spinner on `playerLoading` (which could stick on mobile/Tesla browsers after standby adoption, seeks, or empty-`src` resets). `models.player.js` / `player.native.ts` / `player.dash.ts` also keep `playerLoading` reset on `playing`, standby swap, pause, stop, unload, and resume. Tests: `ControlBar.test.ts`, `models.player.test.ts`.

AlphabetNav sits in a reserved 36px gutter so letters no longer overlay artist cards.

Hooks: `useMediaControls` + `useMediaMeta`.

---

## Album cards / TitleHeading / Queue

### Files

- `src/js/components/ViewGrid/ViewGrid.jsx` + `.module.scss`
- `src/js/components/TitleHeading/TitleHeading.jsx` + `.module.scss`
- `src/js/pages/AlbumDetail.jsx`

### Behavior

- Album detail **Queue** → `addAlbumToQueue`. The header resolves album info from `allAlbums` plus cached artist/library lists (`findCachedAlbum`, IDs via `String()`), so a known cover is shown immediately while `getAlbumDetails` loads in the background. The large header uses `thumbMd` (680) with `thumbSm` (360) as a fallback placeholder.
- Album cards: queue control top-right; play/pause bottom-right; controls visible **without hover**
- Queue button background: `var(--color-primary-bg)` (0.66 token; was `primary-background` in older CRA)
- Card buttons: **40 px**; icons **16 px**; no hover scale inflate
- Artist / album link fallbacks when `link` missing

---

## AlphabetNav + artist navigation

### Files

- `src/js/components/AlphabetNav/` (new)
- `src/js/utils/sortList.ts` — `getAlphabetLetter`, `findAlphabetEntryIndex` (diacritics → base letter for buckets only, e.g. `Ü`→`U`)
- `src/js/pages/ArtistArray.jsx` — renders `AlphabetNav` at fragment level
- `src/js/components/ViewGrid/ViewGrid.jsx` / `ViewList.jsx` — `chromatix-scroll-to-index`, `data-entry-index`
- `src/js/services/bridge.js` — per-artist running flags `{ 'libraryId-artistId': true }` so concurrent artist fetches do not block each other; `getAllArtistAlbums` / `getAllArtistTracks` return Promises

### AlphabetNav UI

- Fixed near right edge (`right: 16px`), shifts left when queue open
- Letters: compact boxes; missing letters disabled
- Dispatches `chromatix-scroll-to-index` with `{ detail: { index } }`

---

## Custom library pages

| Route                                  | Page                                           | Sidebar          |
| -------------------------------------- | ---------------------------------------------- | ---------------- |
| `/libraries/:libraryId/recently-added` | `RecentlyAdded.jsx` (albums by `addedAt` desc) | ClockRewind icon |
| `/libraries/:libraryId/random-albums`  | `RandomAlbums.jsx` (shuffled grid)             | Disc icon        |

These pages do not exist upstream. Pass the page title (`TitleHeading` + `ActionWrap`) as `ViewList` / `ViewGrid` children, the same way `AlbumArray` does. The stock list header is `position: sticky; top: 90px` to sit under the sticky title; if the title is rendered outside the scroller, the header overlaps rows about 90px down.

Files: `src/js/_config/routes.ts`, `src/js/components/SideBar/SideBar.jsx`, `src/js/components/index.js` (exports `AlphabetNav`).

### Sidebar UX (Tesla touch)

- **Library** section is always expanded (no collapse toggle / chevron).
- Larger history arrows (`.nav` / `.prev` / `.next`) and search field (16px text, ~46px height) in `SideBar.module.scss`.

---

## Bridge artist API concurrency

As of upstream **0.67.0**, stock `bridge.js` already uses **`runFetch` / `getRunningFetch`** (shared in-flight Promises per key). That supersedes the older Tesla per-key boolean maps.

On merge conflicts in `bridge.js`: **take upstream**, keep Tesla player/store code that `await`s bridge calls (it re-reads Redux after the promise settles).

---

## New / heavily forked source files (checklist)

| Path                                                                   | Purpose                                                   |
| ---------------------------------------------------------------------- | --------------------------------------------------------- |
| `src/js/utils/teslaArtworkFix.ts`                                      | MediaSession title/artist + artwork helper                |
| `src/js/utils/trustedDuration.ts`                                      | Live vs metadata duration for track-end                   |
| `src/js/services/networkStall.ts`                                      | Dead-zone stall detection + resume backoff                |
| `src/js/services/playbackWatchdog.ts`                                  | Mid-song hang watchdog + backoff recovery (native+DASH)   |
| `src/js/services/authStorage.ts`                                       | Durable login copies (localStorage/cookie/IndexedDB)      |
| `src/js/services/plexConnectionCache.ts`                               | Cached last working HTTPS Plex server connection          |
| `src/js/debug/bootTiming.ts`                                           | `BOOT ... +ms` startup timing logs in `?debug=1`          |
| `src/js/components/PlexLogin/*`                                        | Plex link-code + e-mail/password login                    |
| `src/js/hooks/usePlaybackKeepAlive.ts`                                 | Background multi-song keep-alive                          |
| `src/js/hooks/useTeslaOptimization.ts`                                 | MediaSession position poll                                |
| `src/js/hooks/useMediaControls.ts`                                     | MediaSession actions (ignore hidden pause)                |
| `src/js/debug/audioDebug.ts`, `debugLog.ts`                            | Opt-in overlay + debug-only remote log                    |
| `src/js/components/AlphabetNav/*`                                      | Letter jump bar                                           |
| `src/js/pages/RecentlyAdded.jsx`                                       | Sidebar page                                              |
| `src/js/pages/RandomAlbums.jsx`                                        | Sidebar page                                              |
| `lib/build-win.mjs`                                                    | Windows Vite build                                        |
| `lib/finalize-cra-layout.mjs`                                          | CRA deploy layout for Tesla static hosting                |
| `src/js/services/trackPrebuffer.ts`                                    | Pre-buffer (fixed to 1 upcoming track, ~150 MB budget)    |
| `src/js/services/player.gapless.ts`                                    | Dual-`<audio>` gapless timing & handoff controller        |
| `src/js/services/remoteControl.ts`, `src/js/hooks/useRemoteControl.ts` | Opt-in remote control client + polling hook               |
| `server/chromatix-remote.php`                                          | Opt-in token-protected remote control endpoint (template) |

### Patched stock files (high level)

- `src/js/services/player.native.ts`, `player.dash.ts`, `player.ts`, `mediaSessionPausePolicy.ts`, `mediaSessionPauseAction.ts`
- `src/js/store/models.player.js`, `models.session.js`
- `src/js/app/App.jsx`
- `src/js/hooks/index.js`, `useMediaMeta.ts`, `usePlayerProgress.ts`, `usePlaybackKeepAlive.ts`
- `src/js/utils/index.ts`, `sortList.ts`, `trustedDuration.ts`
- `src/js/components/ControlBar/*`, `RangeSlider/*`, `ViewGrid/*`, `ViewList/*`, `TitleHeading/*`, `SideBar/*`, `SettingsPlayback/*`, `SettingsControls/*`
- `src/js/pages/AlbumDetail.jsx`, `ArtistArray.jsx`
- `src/js/_config/routes.ts`
- `src/js/services/bridge.js`
- `vite.config.ts`, `index.html`, `package.json`

---

## Reapply workflow (after a new upstream tag)

**Preferred:** `git fetch upstream --tags` → `git merge <tag>` → resolve → `npm.cmd run build:win` (details in `UPSTREAM_SYNC.md`).

**Fallback** (only if history is unusable):

1. Download the new tag from GitHub into a clean folder.
2. Keep a copy of this `TESLA_CUSTOMIZATIONS_REAPPLY.md`.
3. Re-apply sections above file-by-file (diff against this tree or Chromatix Cursor for intent).
4. Ensure Vite `base: '/'` + CRA layout finalize still produce `static/{css,js,media}` + `asset-manifest.json`,
   and that `build/index.html` references `/static/...` and `/icon/...` (absolute, see "Deep routes on reload").
5. Build: `npm.cmd run build:win`
6. Deploy full `build/` contents to the Tesla host `www`.

### Not ported from experimental 0.61 dock work

- `useTeslaDockMode`, PiP, Web Audio media routing beyond the silent keep-alive oscillator
- Vite chunk-splitting beyond existing radix manual chunk
- UA-based Tesla detection

### Ported / maintained

- Bridge per-artist running-flag maps + awaitable artist albums
- ControlBar left/center/right layout + album line + sizing
- AlphabetNav + scroll-to-index
- Background playback without unload on minimize
- Pause/resume + seek restore the same position after a dropped connection
- Adjacent-album autoplay with corrected year ordering
- CRA-compatible deploy layout for Tesla static hosting

---

## Verification checklist

- [ ] `npm.cmd run build:win` succeeds
- [ ] `build/` has `static/css`, `static/js`, `static/media`, `asset-manifest.json`, `icon/`, `images/` (no flat `assets/` only)
- [ ] App loads from deployed `index.html` (boot spinner removed after init)
- [ ] Reload on a deep route (`/artists/123`, `/albums/123/456`) loads the app; `index.html` uses `/static/...`, `/icon/...`
- [ ] Play → Pause stays paused (no auto-resume from KeepAlive)
- [ ] Pause mid-track → wait → resume: **same song, same position** (does not skip)
- [ ] Pause near the end after a long wait → resume: remaining seconds play (no immediate next)
- [ ] Seek while paused or playing lands on the slider position
- [ ] Drop the connection mid-track, then restore it: continues at the **same** point (no skip / no restart at 0)
- [ ] **Minimized tab:** current track keeps playing
- [ ] **Minimized tab near track end:** next track starts automatically
- [ ] **Minimized tab 3+ tracks:** no silent stall after track 2→3 auto-next
- [ ] **Tab close / `beforeunload`:** streams unload
- [ ] Album card Queue + Play visible without hover; queue button blue
- [ ] Album detail Queue adds album after current album in queue
- [ ] Settings → Playback shows adjacent-album checkboxes
- [ ] Album end continues to **older** album by default; with “by release year” → **newer**
- [ ] Sidebar: Recently Added + Random Albums
- [ ] ControlBar: controls left, cover+meta center (incl. album), no section overlap
- [ ] Artist list: AlphabetNav scrolls to letter (grid + list)
- [ ] MediaSession title uses real umlauts (no ae/oe rewrite)
- [ ] Deploy tree matches existing Tesla host layout in FileZilla
- [ ] Interrupted by another source (radio/phone) → resume: keeps playing, no Play/Pause flicker (`playIntentPauseGuardMs` in `useMediaControls.ts`, `msSincePlayIntent()` in `player.ts`)
- [ ] Tesla media card centre button: first tap pauses (card stays, silent keep-alive keeps playing), second tap (more than ~200 ms later) resumes (`MS pause while manual-paused -> resume`). In-app pause then bar-tap does not resume. Debug: `MS pause hold … silentPlaying=1`, no `AC close()`. Overlay / `?msSilent=0` only as an experiment (card may disappear after Grok or stop). **Verified in the car on 2026-11-23** (re-check after upstream merges).
- [ ] ControlBar Stop button (also in the fullscreen player): playback stops hard (`EXIT-SIGNAL` in the debug log, queue/position/metadata kept, `playbackState = 'paused'`, exit lock armed); in-app Play then reloads the same song at the saved position and ends the exit lock early. A second tap on the Tesla centre square never stops.
- [ ] Debug overlay hidden by default; `?debug=1` shows `Chromatix DEBUG <version>`, `?debug=0` / `×` hides it (`src/js/debug/audioDebug.ts`). **Images** filters the list to cover/thumbnail/album lines. With debug on, events are also appended to `~/logs/chromatix-debug.log` via `POST /__chromatix-debug-log` (off otherwise). JS errors include filename, line and column.
