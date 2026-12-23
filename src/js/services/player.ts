// ======================================================================
// IMPORTS
// ======================================================================

import * as dashX from './player.dash';
import * as nativeX from './player.native';
import { dlog, isDebugEnabled } from 'js/debug/audioDebug';
import { setMediaSessionPlaybackState } from './mediaSessionState';
import {
  beginNetworkStall,
  cancelNetworkStall,
  configureNetworkStall,
  externalPauseReclassifyWindowMs,
  isBrowserOffline,
  isNetworkStallActive,
  retryNetworkStallNow,
  type NetworkStallReason,
} from './networkStall';
import {
  clearPauseLock,
  exitLockRemainingMs,
  getPauseSource,
  isExitLockActive,
  logSuppressedPhantomPlay,
  msSinceUserPause,
  type PauseSource,
} from './pauseLock';
import { evaluateWatchdog, isWatchdogProgressFrozen, isWatchdogRecovering } from './playbackWatchdog';
import type { PlayerInitParams } from 'types/player';
import requiresTranscoding from 'js/utils/requiresTranscoding';

// ======================================================================
// TYPES
// ======================================================================

/** Minimal track shape required by the player router. */
interface PlayerTrack {
  src: string;
  dashSrc?: string | null;
  codec?: string | null;
  trackKey?: string | null;
  duration?: number | null;
}

// ======================================================================
// STATE
// ======================================================================

type ActivePlayer = 'native' | 'dash';

let activePlayer: ActivePlayer = 'native';
let onlineRecoveryBound = false;
let onlineRecoveryTimerId: number | null = null;
const ONLINE_RECOVERY_DELAY_MS = 1500;
const ONLINE_MIN_SEEK_DRIFT_SEC = 2;
// When playback was last started on purpose (play button, media key, track load).
let lastPlayIntentAt = 0;
// Bumped on every seek so wall-clock end detection can re-seed from the new position.
let seekGeneration = 0;
let onSeekCb: ((progressMs: number) => void) | null = null;
let onNetworkRetryCb: ((positionMs?: number) => void) | null = null;
let onNetworkPauseReclassifiedCb: (() => void) | null = null;

const networkProbeTimeoutMs = 5000;

/** Milliseconds since playback was last started on purpose. */
export const msSincePlayIntent = (): number => (lastPlayIntentAt ? Date.now() - lastPlayIntentAt : Infinity);

// ======================================================================
// INITIALISE / UNLOAD
// ======================================================================

export const init = (params: PlayerInitParams): void => {
  // Each sub-player gets its own callback wrappers that only forward events
  // if that player is currently active. This prevents the inactive player's
  // stale events from affecting playback state (e.g. a spurious loadstart from
  // nativeX while the DASH player is active setting playerLoading unexpectedly).
  nativeX.init({
    ...params,
    onLoadStart: () => {
      if (activePlayer === 'native') params.onLoadStart();
    },
    onCanPlay: () => {
      if (activePlayer === 'native') params.onCanPlay();
    },
    onEnded: () => {
      if (activePlayer === 'native') params.onEnded();
    },
    onError: (e) => {
      if (activePlayer === 'native') params.onError(e);
      // else console.log('%c--- player - native error suppressed (dash is active) ---', 'color:#4c25b9', e);
    },
  });
  if (typeof window !== 'undefined' && !onlineRecoveryBound) {
    onlineRecoveryBound = true;
    window.addEventListener('online', () => {
      if (onlineRecoveryTimerId != null) {
        window.clearTimeout(onlineRecoveryTimerId);
        onlineRecoveryTimerId = null;
      }
      if (isNetworkStallActive()) {
        retryNetworkStallNow('online');
        return;
      }
      if (nativeX.isManualPause()) {
        nativeX.resumePrebufferPump();
        logSuppressedPhantomPlay('net-online');
        return;
      }
      if (isActivePlaybackAudible()) {
        // Active stream (local or remote) is already playing smoothly — do not seek or stutter.
        nativeX.resumePrebufferPumpIfStable('online');
        return;
      }
      onlineRecoveryTimerId = window.setTimeout(() => {
        onlineRecoveryTimerId = null;
        if (nativeX.isManualPause() || isNetworkStallActive()) return;
        if (isActivePlaybackAudible()) {
          nativeX.resumePrebufferPumpIfStable('online');
          return;
        }
        if (activePlayer === 'dash') {
          dashX.recoverToSavedPosition(true);
        } else {
          nativeX.recoverToSavedPosition(true, { minSeekDriftSec: ONLINE_MIN_SEEK_DRIFT_SEC });
        }
        nativeX.resumePrebufferPumpIfStable('online');
      }, ONLINE_RECOVERY_DELAY_MS);
    });
    window.addEventListener('offline', () => {
      const localAudible = activePlayer === 'native' && nativeX.isActiveSourceLocal() && isActivePlaybackAudible();
      dlog(`NET offline event manualPause=${nativeX.isManualPause() ? 1 : 0} localAudible=${localAudible ? 1 : 0}`);
      if (localAudible) return;
      noteNetworkFailure('offline');
    });
  }
  configureNetworkStall({
    isUserPaused: () => nativeX.isManualPause(),
    // Buffer must hold future data too AND currentTime must actually advance: a "playing"
    // element frozen on a dead connection can still report !paused and readyState >= 3.
    isAudible: () => {
      if (activePlayer === 'native' && nativeX.isGaplessActive()) {
        return isActivePlaybackAudible() && !isWatchdogProgressFrozen();
      }
      const el = getCurrentPlayerElement();
      const isLocal = activePlayer === 'native' && nativeX.isActiveSourceLocal();
      return Boolean(
        el &&
        !el.error &&
        el.readyState >= 3 &&
        isActivePlaybackAudible() &&
        (isLocal || !isBrowserOffline()) &&
        !isWatchdogProgressFrozen()
      );
    },
    retry: (attempt) => {
      ensureAudioKeepAlive();
      if (activePlayer === 'native' && nativeX.isGaplessActive()) {
        nativeX.softRecoverFromStall();
        return;
      }
      const el = getCurrentPlayerElement();
      const broken =
        !el || Boolean(el.error) || el.ended || el.readyState < 1 || (activePlayer === 'native' && !el.src);
      if (!broken && attempt <= 2) {
        // Element still intact (only waiting for data): nudge play() first, a mid-track
        // load() can cost Tesla media focus. Reload only if that does not help.
        dlog(`NET retry #${attempt} soft (play at position, readyState=${el?.readyState ?? 0})`);
        if (activePlayer === 'dash') dashX.recoverToSavedPosition(true);
        else nativeX.recoverToSavedPosition(true);
        return;
      }
      if (onNetworkRetryCb) {
        onNetworkRetryCb();
        return;
      }
      if (activePlayer === 'dash') dashX.recoverToSavedPosition(true);
      else nativeX.recoverToSavedPosition(true, { force: true });
    },
    giveUp: () => {
      // Too long without a connection (car parked?): pause normally at the saved position.
      nativeX.triggerExternalPause('network-timeout');
      pause('external');
    },
  });

  dashX.init({
    ...params,
    onLoadStart: () => {
      if (activePlayer === 'dash') params.onLoadStart();
    },
    onCanPlay: () => {
      if (activePlayer === 'dash') params.onCanPlay();
    },
    onEnded: () => {
      if (activePlayer === 'dash') params.onEnded();
    },
    onError: (e) => {
      if (activePlayer === 'dash') params.onError(e);
      // else console.log('%c--- player - dash error suppressed (native is active) ---', 'color:#4c25b9', e);
    },
  });
};

export const unload = (): void => {
  nativeX.unload();
  dashX.unload();
  activePlayer = 'native';
};

// ======================================================================
// LOAD TRACK
// ======================================================================

/**
 * Load a track and start playback. Returns `false` if the player could not
 * load the track (e.g. a Plex DASH track whose credentials are not yet
 * available), so callers can surface an error state without needing to
 * replicate the routing logic.
 */
export const loadTrack = (
  track: PlayerTrack,
  progress: number = 0,
  play: boolean = true,
  pauseSource: PauseSource = 'init',
  opts?: { forceReload?: boolean }
): boolean => {
  if (play) lastPlayIntentAt = Date.now();
  if (play) nativeX.clearManualPauseFlag('load-track');
  else nativeX.setManualPause(true, pauseSource);

  const transcoding = requiresTranscoding(track.codec);
  if (transcoding && track.dashSrc && dashX.isSupported()) {
    // Preserve silent Web Audio keep-alive across the native→DASH handoff so
    // Tesla does not drop Bluetooth focus while the DASH manifest loads.
    nativeX.unload({ preserveKeepAlive: true });
    nativeX.setNextTrack(null);
    if (play) nativeX.ensureAudioKeepAlive();
    dashX.loadTrack(track.dashSrc, progress, play, track.duration || 0, opts);
    activePlayer = 'dash';
  } else if (transcoding && !track.dashSrc && track.trackKey && dashX.isSupported()) {
    // Plex track that needs DASH but dashSrc is unavailable — credentials not
    // ready yet. Leave both players idle; Resume will retry with a fresh URL.
    dashX.unload();
    nativeX.unload();
    activePlayer = 'native';
    return false;
  } else {
    // Native path: either codec is supported, or the src URL already embeds
    // server-side transcoding (e.g. Jellyfin universal endpoint).
    dashX.unload();
    nativeX.loadTrack(track.src, progress, play, track.duration || 0, opts);
    activePlayer = 'native';
  }
  return true;
};

const isDashTrack = (track: PlayerTrack | null | undefined): boolean =>
  Boolean(track && requiresTranscoding(track.codec) && track.dashSrc && dashX.isSupported());

export const setNextTrack = (track: PlayerTrack | string | null): void => {
  if (!track) {
    nativeX.setNextTrack(null);
    return;
  }
  if (typeof track === 'string') {
    nativeX.setNextTrack(track);
    return;
  }
  if (isDashTrack(track)) {
    // Next item needs DASH — native standby cannot preload it.
    nativeX.setNextTrack(null);
    return;
  }
  if (track.src) {
    nativeX.setNextTrack(track.src);
  } else {
    nativeX.setNextTrack(null);
  }
};

/**
 * Configure multi-track pre-buffering and gapless next-track scheduling for the
 * active queue window (current track + next 1..3 tracks).
 */
export const setUpcomingTracks = (currentTrack: PlayerTrack | null, upcomingTracks: PlayerTrack[]): void => {
  const currentSrc = currentTrack && !isDashTrack(currentTrack) && currentTrack.src ? currentTrack.src : null;
  const firstTrack = upcomingTracks?.[0] ?? null;
  // Never let native gapless/standby jump over a DASH Track +1 to a native Track +2.
  const firstNativeNext = firstTrack && !isDashTrack(firstTrack) && firstTrack.src ? firstTrack.src : null;
  const upcomingNativeSrcs: string[] = [];
  for (const track of upcomingTracks || []) {
    if (!track?.src || isDashTrack(track)) continue;
    upcomingNativeSrcs.push(track.src);
  }
  nativeX.setUpcomingTracks(currentSrc, upcomingNativeSrcs, firstNativeNext);
};

export const setPrebufferTrackCount = (count: number): void => {
  nativeX.setPrebufferTrackCount(count);
};

export const setGaplessEnabled = (enabled: boolean): void => {
  nativeX.setGaplessEnabled(enabled);
};

export const clearPrebuffer = (reason?: string): void => {
  nativeX.clearPrebuffer(reason);
};

export const hasActiveSource = (): boolean => {
  if (activePlayer === 'dash') return dashX.hasActiveSource();
  return nativeX.hasActiveSource();
};

export const isGaplessActive = (): boolean => activePlayer === 'native' && nativeX.isGaplessActive();

export const isActiveSourceLocal = (): boolean => activePlayer === 'native' && nativeX.isActiveSourceLocal();

export { getGaplessSnapshot, getPrebufferStats } from './player.native';

export const maybeWarmStartNext = (): void => {
  if (activePlayer !== 'native') return;
  nativeX.maybeWarmStartNext();
};

// ======================================================================
// PLAYBACK CONTROLS
// ======================================================================

export const pause = (source: PauseSource = 'user'): void => {
  if (onlineRecoveryTimerId != null) {
    window.clearTimeout(onlineRecoveryTimerId);
    onlineRecoveryTimerId = null;
  }
  // The pause flag lives on the native module. DASH used to skip it, so a
  // minimized tab or a reconnect resumed a track the user had paused.
  nativeX.setManualPause(true, source);
  if (activePlayer === 'dash') {
    dashX.pause();
  } else {
    nativeX.pause(source);
  }
};

/** Hard stop: release the DASH and native streams and the silent keep-alive. */
export const hardStop = (): void => {
  dashX.unload();
  nativeX.hardStop();
  activePlayer = 'native';
};

export const isHardStopped = (): boolean => nativeX.isHardStopped();

export const resume = (reason: string = 'user-play'): void => {
  lastPlayIntentAt = Date.now();
  if (activePlayer === 'dash') {
    nativeX.clearManualPauseFlag(reason);
    dashX.resume();
  } else {
    nativeX.resume(reason);
  }
};

export const recoverToSavedPosition = (): void => {
  if (nativeX.isManualPause()) return;
  const play = true;
  if (activePlayer === 'dash') {
    dashX.recoverToSavedPosition(play);
    return;
  }
  nativeX.recoverToSavedPosition(play);
};

export const restart = (): void => {
  lastPlayIntentAt = Date.now();
  if (activePlayer === 'dash') {
    nativeX.clearManualPauseFlag('user-restart');
    dashX.restart();
  } else {
    nativeX.restart();
  }
};

export const setProgress = (progress: number): void => {
  if (activePlayer === 'dash') {
    dashX.setProgress(progress);
  } else {
    nativeX.setProgress(progress);
  }
  seekGeneration += 1;
  // Tesla bar shows the new position right away instead of after the next 3 s poll.
  const durationSec = getCurrentDuration();
  syncHiddenMediaSession(Math.max(0, progress / 1000), durationSec > 0 ? durationSec : undefined);
  onSeekCb?.(Math.max(0, progress));
};

/** Incremented on every seek (UI scrubber or Tesla bar). */
export const getSeekGeneration = (): number => seekGeneration;

/** Persist the position after every seek, so a reload resumes where the user seeked to. */
export const setSeekCallback = (handler: ((progressMs: number) => void) | null): void => {
  onSeekCb = handler;
};

// ======================================================================
// NETWORK STALL (dead zone, e.g. border crossing)
// ======================================================================

/** Store hooks: reload the current track at its position; sync UI after a reclassified pause. */
export const setNetworkRecoveryHandlers = (
  handlers: { retry: (positionMs?: number) => void; reclassified: () => void } | null
): void => {
  onNetworkRetryCb = handlers?.retry ?? null;
  onNetworkPauseReclassifiedCb = handlers?.reclassified ?? null;
};

/**
 * Report a network failure (offline, fetch/segment error). Enters stall mode unless the
 * user holds a pause; a fresh `'external'` pause caused by the same failure is undone first.
 * Returns `true` when stall mode is active afterwards.
 */
export const noteNetworkFailure = (reason: NetworkStallReason): boolean => {
  if (nativeX.isManualPause()) {
    if (!nativeX.reclassifyRecentExternalPause(externalPauseReclassifyWindowMs)) return false;
    onNetworkPauseReclassifiedCb?.();
  }
  beginNetworkStall(reason, getPlaybackProgressMs() / 1000);
  return true;
};

export { cancelNetworkStall, isBrowserOffline, isNetworkStallActive };

/** True while the mid-song hang watchdog is actively recovering a stalled stream. */
export const isStallRecoveryActive = (): boolean => isWatchdogRecovering();

/**
 * Is the media host reachable? An opaque `no-cors` HEAD resolves on any HTTP answer and
 * rejects on a network failure, so a broken file (reachable) is told apart from a dead zone.
 */
export const probeNetwork = async (url: string): Promise<boolean> => {
  if (isBrowserOffline()) return false;
  if (typeof fetch !== 'function' || !url || !/^https?:/i.test(url)) return true;
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = setTimeout(() => controller?.abort(), networkProbeTimeoutMs);
  try {
    await fetch(url, { method: 'HEAD', mode: 'no-cors', cache: 'no-store', signal: controller?.signal });
    return true;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
};

export const getCurrentProgress = (): number => {
  if (activePlayer === 'dash') {
    return dashX.getCurrentProgress();
  }
  return nativeX.getCurrentProgress();
};

// ======================================================================
// VOLUME
// ======================================================================

export const setVolume = (volumeLevel: number): void => {
  // Both players need to stay in sync so that switching between them
  // doesn't cause a volume change.
  nativeX.setVolume(volumeLevel);
  dashX.setVolume(volumeLevel);
};

// ======================================================================
// TESLA / BACKGROUND PLAYBACK HELPERS
// Native player owns keep-alive; re-export so callers use player.ts only.
// ======================================================================

export const getCurrentPlayerElement = (): HTMLAudioElement | null => {
  if (activePlayer === 'dash') return dashX.getCurrentPlayerElement();
  return nativeX.getCurrentPlayerElement();
};

export const setAdvanceLatchKey = (key: string): void => {
  nativeX.setAdvanceLatchKey(key);
};

export const resetTrackAdvanceLatch = (): void => {
  nativeX.resetTrackAdvanceLatch();
};

export const setTrackEndedCallback = (handler: (() => void) | null): void => {
  nativeX.setTrackEndedCallback(handler);
};

export const setExternalPauseCallback = (handler: (() => void) | null): void => {
  nativeX.setExternalPauseCallback(handler);
};

export const hydratePauseLockState = (): void => {
  nativeX.hydratePauseLockState();
};

export const requestTrackAdvance = (): void => {
  // Latch + callback live on native regardless of which engine is active.
  nativeX.requestTrackAdvance();
};

export const clearManualPauseFlag = (reason: string = 'user-play'): void => {
  nativeX.clearManualPauseFlag(reason);
};

export const setManualPause = (paused: boolean, source: PauseSource = 'user'): void => {
  nativeX.setManualPause(paused, source);
};

export const isManualPause = (): boolean => nativeX.isManualPause();

export {
  clearPauseLock,
  exitLockRemainingMs,
  getPauseSource,
  isExitLockActive,
  logSuppressedPhantomPlay,
  msSinceUserPause,
};

export { describeMediaSessionPausePolicy, mediaSessionPausePolicy, setMediaSessionPausePolicy } from './player.native';

export const isPlaybackExpected = (): boolean => {
  if (activePlayer === 'dash') return !nativeX.isManualPause();
  return nativeX.isPlaybackExpected();
};

export const ensureActivePlayback = (): void => {
  if (activePlayer === 'dash') {
    if (!nativeX.isManualPause()) dashX.ensureActivePlayback();
    return;
  }
  nativeX.ensureActivePlayback();
};

export const ensureAudioKeepAlive = (): void => {
  // Silent oscillator always lives on native; keep it running for DASH too so
  // Tesla does not hand audio focus to another app between segments.
  // Native decides whether a held manual pause may still refresh keep-alive.
  nativeX.ensureAudioKeepAlive();
};

export const stopAudioKeepAlive = (): void => {
  nativeX.stopAudioKeepAlive();
};

export const noteWindowBlurOrHide = (now?: number): void => {
  nativeX.noteWindowBlurOrHide(now);
};

export const subscribeAudioContextRunning = (listener: () => void): (() => void) =>
  nativeX.subscribeAudioContextRunning(listener);

export const subscribePause = (listener: (source: PauseSource) => void): (() => void) =>
  nativeX.subscribePause(listener);

export const resumeAudioContexts = (): Promise<void> => nativeX.resumeAudioContexts();

export const ensureHiddenLoadRecovery = (): void => {
  if (activePlayer === 'dash') {
    if (!nativeX.isManualPause()) dashX.ensureActivePlayback();
    return;
  }
  nativeX.ensureHiddenLoadRecovery();
};

export const isHiddenLoadRecoveryActive = (): boolean => {
  if (activePlayer === 'dash') return false;
  return nativeX.isHiddenLoadRecoveryActive();
};

export const syncHiddenMediaSession = (positionSec?: number, durationSec?: number): void => {
  if (activePlayer === 'dash') {
    if (!('mediaSession' in navigator) || nativeX.isHardStopped()) return;
    if (nativeX.isManualPause() && !nativeX.mediaSessionPausePolicy.keepMediaSessionOnManualPause) return;
    setMediaSessionPlaybackState(nativeX.isManualPause() ? 'paused' : 'playing');
    if (typeof navigator.mediaSession.setPositionState !== 'function') return;
    const el = dashX.getCurrentPlayerElement();
    const position = positionSec ?? el?.currentTime ?? 0;
    const duration = durationSec ?? el?.duration ?? 0;
    if (duration <= 0 || Number.isNaN(duration)) return;
    try {
      navigator.mediaSession.setPositionState({
        duration,
        position: Math.min(Math.max(position, 0), duration),
        playbackRate: 1,
      });
    } catch {
      // ignore invalid states
    }
    return;
  }
  nativeX.syncHiddenMediaSession(positionSec, durationSec);
};

const runPlaybackWatchdog = (): void => {
  const isDash = activePlayer === 'dash';
  const el = getCurrentPlayerElement();
  const nativeState = isDash ? null : nativeX.getWatchdogAudioState();
  const hasSource = isDash ? Boolean(el && dashX.hasActiveSource()) : Boolean(nativeState?.hasSource);
  const isAtTrackEnd = isDash ? dashX.isElementAtTrackEnd() : nativeX.isAtTrackEnd();
  const savedPosSec = getPlaybackProgressMs() / 1000;

  const action = evaluateWatchdog({
    engine: activePlayer,
    hasSource,
    isUserPaused: nativeX.isManualPause(),
    isHardStopped: nativeX.isHardStopped(),
    isAtTrackEnd,
    isNetworkStallActive: isNetworkStallActive(),
    isOffline: isDash ? isBrowserOffline() : nativeState?.isLocal ? false : isBrowserOffline(),
    paused: isDash ? Boolean(el?.paused) : Boolean(nativeState?.paused),
    ended: isDash ? Boolean(el?.ended) : Boolean(nativeState?.ended),
    seeking: isDash ? Boolean(el?.seeking) : Boolean(nativeState?.seeking),
    readyState: isDash ? (el?.readyState ?? 0) : (nativeState?.readyState ?? 0),
    currentTimeSec: isDash
      ? el && Number.isFinite(el.currentTime)
        ? el.currentTime
        : 0
      : (nativeState?.currentTimeSec ?? 0),
    savedPositionSec: savedPosSec,
    hidden: typeof document !== 'undefined' && document.hidden,
  });

  if (action.type === 'none') return;

  if (action.type === 'handoff-offline') {
    beginNetworkStall('offline', action.positionSec);
    return;
  }

  if (action.type === 'soft') {
    ensureAudioKeepAlive();
    if (isDash) dashX.softRecoverFromStall();
    else nativeX.softRecoverFromStall();
    return;
  }

  if (action.type === 'reload') {
    ensureAudioKeepAlive();
    if (onNetworkRetryCb) {
      onNetworkRetryCb(action.positionSec > 0 ? Math.round(action.positionSec * 1000) : undefined);
      return;
    }
    if (isDash) dashX.recoverToSavedPosition(true);
    else nativeX.recoverToSavedPosition(true, { force: true });
    return;
  }

  if (action.type === 'give-up') {
    nativeX.triggerExternalPause('stall-timeout');
    pause('external');
  }
};

export const runBackgroundPlaybackTick = (): void => {
  if (activePlayer === 'dash') {
    if (nativeX.isManualPause()) return;
    const ended = dashX.runBackgroundPlaybackTick();
    if (ended) {
      nativeX.requestTrackAdvance();
      return;
    }
    nativeX.ensureAudioKeepAlive();
    runPlaybackWatchdog();
    return;
  }
  nativeX.runBackgroundPlaybackTick();
  runPlaybackWatchdog();
};

export const nudgeActivePlayback = (): void => {
  if (activePlayer === 'dash') {
    if (!nativeX.isManualPause()) dashX.ensureActivePlayback();
    return;
  }
  nativeX.nudgeActivePlayback();
};

export const isActivePlaybackAudible = (): boolean => {
  if (activePlayer === 'dash') return dashX.isActivePlaybackAudible();
  return nativeX.isActivePlaybackAudible();
};

export const wasPlaybackRecentlyActive = (windowMs: number = 1500): boolean => {
  if (activePlayer === 'dash') return dashX.isActivePlaybackAudible();
  return nativeX.wasPlaybackRecentlyActive(windowMs);
};

export const getPlaybackProgressMs = (): number => {
  if (activePlayer === 'dash') return dashX.getCurrentProgress() * 1000;
  return nativeX.getPlaybackProgressMs();
};

export const getCurrentDuration = (): number => {
  if (activePlayer === 'dash') return dashX.getCurrentDuration();
  return nativeX.getCurrentDuration();
};

export const handleBecameHidden = (): void => {
  if (activePlayer === 'dash') {
    if (!nativeX.isManualPause()) {
      nativeX.ensureAudioKeepAlive();
      dashX.handleBecameHidden();
    }
    return;
  }
  nativeX.handleBecameHidden();
};

// ======================================================================
// NEXT-TRACK PRELOAD
// Native A/B handoff: buffer the next src on a standby <audio> and start it
// ~80ms (visible) / ~320ms (hidden) before the current track ends for gapless
// playback. Hidden Tesla tabs get the slightly earlier start so play() wins
// the JS-freeze-on-ended race without skipping the last seconds of a song.
// ======================================================================

// ======================================================================
// DEBUGGING - BROWSER CONSOLE ACCESS
// ======================================================================

if (import.meta.env.VITE_ENV === 'local' || isDebugEnabled()) {
  (window as any).__playerX = {
    getCurrentProgress,
    getCurrentDuration,
    getActivePlayer: () => activePlayer,
    isGaplessActive,
    isActiveSourceLocal,
    getGaplessSnapshot: nativeX.getGaplessSnapshot,
    getPrebufferStats: nativeX.getPrebufferStats,
  };
}
