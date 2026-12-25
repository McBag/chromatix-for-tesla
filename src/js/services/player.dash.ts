// ======================================================================
// IMPORTS
// ======================================================================

import type * as dashjs from 'dashjs';
import type { PlayerInitParams } from 'types/player';
import { endedAtDecodedDuration, resolveTrustedDurationSec } from 'js/utils/trustedDuration';
import { dlog } from 'js/debug/audioDebug';
import { mediaSessionPausePolicy } from './mediaSessionPausePolicy';
import {
  beginNetworkStall,
  endNetworkStall,
  isBrowserOffline,
  isNetworkInducedPause,
  isNetworkStallActive,
} from './networkStall';
import { logSuppressedPhantomPlay } from './pauseLock';
import {
  isWatchdogRecovering,
  noteWatchdogBufferingEvent,
  noteWatchdogPlaybackStart,
  noteWatchdogProgressSample,
  noteWatchdogSeek,
  resetWatchdog,
} from './playbackWatchdog';
import { setMediaSessionPlaybackState } from './mediaSessionState';
import { isInMinimizePauseGrace, isManualPause, triggerExternalPause } from './player.native';

// ======================================================================
// STATE
// ======================================================================

type DashModule = typeof import('dashjs');

interface PendingDashLoad {
  dashSrc: string;
  progress: number;
  play: boolean;
  durationMs: number;
}

let audioElement: HTMLAudioElement | null = null;
let mediaPlayer: dashjs.MediaPlayerClass | null = null;
let onErrorCallback: PlayerInitParams['onError'] | null = null;
let dashLoadPromise: Promise<DashModule | null> | null = null;
let pendingLoad: PendingDashLoad | null = null;
// False until init() completes — guards all methods that require MediaSource.
let supported = false;
// True from unload() or loadTrack() until loadstart fires for the new source.
// Suppresses spurious error events that fire during source transitions.
let isResetting = false;
// True before the first loadTrack() and after any reset() from unload().
// initialize() must be called (not attachSource()) when this flag is set.
let needsReinit = true;
let lastGoodPositionSec = 0;
let expectedDurationSec = 0;
let pendingSeekSec: number | null = null;
// True once dash.js accepted the pending seek (or it was the load start time). Only an
// accepted seek may be retired because playback moved past it; a seek that never reached
// dash.js must still be applied (scrubbing back right after a mid-song resume).
let pendingSeekIssued = false;
let progressHasMoved = false;
let intentionalPauseAt = 0;
let lastWaitingAt = 0;
let hiddenBurstTimerIds: number[] = [];

const clearHiddenBurstTimers = (): void => {
  if (hiddenBurstTimerIds.length > 0) {
    hiddenBurstTimerIds.forEach((id) => window.clearTimeout(id));
    hiddenBurstTimerIds = [];
  }
};

// ======================================================================
// INITIALISE
// ======================================================================

export const init = ({
  volumeLevel,
  volumeMuted,
  onLoadStart,
  onCanPlay,
  onEnded,
  onError,
}: PlayerInitParams): void => {
  if (!window.MediaSource) {
    console.warn('%c--- .dash - MediaSource API not available; DASH playback disabled ---', 'color:#2f67d0');
    return;
  }

  if (audioElement) return; // Already initialised

  supported = true;
  onErrorCallback = onError;
  console.log('%c--- .dash - init ---', 'color:#2f67d0');

  audioElement = document.createElement('audio');
  audioElement.volume = volumeMuted ? 0 : volumeLevel / 100;
  audioElement.addEventListener('loadstart', () => {
    // New source is loading — clear the flag so subsequent errors are real.
    isResetting = false;
    onLoadStart();
  });
  audioElement.addEventListener('canplay', () => {
    applyPendingSeek();
    onCanPlay();
  });
  audioElement.addEventListener('timeupdate', () => {
    snapshotElementPosition();
    if (!isManualPause() && audioElement) {
      const ct = Number.isFinite(audioElement.currentTime) ? audioElement.currentTime : 0;
      noteWatchdogProgressSample(ct, 'dash');
    }
  });
  const suppressDashPhantomPlay = (source: 'dash-play' | 'dash-playing'): void => {
    const element = audioElement;
    if (!element) return;
    const beforeTime = Number.isFinite(element.currentTime) ? element.currentTime : 0;
    logSuppressedPhantomPlay(source, `pos=${beforeTime.toFixed(1)}s saved=${lastGoodPositionSec.toFixed(1)}s`);
    intentionalPauseAt = Date.now();
    try {
      mediaPlayer?.pause();
    } catch {
      // ignore
    }
    try {
      element.pause();
    } catch {
      // ignore
    }
    if (lastGoodPositionSec > 0 && Math.abs(beforeTime - lastGoodPositionSec) > 0.4) {
      try {
        mediaPlayer?.seek(lastGoodPositionSec);
        element.currentTime = lastGoodPositionSec;
      } catch {
        pendingSeekSec = lastGoodPositionSec;
        pendingSeekIssued = false;
      }
    }
    if ('mediaSession' in navigator) {
      setMediaSessionPlaybackState('paused');
    }
  };
  audioElement.addEventListener('play', () => {
    if (isManualPause() && mediaSessionPausePolicy.pauseLockEnabled) {
      suppressDashPhantomPlay('dash-play');
    }
  });
  audioElement.addEventListener('playing', () => {
    if (isManualPause()) {
      if (mediaSessionPausePolicy.pauseLockEnabled) suppressDashPhantomPlay('dash-playing');
      return;
    }
    endNetworkStall('dash-playing');
    onCanPlay();
  });
  const markWaiting = (eventType: 'waiting' | 'stalled'): void => {
    lastWaitingAt = Date.now();
    if (isManualPause() || isResetting || needsReinit) return;
    snapshotElementPosition();
    noteWatchdogBufferingEvent(eventType, lastGoodPositionSec);
    if (isBrowserOffline()) {
      beginNetworkStall('offline', lastGoodPositionSec);
    }
  };
  audioElement.addEventListener('waiting', () => markWaiting('waiting'));
  audioElement.addEventListener('stalled', () => markWaiting('stalled'));
  audioElement.addEventListener('pause', () => {
    if (isResetting || needsReinit || isElementAtTrackEnd()) return;
    if (intentionalPauseAt > 0) {
      const elapsed = Date.now() - intentionalPauseAt;
      intentionalPauseAt = 0;
      if (elapsed < 1000) return;
    }
    if (isManualPause()) return;
    const el = audioElement;
    if (
      el &&
      isNetworkInducedPause({
        offline: isBrowserOffline(),
        stallActive: isNetworkStallActive() || isWatchdogRecovering(),
        mediaErrorCode: el.error?.code ?? null,
        networkState: 0,
        readyState: el.readyState,
        msSinceWaiting: lastWaitingAt ? Date.now() - lastWaitingAt : Infinity,
      })
    ) {
      snapshotElementPosition();
      dlog(
        `NET dash pause treated as network stall readyState=${el.readyState} pos=${lastGoodPositionSec.toFixed(1)}s`
      );
      beginNetworkStall('pause-while-buffering', lastGoodPositionSec);
      return;
    }
    if (mediaSessionPausePolicy.pauseLockEnabled && !isInMinimizePauseGrace()) {
      snapshotElementPosition();
      triggerExternalPause('dash audio element paused outside app');
    }
  });
  audioElement.addEventListener('ended', () => {
    const element = audioElement;
    if (!element) return;
    if (isManualPause()) {
      logSuppressedPhantomPlay('dash-ended', `pos=${lastGoodPositionSec.toFixed(1)}s`);
      return;
    }
    if (
      endedAtDecodedDuration({
        ended: true,
        elementDurationSec: element.duration,
        positionSec: Number.isFinite(element.currentTime) ? element.currentTime : lastGoodPositionSec,
        expectedDurationSec,
        lastGoodPositionSec,
      })
    ) {
      onEnded();
      return;
    }
    if (lastGoodPositionSec >= 1.5) {
      const trusted = resolveTrustedDurationSec(element.duration || 0, expectedDurationSec);
      const pos = element.currentTime || lastGoodPositionSec;
      if (trusted <= 0 || pos < trusted - 1.5) {
        recoverToSavedPosition(!isManualPause());
        return;
      }
    }
    onEnded();
  });
  audioElement.addEventListener('error', (event: Event) => {
    if (isResetting) return;
    // Suppress MEDIA_ERR_SRC_NOT_SUPPORTED (code 4) when src is empty — this is
    // a dash.js artifact. Real DASH failures come through the dash.js ERROR event.
    const el = audioElement!;
    if (el.error?.code === 4 /* MEDIA_ERR_SRC_NOT_SUPPORTED */ && !el.src) return;
    onError({ event, playerElement: el });
  });

  // dash.js is not part of the initial bundle. It is fetched once the app is idle
  // (so it is ready before the first transcoded track, also before a dead zone),
  // or immediately by the first loadTrack() if that comes earlier.
  scheduleDashPrefetch();
};

const DASH_PREFETCH_DELAY_MS = 4000;

const scheduleDashPrefetch = (): void => {
  if (typeof window === 'undefined') return;
  const run = (): void => ensureDashLoaded();
  window.setTimeout(() => {
    if (typeof window.requestIdleCallback === 'function') {
      window.requestIdleCallback(run, { timeout: 4000 });
    } else {
      run();
    }
  }, DASH_PREFETCH_DELAY_MS);
};

const setupMediaPlayer = (dashjs: DashModule): void => {
  if (mediaPlayer) return;
  const player = dashjs.MediaPlayer().create();
  player.updateSettings({
    debug: {
      logLevel: dashjs.Debug.LOG_LEVEL_NONE as dashjs.LogLevel,
    },
  });
  player.on(dashjs.MediaPlayer.events.ERROR, (e: dashjs.ErrorEvent) => {
    console.error('%c--- .dash - dash.js error ---', 'color:#f00', e);
    // Caption errors are non-fatal for audio playback — ignore them.
    if (e.error === 'cc') return;
    // Suppress errors during source transitions (same guard as the audio element error handler).
    if (isResetting) return;
    // Forward to the shared error handler so the user gets a toast notification
    // and playback auto-advances to the next track, consistent with native player errors.
    if (onErrorCallback && audioElement) {
      onErrorCallback({ event: e as unknown as Event, playerElement: audioElement });
    }
  });
  // A seek requested before the stream was ready (resume mid-song, scrub right after
  // reload) is applied as soon as dash.js can seek.
  player.on(dashjs.MediaPlayer.events.STREAM_INITIALIZED, () => applyPendingSeek());
  player.on(dashjs.MediaPlayer.events.PLAYBACK_METADATA_LOADED, () => applyPendingSeek());
  mediaPlayer = player;
};

const ensureDashLoaded = (): void => {
  if (mediaPlayer || dashLoadPromise || !supported || !audioElement) return;

  dashLoadPromise = import('dashjs')
    .then((dashjs) => {
      if (!supported || !audioElement) return dashjs;
      setupMediaPlayer(dashjs);
      if (pendingLoad) {
        const nextLoad = pendingLoad;
        pendingLoad = null;
        if (pendingSeekSec != null) {
          nextLoad.progress = pendingSeekSec * 1000;
          pendingSeekIssued = true;
        }
        applyLoadTrack(nextLoad);
      }
      return dashjs;
    })
    .catch((error) => {
      dashLoadPromise = null;
      const hadPendingLoad = pendingLoad !== null;
      pendingLoad = null;
      isResetting = false;
      console.error('%c--- .dash - failed to load dash.js ---', 'color:#f00', error);
      if (hadPendingLoad && onErrorCallback && audioElement) {
        onErrorCallback({ event: error as unknown as Event, playerElement: audioElement });
      }
      return null;
    });
};

// ======================================================================
// UNLOAD
// ======================================================================

export const unload = (): void => {
  clearHiddenBurstTimers();
  if (!audioElement || !supported) return;
  if (pendingLoad) {
    pendingLoad = null;
    isResetting = true;
    lastGoodPositionSec = 0;
    expectedDurationSec = 0;
    pendingSeekSec = null;
    pendingSeekIssued = false;
    progressHasMoved = false;
  }
  if (!mediaPlayer) return;
  // Calling reset() before initialize() throws "MediaPlayer not initialized!" — skip if idle.
  if (needsReinit) return;
  // reset() stops all network activity and detaches the audio element.
  // Do NOT call initialize() here — it fires a spurious loadstart that would
  // set playerTrackLoaded=true for a non-existent track.
  console.log('%c--- .dash - unload ---', 'color:#2f67d0');
  isResetting = true;
  mediaPlayer.reset();
  needsReinit = true;
  lastGoodPositionSec = 0;
  expectedDurationSec = 0;
  pendingSeekSec = null;
  pendingSeekIssued = false;
  progressHasMoved = false;
};

// ======================================================================
// LOAD TRACK
// ======================================================================

const applyLoadTrack = ({ dashSrc, progress, play }: PendingDashLoad): void => {
  if (!mediaPlayer || !audioElement || !supported) return;

  const startTime = progress > 0 ? progress / 1000 : undefined;

  isResetting = true;

  console.log('%c--- .dash - loadTrack ---', 'color:#2f67d0');

  if (needsReinit) {
    // First load (or after reset) — initialize() re-attaches the audio element.
    mediaPlayer.initialize(audioElement, dashSrc, false, startTime);
    needsReinit = false;
  } else {
    // Subsequent loads — attachSource() is safer than reset()+initialize() in the
    // same call stack, which can silently fail in dash.js 5.x.
    mediaPlayer.attachSource(dashSrc, startTime);
  }

  // Call play() synchronously — dash.js's autoPlay invokes it after async manifest
  // fetch, by which point the browser's user-gesture context may have expired.
  if (play) {
    intentionalPauseAt = 0;
    audioElement.play().catch((_e) => null);
  }
  // isResetting cleared when loadstart fires
};

export const loadTrack = (
  dashSrc: string,
  progress: number = 0,
  play: boolean = true,
  durationMs: number = 0,
  opts?: { forceReload?: boolean }
): void => {
  if (!audioElement || !supported) return;

  const forceReload = Boolean(opts?.forceReload);
  expectedDurationSec = durationMs > 0 ? durationMs / 1000 : 0;
  lastGoodPositionSec = progress > 0 ? progress / 1000 : 0;
  pendingSeekSec = progress > 0 ? progress / 1000 : null;
  pendingSeekIssued = true;
  progressHasMoved = false;
  lastWaitingAt = 0;

  if (play) {
    noteWatchdogPlaybackStart(lastGoodPositionSec, { isRecoveryReload: forceReload });
  } else {
    resetWatchdog('load-paused');
  }

  if (mediaPlayer) {
    pendingLoad = null;
    applyLoadTrack({ dashSrc, progress, play, durationMs });
    return;
  }

  // dash.js chunk is not ready yet — queue the load and fetch the module.
  // play() is issued by applyLoadTrack() once the source is attached.
  isResetting = true;
  pendingLoad = { dashSrc, progress, play, durationMs };
  if (play) intentionalPauseAt = 0;
  ensureDashLoaded();
};

// ======================================================================
// PLAYBACK CONTROLS
// ======================================================================

export const pause = (): void => {
  clearHiddenBurstTimers();
  snapshotElementPosition();
  intentionalPauseAt = Date.now();
  if (pendingLoad) {
    pendingLoad.play = false;
  }
  if (mediaPlayer && supported) {
    mediaPlayer.pause();
  }
  if ('mediaSession' in navigator) {
    setMediaSessionPlaybackState('paused');
  }
};

export const resume = (): void => {
  intentionalPauseAt = 0;
  noteWatchdogPlaybackStart(getCurrentProgress());
  if (!mediaPlayer && pendingLoad && supported) {
    pendingLoad.play = true;
    return;
  }
  recoverToSavedPosition(true);
};

export const restart = (): void => {
  intentionalPauseAt = 0;
  lastGoodPositionSec = 0;
  pendingSeekSec = null;
  pendingSeekIssued = false;
  noteWatchdogPlaybackStart(0);
  if (!mediaPlayer && pendingLoad && supported) {
    pendingLoad.progress = 0;
    pendingLoad.play = true;
    return;
  }
  if (mediaPlayer && supported) {
    mediaPlayer.seek(0);
    mediaPlayer.play();
  }
};

// ======================================================================
// VOLUME
// ======================================================================

export const setVolume = (volumeLevel: number): void => {
  if (audioElement) {
    audioElement.volume = volumeLevel / 100;
  }
};

// ======================================================================
// PROGRESS
// ======================================================================

/** Seek through dash.js; `false` when the stream is not ready yet (target stays pending). */
const trySeek = (target: number): boolean => {
  if (!mediaPlayer || !supported || needsReinit) return false;
  try {
    if (typeof mediaPlayer.isReady === 'function' && !mediaPlayer.isReady()) return false;
    mediaPlayer.seek(target);
    return true;
  } catch {
    // PLAYBACK_NOT_INITIALIZED before the manifest is parsed — retried on stream init / canplay.
    return false;
  }
};

export const setProgress = (progress: number): void => {
  if (!supported || (!mediaPlayer && !pendingLoad)) return;
  const target = Math.max(0, progress / 1000);
  lastGoodPositionSec = target;
  pendingSeekSec = target;
  noteWatchdogSeek(target);
  if (pendingLoad) {
    pendingLoad.progress = target * 1000;
  }
  const applied = trySeek(target);
  pendingSeekIssued = applied;
  dlog(
    `SEEK dash target=${target.toFixed(1)}s paused=${audioElement?.paused ? 1 : 0} readyState=${audioElement?.readyState ?? 0}${applied ? '' : ' pending'}`
  );
};

/** Seek target that has not landed yet, in seconds (`null` when none). */
export const getPendingSeekSec = (): number | null => pendingSeekSec;

export const getCurrentProgress = (): number => {
  // Use audioElement.currentTime directly — mediaPlayer.time() throws
  // PLAYBACK_NOT_INITIALIZED_ERROR when the player is not yet initialized.
  if (!audioElement) return 0;
  const live = audioElement.currentTime || 0;
  if (live < 0.5 && lastGoodPositionSec > 1.5) return lastGoodPositionSec;
  if (live > 0) {
    lastGoodPositionSec = live;
    return live;
  }
  return lastGoodPositionSec;
};

export const getCurrentDuration = (): number => {
  if (!audioElement) return expectedDurationSec || 0;
  return resolveTrustedDurationSec(audioElement.duration || 0, expectedDurationSec);
};

export const getCurrentPlayerElement = (): HTMLAudioElement | null => {
  return audioElement;
};

export const hasActiveSource = (): boolean => Boolean(audioElement && supported && !needsReinit);

/**
 * Single conservative soft recovery for a hung DASH stream: pause()+play() at the
 * saved position without re-attaching the source, preserving Tesla Bluetooth focus.
 */
export const softRecoverFromStall = (): void => {
  if (isManualPause()) return;
  if (!mediaPlayer || !audioElement || !supported || needsReinit) return;
  if (isElementAtTrackEnd()) return;

  snapshotElementPosition();
  if (!audioElement.paused) {
    intentionalPauseAt = Date.now();
    try {
      mediaPlayer.pause();
    } catch {
      // ignore
    }
    try {
      audioElement.pause();
    } catch {
      // ignore
    }
  }
  recoverToSavedPosition(true);
};

/**
 * Tesla/background recovery for DASH. dash.js has no native keep-alive path;
 * when the OS auto-pauses the element we re-assert play.
 */
export const ensureActivePlayback = (): void => {
  if (isManualPause()) return;
  if (!mediaPlayer || !audioElement || !supported || needsReinit) return;
  if (isElementAtTrackEnd()) return;
  if (isNetworkStallActive() || isWatchdogRecovering()) return;

  if (audioElement.ended) {
    recoverToSavedPosition(true);
    return;
  }

  if ('mediaSession' in navigator) {
    setMediaSessionPlaybackState('playing');
  }

  if (audioElement.paused) {
    try {
      mediaPlayer.play();
    } catch {
      // ignore
    }
    void Promise.resolve(audioElement.play()).catch(() => null);
  }
};

export const isActivePlaybackAudible = (): boolean => {
  if (!audioElement || needsReinit) return false;
  // dash.js uses MediaSource; do not require element.src to be a http URL.
  return !audioElement.paused && !audioElement.ended && audioElement.readyState >= 2;
};

const applyPendingSeek = (): void => {
  if (!audioElement || pendingSeekSec == null) return;
  const target = pendingSeekSec;
  const current = audioElement.currentTime || 0;
  if (Math.abs(current - target) <= 0.4) {
    pendingSeekSec = null;
    lastGoodPositionSec = target;
    return;
  }
  if (pendingSeekIssued && current > target + 0.4 && !audioElement.seeking) {
    // Accepted earlier and playback has moved on — do not jump back.
    pendingSeekSec = null;
    return;
  }
  if (trySeek(target)) {
    pendingSeekIssued = true;
    dlog(`SEEK dash pending applied target=${target.toFixed(1)}s (was ${current.toFixed(1)}s)`);
  }
};

const snapshotElementPosition = (): void => {
  if (!audioElement) return;
  const timeSec = audioElement.currentTime;
  if (!Number.isFinite(timeSec) || timeSec < 0) return;
  const trusted = resolveTrustedDurationSec(audioElement.duration || 0, expectedDurationSec);
  if (trusted > 0 && timeSec >= trusted - 0.15 && lastGoodPositionSec + 2 < trusted) return;
  if (timeSec < 0.25 && lastGoodPositionSec > 1.5) return;
  if (timeSec > lastGoodPositionSec + 0.05) progressHasMoved = true;
  lastGoodPositionSec = timeSec;
};

export const recoverToSavedPosition = (play: boolean = true): void => {
  if (isManualPause() && !play) return;
  if (!mediaPlayer || !audioElement || !supported || needsReinit) return;
  if (isElementAtTrackEnd()) return;

  const current = audioElement.currentTime || 0;
  if (pendingSeekSec != null && pendingSeekIssued && current > pendingSeekSec + 0.4) {
    pendingSeekSec = null;
  }
  const target = pendingSeekSec != null ? pendingSeekSec : lastGoodPositionSec;
  if (target > 0 && Math.abs(current - target) > 0.4) {
    // Seek through dash.js only (a second direct currentTime write raced it). If the
    // stream is not ready yet, keep the target pending and still start playback —
    // returning here used to swallow the resume entirely.
    if (trySeek(target)) {
      pendingSeekIssued = true;
    } else {
      pendingSeekSec = target;
      pendingSeekIssued = false;
    }
  }
  if (pendingSeekSec != null && Math.abs((audioElement.currentTime || 0) - target) <= 0.4) {
    pendingSeekSec = null;
  }

  if (play) {
    try {
      mediaPlayer.play();
    } catch {
      // ignore
    }
    void Promise.resolve(audioElement.play()).catch(() => null);
  }
};

export const isElementAtTrackEnd = (): boolean => {
  if (!audioElement) return false;
  const trusted = resolveTrustedDurationSec(audioElement.duration || 0, expectedDurationSec);
  const progress = audioElement.currentTime || 0;

  if (audioElement.ended) {
    return endedAtDecodedDuration({
      ended: true,
      elementDurationSec: audioElement.duration,
      positionSec: progress,
      expectedDurationSec,
      lastGoodPositionSec,
    });
  }

  if (!trusted || trusted <= 0 || Number.isNaN(trusted)) return false;
  if (progress < 1.5) return false;
  return progress >= trusted - 0.15;
};

export const handleBecameHidden = (): void => {
  if (isManualPause()) return;
  if (!audioElement || needsReinit) return;
  if (isElementAtTrackEnd()) return;
  if (audioElement.ended) {
    recoverToSavedPosition(!isManualPause());
    return;
  }
  clearHiddenBurstTimers();
  ensureActivePlayback();
  // Match native: long re-assert window — Tesla often re-pauses late after minimize.
  [0, 50, 200, 500, 1000, 2000, 4000, 8000, 15000, 30000, 60000, 120000].forEach((delayMs) => {
    const id = window.setTimeout(() => {
      hiddenBurstTimerIds = hiddenBurstTimerIds.filter((t) => t !== id);
      if (isManualPause()) return;
      if (!audioElement || needsReinit) return;
      if (isElementAtTrackEnd()) return;
      if (audioElement.paused || !isActivePlaybackAudible()) {
        ensureActivePlayback();
      }
    }, delayMs);
    hiddenBurstTimerIds.push(id);
  });
};

export const runBackgroundPlaybackTick = (): boolean => {
  // Returns true when the track has ended and the caller should advance.
  if (isManualPause()) return false;
  if (!audioElement || needsReinit) return false;
  snapshotElementPosition();
  if (isElementAtTrackEnd()) return true;
  if (audioElement.ended) {
    recoverToSavedPosition(!isManualPause());
    return false;
  }
  if (audioElement.paused && !isNetworkStallActive() && !isWatchdogRecovering()) {
    ensureActivePlayback();
  }
  return false;
};

// ======================================================================
// HELPERS
// ======================================================================

export const isSupported = (): boolean => supported;
