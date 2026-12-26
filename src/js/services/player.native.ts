// ======================================================================
// OPTIONS
// ======================================================================

import { dlog } from 'js/debug/audioDebug';
import { endedAtDecodedDuration, resolveTrustedDurationSec } from 'js/utils/trustedDuration';
import { clearMediaSessionPauseOrigin } from './mediaSessionPauseAction';
import {
  describeMediaSessionPausePolicy,
  mediaSessionPausePolicy,
  subscribeMediaSessionPausePolicy,
} from './mediaSessionPausePolicy';
import {
  resetMediaSessionPositionState,
  setMediaSessionPlaybackState,
  setMediaSessionPositionState,
} from './mediaSessionState';
import {
  beginNetworkStall,
  cancelNetworkStall,
  endNetworkStall,
  isBrowserOffline,
  isNetworkInducedPause,
  isNetworkStallActive,
} from './networkStall';
import {
  clearPauseLock,
  engagePauseLock,
  exitLockRemainingMs,
  getPauseSource,
  hydratePauseLock,
  isUserPaused,
  logSuppressedPhantomPlay,
  msSinceUserPause,
  type PauseSource,
} from './pauseLock';
import {
  isWatchdogRecovering,
  noteWatchdogBufferingEvent,
  noteWatchdogPlaybackStart,
  noteWatchdogProgressSample,
  noteWatchdogSeek,
  resetWatchdog,
} from './playbackWatchdog';
import {
  armNearEndMonitor,
  armPromotionFallback,
  cancelGaplessHandoff,
  completeGaplessPromotion,
  disarmNearEndMonitor,
  GAPLESS_ADAPTIVE_OUTLIER_MAX_MS,
  GAPLESS_PROMOTION_FALLBACK_GRACE_MS,
  getGaplessLeadDetails,
  getGaplessSnapshot as getGaplessControllerSnapshot,
  getPrestartedInfo,
  hasPendingGaplessAdaptiveMeasurement,
  isGaplessEnabled,
  isGaplessPrestarted,
  isGaplessPrestartedFor,
  isNearEndMonitoring,
  isPromotionFallbackDue,
  isReadyToPrestart,
  isShortTrackDuration,
  markGaplessPrestarted,
  markGaplessTransitionDirty,
  PREBUFFER_POST_SWITCH_DELAY_MS,
  recordGaplessPrestartPlaying,
  setGaplessEnabled as setGaplessEngineEnabled,
  shouldPrimeStandby,
  shouldWatchNearEnd,
  type GaplessLeadDetails,
  type GaplessPromotionTrigger,
  type GaplessStateSnapshot,
} from './player.gapless';
import {
  clearPrebuffer,
  flushDeferredEviction,
  getCanonicalSrc,
  getPlayableSrc,
  getPrebufferEntry,
  getPrebufferStats,
  hasPrebufferedTrack,
  isPrebufferedBlobUrl,
  isPrebufferYielded,
  pinCurrentTrack,
  resumePrebufferPump,
  setPrebufferYielded,
  setQueueWindow,
} from './trackPrebuffer';

export {
  describeMediaSessionPausePolicy,
  mediaSessionPausePolicy,
  setMediaSessionPausePolicy,
} from './mediaSessionPausePolicy';

const trackEndPollMs = 250;
const trackEndNearEndPollMs = 100;
const trackEndEpsilonMs = 80;
const playRetryMs = 300;
const hiddenPlayRetryMs = 200;
const hiddenPlayMaxRetries = 16;
// Only hard-reload after many failed play() attempts — mid-stream load() kills Tesla BT focus.
const hiddenPlayReloadThreshold = 10;
const hiddenLoadRecoveryMs = 200;
const hiddenLoadRecoveryMaxMs = 180000;
const reloadReadyTimeoutMs = 2000;
const HAVE_CURRENT_DATA = 2;
const HAVE_FUTURE_DATA = 3;
const HAVE_ENOUGH_DATA = 4;
const NETWORK_LOADING = 2;
/** The active remote track counts as fully buffered once its buffered end is within this many seconds of the duration. */
const PREBUFFER_FULL_BUFFER_END_TOLERANCE_SEC = 2;
/**
 * Long-track fallback: Chromium may stop buffering a long remote track before its end (NETWORK_IDLE).
 * Only then may background pre-buffering start, and only with at least this much forward buffer.
 */
const PREBUFFER_IDLE_RESUME_LEAD_SEC = 60;
/** Long-track fallback: once pre-buffering runs, it pauses again when the forward buffer drops below this. */
const PREBUFFER_IDLE_YIELD_LEAD_SEC = 30;
// Visible tabs sample frequently; hidden Tesla timers are coarser so use a wider stall window.
const progressStallMsVisible = 1500;
const progressStallMsHidden = 5000;
// Never hard-reload once we are more than a few seconds into a track.
const midTrackReloadGuardMs = 4000;
// Keep-alive health: re-assert Web Audio + silent loop so Tesla cannot age them out.
const keepAliveHealthMs = 2000;
// Infrequent gain nudge so AudioParamTimeline stays bounded across long drives.
const keepAliveGainNudgeMs = 30000;
// Pause re-assert burst when OS auto-pauses media on minimize.
const pauseReassertDelaysMs = [0, 50, 120, 300, 700, 1500, 3000, 6000, 12000, 20000];
// Extra re-play attempts after the page becomes hidden (Tesla often pauses later too).
const becameHiddenBurstMs = [0, 50, 200, 500, 1000, 2000, 4000, 8000, 15000, 30000, 60000, 120000];
const hiddenLoopGuardRemainingMs = 4000;
const nearEndPollRemainingMs = 5000;
const minPlayedBeforeEndMs = 1500;
const positionDriftSec = 0.4;
// Grace window after hiding the tab or starting a hidden track: Chromium/Tesla may emit a
// minimize auto-pause here. Any non-app-initiated pause outside this window is treated as
// an external pause (Grok voice command, phone call, audio focus loss) and locked.
const externalPauseHideGraceMs = 4000;

const shouldHoldKeepAliveWhilePaused = (): boolean =>
  mediaSessionPausePolicy.keepMediaSessionOnManualPause && mediaSessionPausePolicy.keepSilentKeepAlivePlayingOnPause;

let playerContainer: HTMLDivElement | null = null;
let trackEndPollId: number | null = null;
let hiddenLoadRecoveryId: number | null = null;
let hiddenLoadRecoveryTimeoutId: number | null = null;
let hiddenLoadRecoveryToken = 0;
let pausedByUser = false;
// Set by hardStop(); blocks keep-alive and Media Session re-asserts until the next play.
let hardStopped = false;
let activePlayToken = 0;
let onTrackEndedCallback: (() => void) | null = null;
let onExternalPauseCallback: (() => void) | null = null;
let lastHiddenAt = 0;
let lastTrackStartAt = 0;
let visibilityListenerBound = false;
const intentionalPausePending = new WeakMap<HTMLAudioElement, number>();
// Last `waiting` / `stalled` per element: an app-external pause right after one is the network.
const lastWaitingAt = new WeakMap<HTMLAudioElement, number>();
let advanceFired = false;
let hiddenPlayFailCount = 0;
let lastProgressSampleMs = 0;
let lastProgressSampleTime = 0;
let progressHasMoved = false;
let keepAliveHealthId: number | null = null;
let keepAliveStateHandler: (() => void) | null = null;
let standbyElement: HTMLAudioElement | null = null;
let nextTrackSrc: string | null = null;
let nextTrackCodec: string | null = null;
let nextTrackDurationSec = 0;
let preloadedSrc: string | null = null;
let standbyPrimedSrc: string | null = null;
let lastKnownCurrentTime = 0;
let lastGoodPositionSec = 0;
let expectedDurationSec = 0;
let pendingSeekSec: number | null = null;
let lastAdvancedToSrc: string | null = null;
let activeRemoteSrc: string | null = null;
let activeTrackCodec: string | null = null;
let standbyDeferredForSrc: string | null = null;
let activeRemoteBuffering = false;
let lastActiveStallAt = 0;
let justPromotedElement: HTMLAudioElement | null = null;
let justPromotedSrc: string | null = null;
let postSwitchSettleUntilMs = 0;
let postSwitchSettleTimerId: number | null = null;
let gaplessGeneration = 0;
let standbyPrestartCleanup: (() => void) | null = null;
let postEndedCleanup: (() => void) | null = null;
let pendingPlayReadyToken: number | null = null;
let pendingPlayReadyElement: HTMLAudioElement | null = null;
let trackEndPollMsCurrent = trackEndPollMs;

const isPostSwitchSettleActive = (): boolean => postSwitchSettleUntilMs > 0 && Date.now() < postSwitchSettleUntilMs;

const clearPostSwitchSettle = (): void => {
  if (postSwitchSettleTimerId != null && typeof window !== 'undefined') {
    window.clearTimeout(postSwitchSettleTimerId);
    postSwitchSettleTimerId = null;
  }
  postSwitchSettleUntilMs = 0;
};

const armPostSwitchSettle = (durationSec: number, play: boolean): void => {
  clearPostSwitchSettle();
  if (!play || pausedByUser || isShortTrackDuration(durationSec)) return;
  if (typeof window === 'undefined') return;
  postSwitchSettleUntilMs = Date.now() + PREBUFFER_POST_SWITCH_DELAY_MS;
  postSwitchSettleTimerId = window.setTimeout(() => {
    postSwitchSettleTimerId = null;
    postSwitchSettleUntilMs = 0;
    flushDeferredEviction('post-switch-settle');
    syncPrebufferPriority('post-switch-settle');
  }, PREBUFFER_POST_SWITCH_DELAY_MS);
};

const clearPendingPlayReady = (): void => {
  pendingPlayReadyToken = null;
  pendingPlayReadyElement = null;
};
let onLoadStartCb: () => void = () => undefined;
let onCanPlayCb: () => void = () => undefined;
let onErrorCb: (params: { event: Event; playerElement: HTMLAudioElement }) => void = () => undefined;

// Dual keep-alive pipeline for Tesla minimized tabs:
// 1) Near-silent Web Audio oscillator (claims the audio graph)
// 2) Looping near-silent HTMLAudioElement (claims the media/BT focus path)
// Either alone can be suspended; together they survive much longer.
let audioKeepAliveCtx: AudioContext | null = null;
let lastAudioKeepAliveCtxState: AudioContextState | null = null;
let lastKeepAliveGainNudgeAt = 0;
let lastBlurOrHideAt = 0;
const audioContextRunningListeners = new Set<() => void>();
const pauseListeners = new Set<(source: PauseSource) => void>();
let hiddenBurstTimerIds: number[] = [];
let pauseReassertTimerIds: number[] = [];

const clearPendingPlaybackRecoveryTimers = (): void => {
  if (hiddenBurstTimerIds.length > 0) {
    hiddenBurstTimerIds.forEach((id) => window.clearTimeout(id));
    hiddenBurstTimerIds = [];
  }
  if (pauseReassertTimerIds.length > 0) {
    pauseReassertTimerIds.forEach((id) => window.clearTimeout(id));
    pauseReassertTimerIds = [];
  }
};

export const noteWindowBlurOrHide = (now: number = Date.now()): void => {
  lastBlurOrHideAt = now;
};

const isRecentBlurOrHide = (windowMs: number = 1500, now: number = Date.now()): boolean =>
  lastBlurOrHideAt > 0 && now - lastBlurOrHideAt <= windowMs;

export const subscribeAudioContextRunning = (listener: () => void): (() => void) => {
  audioContextRunningListeners.add(listener);
  return () => {
    audioContextRunningListeners.delete(listener);
  };
};

const notifyAudioContextRunning = (): void => {
  audioContextRunningListeners.forEach((listener) => {
    try {
      listener();
    } catch {
      // ignore listener errors
    }
  });
};

export const subscribePause = (listener: (source: PauseSource) => void): (() => void) => {
  pauseListeners.add(listener);
  return () => {
    pauseListeners.delete(listener);
  };
};

const notifyPause = (source: PauseSource): void => {
  pauseListeners.forEach((listener) => {
    try {
      listener(source);
    } catch {
      // ignore listener errors
    }
  });
};
let audioKeepAliveOsc: OscillatorNode | null = null;
let audioKeepAliveGain: GainNode | null = null;
let silentLoopElement: HTMLAudioElement | null = null;
let silentLoopObjectUrl: string | null = null;

// ======================================================================
// TYPES
// ======================================================================

interface PlayerInitParams {
  volumeLevel: number;
  volumeMuted: boolean;
  onLoadStart: () => void;
  onCanPlay: () => void;
  onEnded: () => void;
  onError: (params: { event: Event; playerElement: HTMLAudioElement }) => void;
}

// ======================================================================
// INITIALISE
// ======================================================================

let playerElement: HTMLAudioElement | null = null;

export const init = ({
  volumeLevel,
  volumeMuted,
  onLoadStart,
  onCanPlay,
  onEnded: _onEnded,
  onError,
}: PlayerInitParams): void => {
  console.log('%c--- player - init ---', 'color:#a18507');
  onLoadStartCb = onLoadStart;
  onCanPlayCb = onCanPlay;
  onErrorCb = onError;
  if (typeof document !== 'undefined' && !visibilityListenerBound) {
    visibilityListenerBound = true;
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        lastHiddenAt = Date.now();
      }
    });
  }
  if (!playerElement) {
    playerElement = document.createElement('audio');
    setupPlayerElement(playerElement, volumeLevel, volumeMuted);
    appendPlayerElement(playerElement);
  }
};

const pauseElementIntentionally = (element: HTMLAudioElement | null): void => {
  if (!element) return;
  if (!element.paused) {
    intentionalPausePending.set(element, Date.now());
  }
  try {
    element.pause();
  } catch {
    // ignore
  }
};

const clearIntentionalPauseMark = (element: HTMLAudioElement | null): void => {
  if (element) {
    intentionalPausePending.delete(element);
  }
};

const restorePositionWithoutPlaying = (element: HTMLAudioElement): void => {
  if (lastGoodPositionSec <= 0) return;
  const current = Number.isFinite(element.currentTime) ? element.currentTime : 0;
  if (Math.abs(current - lastGoodPositionSec) > positionDriftSec) {
    try {
      element.currentTime = lastGoodPositionSec;
    } catch {
      pendingSeekSec = lastGoodPositionSec;
    }
  }
};

export const isInMinimizePauseGrace = (now: number = Date.now()): boolean => {
  const isHidden = typeof document !== 'undefined' && document.hidden;
  if (!isHidden) return false;
  const sinceHidden = lastHiddenAt ? now - lastHiddenAt : Infinity;
  const sinceTrackStart = lastTrackStartAt ? now - lastTrackStartAt : Infinity;
  return sinceHidden < externalPauseHideGraceMs || sinceTrackStart < externalPauseHideGraceMs;
};

export const setExternalPauseCallback = (handler: (() => void) | null): void => {
  onExternalPauseCallback = handler;
};

/**
 * Shared entry point for non-app-initiated pauses (native or DASH): engages the
 * `'external'` pause lock, keeps Media Session paused, and notifies the store so UI and
 * keep-alive stay paused without auto-resuming.
 */
export const triggerExternalPause = (detail: string = 'audio element paused outside app'): void => {
  if (pausedByUser) return;
  const isHidden = typeof document !== 'undefined' && document.hidden;
  dlog(`PAUSE external (${detail}) hidden=${isHidden ? 1 : 0} pos=${lastGoodPositionSec.toFixed(1)}s`);
  setManualPause(true, 'external');
  onExternalPauseCallback?.();
};

export const triggerInterruptionPause = (detail: string = 'audio-context-interrupted'): void => {
  if (pausedByUser) return;
  const isHidden = typeof document !== 'undefined' && document.hidden;
  const source: PauseSource = mediaSessionPausePolicy.autoResumeAfterInterruption ? 'interruption' : 'external';
  dlog(`PAUSE ${source} (${detail}) hidden=${isHidden ? 1 : 0} pos=${lastGoodPositionSec.toFixed(1)}s`);
  setManualPause(true, source);
  onExternalPauseCallback?.();
};

/**
 * A network failure noticed shortly after an `'external'` pause means the dead zone
 * caused that pause (the element paused before the error surfaced). Undo that lock so
 * the stall controller may resume. User, Tesla-bar, Stop and Grok-bar pauses are never
 * touched; only a fresh `'external'` lock within `windowMs` qualifies.
 */
export const reclassifyRecentExternalPause = (windowMs: number, now: number = Date.now()): boolean => {
  if (!pausedByUser || hardStopped || getPauseSource() !== 'external') return false;
  const since = msSinceUserPause(now);
  if (!(since < windowMs)) return false;
  pausedByUser = false;
  clearPauseLock('network-stall');
  dlog(`NET external pause reclassified as network stall (${since}ms after pause) -> auto-resume allowed`);
  return true;
};

/** Restore persisted pause-lock state from `localStorage` on startup. */
export const hydratePauseLockState = (): void => {
  hydratePauseLock();
  if (isUserPaused()) {
    pausedByUser = true;
    if (getPauseSource() === 'exit') {
      hardStopped = true;
    }
  }
};

const ensurePlayerContainer = (): HTMLDivElement | null => {
  if (typeof document === 'undefined') return null;
  if (!playerContainer) {
    playerContainer = document.createElement('div');
    playerContainer.id = 'chromatix-player-elements';
    playerContainer.setAttribute('aria-hidden', 'true');
    playerContainer.style.cssText = 'position:fixed;width:0;height:0;overflow:hidden;opacity:0;pointer-events:none;';
    document.body.appendChild(playerContainer);
  }
  return playerContainer;
};

const appendPlayerElement = (element: HTMLAudioElement | null): void => {
  if (!element) return;

  const container = ensurePlayerContainer();
  if (!container) return;

  element.setAttribute('playsinline', 'true');
  element.setAttribute('webkit-playsinline', 'true');
  // Hint to Chromium/Tesla that this element is intentional media, not an ad.
  element.setAttribute('controlslist', 'nodownload noplaybackrate');
  if (element.parentNode !== container && container instanceof Node && element instanceof Node) {
    container.appendChild(element);
  }
};

const isActivePlayer = (element: HTMLAudioElement): boolean => element === playerElement;

const getBufferedAheadSec = (element: HTMLAudioElement): number | null => {
  const ranges = element.buffered;
  if (!ranges || typeof ranges.length !== 'number') return null;
  const ct = Number.isFinite(element.currentTime) ? element.currentTime : 0;
  for (let i = 0; i < ranges.length; i++) {
    try {
      const start = ranges.start(i);
      const end = ranges.end(i);
      if (start <= ct + 0.5 && end >= ct) {
        return Math.max(0, end - ct);
      }
    } catch {
      // ignore out-of-range
    }
  }
  return 0;
};

/**
 * Give an actively playing remote <audio> stream priority over background FLAC pre-buffering
 * so multi-track pre-fetches cannot saturate cellular bandwidth and cause 3-4s dropouts.
 * When paused (not hard-stopped) or playing from local memory, pre-buffering runs freely.
 */
const shouldYieldPrebufferForActiveStream = (): boolean => {
  if (hardStopped) return true;
  if (pausedByUser) return false;
  if (postSwitchSettleUntilMs > 0 && Date.now() < postSwitchSettleUntilMs) {
    return true;
  }
  if (isActiveSourceLocal()) return false;

  const el = getCurrentPlayerElement();
  if (!el?.src) return false;

  if (activeRemoteBuffering || isNetworkStallActive() || isWatchdogRecovering()) {
    return true;
  }

  // Right after load() / a src swap the element is still at readyState 0..2 and its
  // buffered ranges may be missing or stale from the previous source: always yield.
  if (el.readyState < HAVE_FUTURE_DATA) {
    return true;
  }

  // The active remote track gets the full bandwidth until it is buffered to its end.
  const bufferedAhead = getBufferedAheadSec(el);
  if (bufferedAhead === null) {
    return true;
  }
  const trusted = trustedDurationFor(el);
  const ct = Number.isFinite(el.currentTime) ? el.currentTime : 0;
  const bufferedToEnd =
    trusted > 0 && bufferedAhead > 0 && ct + bufferedAhead >= trusted - PREBUFFER_FULL_BUFFER_END_TOLERANCE_SEC;
  if (bufferedToEnd) {
    return false;
  }

  // Long-track fallback: only when the browser itself stopped loading (e.g. NETWORK_IDLE after
  // capping the buffer) and a comfortable lead is already buffered.
  const browserStoppedLoading = typeof el.networkState === 'number' && el.networkState !== NETWORK_LOADING;
  if (!browserStoppedLoading) {
    return true;
  }
  const minLeadSec = isPrebufferYielded() ? PREBUFFER_IDLE_RESUME_LEAD_SEC : PREBUFFER_IDLE_YIELD_LEAD_SEC;
  return bufferedAhead < minLeadSec;
};

/**
 * A freshly (re)loaded remote <audio> source has no forward buffer yet. Yield background
 * pre-buffering right away so it cannot start in the gap between load() and the first
 * canplay/progress event; syncPrebufferPriority() releases it again for local sources,
 * paused playback, or once the active stream is buffered far enough ahead.
 */
const yieldPrebufferForFreshRemoteLoad = (reason: string): void => {
  if (pausedByUser || hardStopped) return;
  if (isActiveSourceLocal()) return;
  const el = getCurrentPlayerElement();
  if (!el?.src || isPrebufferedBlobUrl(el.src)) return;
  setPrebufferYielded(true, reason, { immediate: true });
};

const isActiveTrackBufferedToEnd = (): boolean => {
  const el = getCurrentPlayerElement();
  if (!el?.src || el.readyState < HAVE_FUTURE_DATA) return false;
  const bufferedAhead = getBufferedAheadSec(el);
  if (bufferedAhead === null || bufferedAhead <= 0) return false;
  const trusted = accurateDurationFor(el);
  const ct = Number.isFinite(el.currentTime) ? el.currentTime : 0;
  return trusted > 0 && ct + bufferedAhead >= trusted - PREBUFFER_FULL_BUFFER_END_TOLERANCE_SEC;
};

export const syncPrebufferPriority = (reason: string): void => {
  if (postSwitchSettleUntilMs > 0 && Date.now() >= postSwitchSettleUntilMs) {
    clearPostSwitchSettle();
    flushDeferredEviction('post-switch-settle');
  }
  const yieldNow = shouldYieldPrebufferForActiveStream();
  const recentStall = lastActiveStallAt > 0 && Date.now() - lastActiveStallAt < 4000;
  const releaseImmediate =
    !yieldNow &&
    !recentStall &&
    (reason === 'post-switch-settle' || isActiveSourceLocal() || isActiveTrackBufferedToEnd());
  setPrebufferYielded(yieldNow, reason, releaseImmediate ? { immediate: true } : undefined);
};

export const resumePrebufferPumpIfStable = (reason: string = 'online'): void => {
  const yieldNow = shouldYieldPrebufferForActiveStream();
  setPrebufferYielded(yieldNow, reason);
  if (!yieldNow) {
    resumePrebufferPump();
  }
};

// Buffer ran dry and nothing moves for this long (or the browser is offline): treat it as
// a dead zone even if the element never pauses or errors.
const waitingStallMs = 20000;
let waitingWatchdogId: number | null = null;
let waitingWatchdogStartPos = 0;

const clearWaitingWatchdog = (): void => {
  if (waitingWatchdogId != null) {
    window.clearTimeout(waitingWatchdogId);
    waitingWatchdogId = null;
  }
};

const armWaitingWatchdog = (element: HTMLAudioElement): void => {
  if (typeof window === 'undefined') return;
  if (isBrowserOffline()) {
    snapshotElementPosition(element);
    beginNetworkStall('offline', lastGoodPositionSec);
    return;
  }
  // Never reset an already-running timer on repeated waiting/stalled events —
  // repeated nudges used to clear and starve this timer forever.
  if (waitingWatchdogId != null) return;
  const startPos = Number.isFinite(element.currentTime) ? element.currentTime : 0;
  waitingWatchdogStartPos = startPos;
  waitingWatchdogId = window.setTimeout(() => {
    waitingWatchdogId = null;
    if (!isActivePlayer(element) || pausedByUser || !element.src || isNetworkStallActive() || isWatchdogRecovering()) {
      return;
    }
    const pos = Number.isFinite(element.currentTime) ? element.currentTime : 0;
    if (element.readyState <= HAVE_CURRENT_DATA && Math.abs(pos - startPos) < 0.5) {
      dlog(`NET buffer empty for ${waitingStallMs / 1000}s (readyState=${element.readyState}) pos=${pos.toFixed(1)}s`);
      beginNetworkStall('stalled', lastGoodPositionSec);
    }
  }, waitingStallMs);
};

const isNetworkPauseFor = (element: HTMLAudioElement, now: number = Date.now()): boolean => {
  const waitingAt = lastWaitingAt.get(element);
  return isNetworkInducedPause({
    offline: isBrowserOffline(),
    stallActive: isNetworkStallActive() || isWatchdogRecovering(),
    mediaErrorCode: element.error?.code ?? null,
    networkState: typeof element.networkState === 'number' ? element.networkState : 0,
    readyState: element.readyState,
    msSinceWaiting: waitingAt ? now - waitingAt : Infinity,
  });
};

const setupPlayerElement = (element: HTMLAudioElement, volumeLevel: number, volumeMuted: boolean): void => {
  pauseElementIntentionally(element);
  element.volume = volumeMuted ? 0 : volumeLevel / 100;
  element.preload = 'auto';

  element.addEventListener('loadstart', () => {
    if (isActivePlayer(element)) {
      onLoadStartCb();
      // A new remote source starts with an empty buffer: background pre-buffering must wait.
      yieldPrebufferForFreshRemoteLoad('loadstart');
      syncPrebufferPriority('loadstart');
    }
  });
  element.addEventListener('canplay', () => {
    if (!isActivePlayer(element)) return;
    applyPendingSeek(element);
    onCanPlayCb();
    syncPrebufferPriority('canplay');
  });
  element.addEventListener('canplaythrough', () => {
    if (!isActivePlayer(element)) return;
    activeRemoteBuffering = false;
    syncPrebufferPriority('canplaythrough');
  });
  element.addEventListener('progress', () => {
    if (!isActivePlayer(element) || isActiveSourceLocal()) return;
    syncPrebufferPriority('progress');
  });
  // A seek requested before metadata (resume mid-song after reload) lands as soon as it can.
  element.addEventListener('loadedmetadata', () => {
    if (!isActivePlayer(element)) return;
    applyPendingSeek(element);
  });
  element.addEventListener('durationchange', () => {
    if (!isActivePlayer(element) || pausedByUser) return;
    const dur = accurateDurationFor(element);
    if (dur > 0) {
      syncHiddenMediaSession(element.currentTime || 0, dur);
      maybeWarmStartNext();
    }
  });
  element.addEventListener('seeked', () => {
    if (!isActivePlayer(element) || pendingSeekSec == null) return;
    // Seeks inside the buffer never fire canplay; clear the target here so a later
    // recovery cannot jump back to an old seek position.
    if (Math.abs((element.currentTime || 0) - pendingSeekSec) <= positionDriftSec) {
      lastGoodPositionSec = pendingSeekSec;
      pendingSeekSec = null;
    }
  });
  element.addEventListener('ended', () => {
    if (!isActivePlayer(element)) return;
    if (pausedByUser) {
      logSuppressedPhantomPlay('audio-ended', `pos=${lastGoodPositionSec.toFixed(1)}s`);
      return;
    }
    // Real EOF, including when tags are a few seconds longer than the file.
    // A collapsed buffer still looks "ended" at a short duration — that one recovers.
    if (elementReachedDecodedEnd(element)) {
      if (isGaplessPrestartedFor(nextTrackSrc) && promotePrestartedStandby('ended')) return;
      if (
        nextTrackSrc &&
        isStandbyReadyFor(nextTrackSrc, { allowCurrentData: true }) &&
        promotePrestartedStandby('ended')
      ) {
        return;
      }
      requestTrackAdvance();
      return;
    }
    // The event means the element thinks it finished. Ignore it only when we
    // already have a mid-track position that is not near the trusted duration
    // (buffer death / dropped connection). Immediate ended at 0 still advances.
    if (lastGoodPositionSec >= 1.5) {
      const trusted = accurateDurationFor(element);
      const pos = Number.isFinite(element.currentTime) ? element.currentTime : lastGoodPositionSec;
      if (trusted <= 0 || pos < trusted - 1.5) {
        cancelActivePrestart('mid-track-ended-recover');
        recoverToSavedPosition(!pausedByUser);
        return;
      }
    }
    if (isGaplessPrestartedFor(nextTrackSrc) && promotePrestartedStandby('ended')) return;
    requestTrackAdvance();
  });
  element.addEventListener('error', (event: Event) => {
    if (!isActivePlayer(element)) return;
    onErrorCb({ event, playerElement: element });
  });
  // Core pause-lock guard: if the browser / OS / vehicle resumes an <audio> element directly
  // (e.g. audio focus returning after Grok or a door/BT event) while paused, immediately re-pause
  // and restore the saved position so playback cannot advance silently or lose position.
  const suppressDirectAudioPlay = (source: 'audio-play' | 'audio-playing'): void => {
    const beforeTime = Number.isFinite(element.currentTime) ? element.currentTime : 0;
    logSuppressedPhantomPlay(source, `pos=${beforeTime.toFixed(1)}s saved=${lastGoodPositionSec.toFixed(1)}s`);
    pauseElementIntentionally(element);
    restorePositionWithoutPlaying(element);
    setMediaSessionPlaybackState('paused');
  };
  element.addEventListener('play', () => {
    if (!isActivePlayer(element)) {
      if (pausedByUser && mediaSessionPausePolicy.pauseLockEnabled) {
        pauseElementIntentionally(element);
      }
      return;
    }
    if (pausedByUser && mediaSessionPausePolicy.pauseLockEnabled) {
      suppressDirectAudioPlay('audio-play');
    }
  });
  element.addEventListener('playing', () => {
    if (!isActivePlayer(element)) {
      if (pausedByUser && mediaSessionPausePolicy.pauseLockEnabled) {
        pauseElementIntentionally(element);
      }
      return;
    }
    if (pausedByUser) {
      if (mediaSessionPausePolicy.pauseLockEnabled) {
        suppressDirectAudioPlay('audio-playing');
      }
      return;
    }
    activeRemoteBuffering = false;
    stopHiddenLoadRecovery();
    clearWaitingWatchdog();
    endNetworkStall('playing');
    syncPrebufferPriority('playing');
    onCanPlayCb();
    ensureAudioKeepAlive();
    if (!trackEndPollId) {
      startTrackEndPolling();
    }
    maybeWarmStartNext();
  });
  element.addEventListener('timeupdate', () => {
    if (!isActivePlayer(element)) return;
    snapshotElementPosition(element);
    if (!element.seeking) retireStalePendingSeek(element.currentTime || 0);
    if (pausedByUser) return;
    const ct = Number.isFinite(element.currentTime) ? element.currentTime : 0;
    noteWatchdogProgressSample(ct, 'native');
    if (waitingWatchdogId != null && ct > waitingWatchdogStartPos + 0.5) {
      clearWaitingWatchdog();
    }
    maybeWarmStartNext();
  });
  element.addEventListener('stalled', () => {
    const now = Date.now();
    lastWaitingAt.set(element, now);
    if (isActivePlayer(element) && isGaplessPrestarted()) {
      markGaplessTransitionDirty('active-stalled');
    }
    if (isActivePlayer(element) && !pausedByUser) {
      activeRemoteBuffering = true;
      lastActiveStallAt = now;
      syncPrebufferPriority('stalled');
      noteWatchdogBufferingEvent('stalled', lastGoodPositionSec);
      armWaitingWatchdog(element);
      ensureHiddenLoadRecovery();
    }
  });
  element.addEventListener('waiting', () => {
    const now = Date.now();
    lastWaitingAt.set(element, now);
    if (isActivePlayer(element) && isGaplessPrestarted()) {
      markGaplessTransitionDirty('active-waiting');
    }
    if (isActivePlayer(element) && !pausedByUser) {
      activeRemoteBuffering = true;
      lastActiveStallAt = now;
      syncPrebufferPriority('waiting');
      noteWatchdogBufferingEvent('waiting', lastGoodPositionSec);
      armWaitingWatchdog(element);
      ensureHiddenLoadRecovery();
    }
  });
  element.addEventListener('suspend', () => {
    if (isActivePlayer(element) && !pausedByUser) {
      ensureHiddenLoadRecovery();
      // The browser finished or paused its download (fully buffered or capped): re-check priority.
      syncPrebufferPriority('suspend');
    }
  });
  element.addEventListener('emptied', () => {
    if (isActivePlayer(element) && !pausedByUser) {
      // After src swap or internal reset, re-arm recovery in background
      ensureHiddenLoadRecovery();
    }
  });
  element.addEventListener('pause', () => {
    if (!isActivePlayer(element) || !element.src || shouldTreatAsTrackEnd(element)) return;

    const markedAt = intentionalPausePending.get(element);
    if (markedAt != null) {
      intentionalPausePending.delete(element);
      if (Date.now() - markedAt < 1000) return;
    }

    if (pausedByUser) return;

    // Dead zone / empty buffer / failed fetch: not a user or Grok pause. Never lock it;
    // the network-stall controller resumes at this position when the connection is back.
    if (isNetworkPauseFor(element)) {
      snapshotElementPosition(element);
      dlog(
        `NET pause treated as network stall (online=${isBrowserOffline() ? 0 : 1} readyState=${element.readyState} networkState=${element.networkState} err=${element.error?.code ?? 0}) pos=${lastGoodPositionSec.toFixed(1)}s`
      );
      beginNetworkStall('pause-while-buffering', lastGoodPositionSec);
      return;
    }

    // External pause (e.g. Grok voice command, phone call, vehicle audio focus loss):
    // lock playback just like a manual pause unless we are inside the brief minimize/track-switch
    // grace window where Tesla auto-pauses background tabs.
    if (mediaSessionPausePolicy.pauseLockEnabled && !isInMinimizePauseGrace()) {
      snapshotElementPosition(element);
      const isHiddenNow = typeof document !== 'undefined' && document.hidden;
      if (isHiddenNow || isRecentBlurOrHide(1500)) {
        triggerInterruptionPause('audio-element-paused-after-blur');
      } else {
        triggerExternalPause('audio element paused outside app');
      }
      return;
    }

    // Tesla (and some Chromium builds) auto-pause media when the browser is
    // minimized. If the user did not pause, aggressively re-assert play over
    // a long window — Tesla often re-pauses several times after hide.
    setMediaSessionPlaying();
    ensureAudioKeepAlive();
    if (pauseReassertTimerIds.length > 0) {
      pauseReassertTimerIds.forEach((id) => window.clearTimeout(id));
      pauseReassertTimerIds = [];
    }
    pauseReassertDelaysMs.forEach((delayMs) => {
      const id = window.setTimeout(() => {
        pauseReassertTimerIds = pauseReassertTimerIds.filter((t) => t !== id);
        if (pausedByUser) return;
        const el = getCurrentPlayerElement();
        if (!el?.src || shouldTreatAsTrackEnd(el)) return;
        if (el.paused || !isElementAudible(el)) {
          ensureActivePlayback();
          ensureHiddenLoadRecovery();
        }
        ensureAudioKeepAlive();
        setMediaSessionPlaying();
      }, delayMs);
      pauseReassertTimerIds.push(id);
    });
  });
};

export const getCurrentPlayerElement = (): HTMLAudioElement | null => {
  return playerElement;
};

const sameSrc = (a: string | null | undefined, b: string | null | undefined): boolean => {
  if (!a || !b) return false;
  if (a === b) return true;
  const ca = getCanonicalSrc(a);
  const cb = getCanonicalSrc(b);
  if (ca && cb && ca === cb) return true;
  try {
    const base = typeof location !== 'undefined' ? location.href : 'http://localhost/';
    return new URL(a, base).href === new URL(b, base).href;
  } catch {
    return false;
  }
};

const ensureStandbyElement = (): HTMLAudioElement | null => {
  if (typeof document === 'undefined') return null;
  if (!standbyElement) {
    standbyElement = document.createElement('audio');
    const volume = playerElement?.volume ?? 1;
    setupPlayerElement(standbyElement, volume * 100, volume === 0);
    if (playerElement) {
      standbyElement.volume = playerElement.volume;
    }
    appendPlayerElement(standbyElement);
  }
  return standbyElement;
};

const swapToStandby = (opts?: { pausePrev?: boolean; deferEvict?: boolean }): boolean => {
  if (!standbyElement) return false;
  const prev = playerElement;
  playerElement = standbyElement;
  standbyElement = prev;
  preloadedSrc = null;
  standbyPrimedSrc = null;
  activeRemoteBuffering = false;
  activeRemoteSrc = getCanonicalSrc(playerElement?.src);
  pinCurrentTrack(activeRemoteSrc, { deferEvict: opts?.deferEvict ?? isPostSwitchSettleActive() });
  const livePos = playerElement && Number.isFinite(playerElement.currentTime) ? playerElement.currentTime : 0;
  lastKnownCurrentTime = livePos;
  lastGoodPositionSec = livePos;
  pendingSeekSec = null;
  lastProgressSampleMs = livePos * 1000;
  lastProgressSampleTime = livePos > 0 ? Date.now() : 0;
  progressHasMoved = livePos > 0;
  clearWaitingWatchdog();
  noteWatchdogPlaybackStart(livePos);
  if (prev) {
    try {
      prev.loop = false;
      if (opts?.pausePrev !== false && !prev.paused) {
        pauseElementIntentionally(prev);
      }
    } catch {
      // ignore
    }
  }
  if (playerElement && playerElement.readyState >= HAVE_CURRENT_DATA) {
    onCanPlayCb();
  }
  return true;
};

const standbyReadyThreshold = (): number => {
  const isHidden = typeof document !== 'undefined' && document.hidden;
  return isHidden ? HAVE_CURRENT_DATA : HAVE_FUTURE_DATA;
};

const isStandbyReadyFor = (
  trackSrc: string | null | undefined,
  opts?: { allowCurrentData?: boolean; allowDeferred?: boolean }
): boolean => {
  if (!trackSrc || !standbyElement || !sameSrc(standbyElement.src, trackSrc)) return false;
  if (standbyElement.error || standbyElement.ended) return false;
  if (standbyElement.preload === 'none' && !opts?.allowDeferred) return false;
  const threshold = opts?.allowCurrentData ? HAVE_CURRENT_DATA : standbyReadyThreshold();
  return standbyElement.readyState >= threshold;
};

const tryAdoptStandby = (trackSrc: string, progress: number, play: boolean, playToken: number): boolean => {
  // At a hard track change, adopt standby even if it was deferred (preload="none") or only has
  // HAVE_CURRENT_DATA — avoids discarding an already-assigned local blob or preload.
  if (!isStandbyReadyFor(trackSrc, { allowCurrentData: true, allowDeferred: true }) || !standbyElement) return false;

  const alreadyPlaying = !standbyElement.paused && !standbyElement.ended;
  const wasDeferred = standbyElement.preload === 'none' || standbyElement.readyState < HAVE_CURRENT_DATA;

  if (!swapToStandby() || !playerElement) return false;

  if (wasDeferred) {
    playerElement.preload = 'auto';
    if (playerElement.readyState < HAVE_CURRENT_DATA) {
      playerElement.load();
    }
  }
  syncPrebufferPriority('standby-swap');

  lastAdvancedToSrc = trackSrc;

  if (progress && !alreadyPlaying) {
    playerElement.currentTime = progress / 1000;
  }

  if (play) {
    if (alreadyPlaying && !playerElement.paused) {
      startTrackEndPolling();
      maybeWarmStartNext();
    } else {
      playWhenReady(playerElement, playToken);
      startHiddenLoadRecovery(playToken);
      if (typeof document !== 'undefined' && document.hidden) {
        attemptElementPlay(playerElement, playToken, 0, () => {
          if (!trackEndPollId) startTrackEndPolling();
        });
      }
    }
  } else {
    stopTrackEndPolling();
    pauseElementIntentionally(playerElement);
  }
  return true;
};

const accurateDurationFor = (element: HTMLAudioElement): number => {
  if (isPrebufferedBlobUrl(element.src) && Number.isFinite(element.duration) && element.duration > 1) {
    return element.duration;
  }
  return trustedDurationFor(element);
};

const remainingMsOf = (element: HTMLAudioElement | null): number => {
  if (!element) return Number.POSITIVE_INFINITY;
  const durationSec = accurateDurationFor(element);
  if (!durationSec || durationSec <= 0 || Number.isNaN(durationSec)) return Number.POSITIVE_INFINITY;
  return (durationSec - element.currentTime) * 1000;
};

const clearStandbyPrestartListeners = (): void => {
  if (standbyPrestartCleanup) {
    const cleanup = standbyPrestartCleanup;
    standbyPrestartCleanup = null;
    cleanup();
  }
};

const clearPostEndedListeners = (): void => {
  if (postEndedCleanup) {
    const cleanup = postEndedCleanup;
    postEndedCleanup = null;
    cleanup();
  }
};

const hadRecentWaitingOrStall = (element: HTMLAudioElement | null, now: number): boolean => {
  if (!element) return false;
  const waitingAt = lastWaitingAt.get(element);
  return waitingAt != null && now - waitingAt <= GAPLESS_ADAPTIVE_OUTLIER_MAX_MS;
};

const attachStandbyPrestartListeners = (element: HTMLAudioElement, handoffId: number): (() => void) => {
  let cleaned = false;
  let playingRemoved = false;

  const removePlaying = () => {
    if (playingRemoved) return;
    playingRemoved = true;
    element.removeEventListener('playing', onStandbyPlaying);
  };

  const cleanup = () => {
    if (cleaned) return;
    cleaned = true;
    removePlaying();
    element.removeEventListener('waiting', onStandbyWaiting);
    element.removeEventListener('stalled', onStandbyStalled);
    element.removeEventListener('error', onStandbyError);
  };

  const onStandbyPlaying = () => {
    if (pausedByUser) return;
    const wasPendingPostEnded = hasPendingGaplessAdaptiveMeasurement(handoffId);
    recordGaplessPrestartPlaying(Date.now(), handoffId);
    removePlaying();
    if (wasPendingPostEnded) {
      if (postEndedCleanup === cleanup) {
        postEndedCleanup = null;
      }
      cleanup();
    }
  };

  const onStandbyDirty = (reason: string) => {
    const wasPendingPostEnded = hasPendingGaplessAdaptiveMeasurement(handoffId);
    markGaplessTransitionDirty(reason, handoffId);
    if (wasPendingPostEnded) {
      if (postEndedCleanup === cleanup) {
        postEndedCleanup = null;
      }
      cleanup();
    }
  };

  const onStandbyWaiting = () => onStandbyDirty('standby-waiting');
  const onStandbyStalled = () => onStandbyDirty('standby-stalled');
  const onStandbyError = () => onStandbyDirty('standby-error');

  element.addEventListener('playing', onStandbyPlaying);
  element.addEventListener('waiting', onStandbyWaiting);
  element.addEventListener('stalled', onStandbyStalled);
  element.addEventListener('error', onStandbyError);

  return cleanup;
};

const cancelActivePrestart = (reason: string, opts?: { preservePostEnded?: boolean }): void => {
  clearStandbyPrestartListeners();
  if (!opts?.preservePostEnded) {
    clearPostEndedListeners();
  }
  cancelGaplessHandoff(reason, opts);
  if (standbyElement && !standbyElement.paused) {
    pauseElementIntentionally(standbyElement);
    try {
      standbyElement.currentTime = 0;
    } catch {
      standbyPrimedSrc = null;
    }
  }
};

const isStandbyLocalBlob = (): boolean => {
  if (!nextTrackSrc) return false;
  if (standbyElement?.src && sameSrc(standbyElement.src, nextTrackSrc)) {
    return isPrebufferedBlobUrl(standbyElement.src);
  }
  return hasPrebufferedTrack(nextTrackSrc);
};

const computeCurrentGaplessLead = (
  hidden: boolean,
  isLocalBlob: boolean = isStandbyLocalBlob()
): GaplessLeadDetails => {
  const refSrc = activeRemoteSrc ?? playerElement?.src ?? null;
  const entry = getPrebufferEntry(refSrc);
  return getGaplessLeadDetails({
    codec: activeTrackCodec,
    contentType: entry?.contentType ?? null,
    src: refSrc,
    hidden,
    isLocalBlob,
  });
};

const maybePrimeStandbyElement = (opts?: { force?: boolean }): boolean => {
  if (!nextTrackSrc || isGaplessPrestarted()) return false;

  const standbyDeferred = Boolean(
    standbyDeferredForSrc && sameSrc(standbyDeferredForSrc, nextTrackSrc) && !hasPrebufferedTrack(nextTrackSrc)
  );
  if (standbyDeferred) return false;

  const playableNextSrc = getPlayableSrc(nextTrackSrc);
  const isLocalBlob = isPrebufferedBlobUrl(playableNextSrc);
  const remainingSec = playerElement ? remainingMsOf(playerElement) / 1000 : Number.POSITIVE_INFINITY;
  const durationSec = playerElement ? accurateDurationFor(playerElement) : expectedDurationSec;
  const primeNow = Boolean(opts?.force) || shouldPrimeStandby(remainingSec, durationSec, { isLocalBlob });

  const standby = ensureStandbyElement();
  if (!standby) return false;

  if (standby.src !== playableNextSrc) {
    preloadedSrc = playableNextSrc;
    standbyPrimedSrc = null;
    standby.loop = false;
    standby.volume = playerElement?.volume ?? standby.volume;
    standby.preload = primeNow ? 'auto' : 'none';
    standby.src = playableNextSrc;
    if (primeNow) {
      standby.load();
      standbyPrimedSrc = playableNextSrc;
      dlog(
        `GAPLESS standby-primed local=${isLocalBlob ? 1 : 0} rem=${Number.isFinite(remainingSec) ? remainingSec.toFixed(1) : '?'}s`
      );
    }
    return primeNow;
  }

  if (!primeNow) return false;

  const alreadyLoadedLocalBlob =
    isLocalBlob &&
    !standby.error &&
    !standby.ended &&
    standby.readyState >= HAVE_FUTURE_DATA &&
    standby.currentTime === 0;

  const needsPrime =
    standbyPrimedSrc !== playableNextSrc ||
    standby.preload === 'none' ||
    Boolean(standby.error) ||
    standby.ended ||
    (standby.paused && standby.currentTime > 0.25);

  if (needsPrime) {
    standby.loop = false;
    standby.volume = playerElement?.volume ?? standby.volume;
    standby.preload = 'auto';
    if (alreadyLoadedLocalBlob) {
      // Standby already decoded/buffered this exact local RAM Blob at t=0 (rs>=3); skip redundant load().
    } else if (
      standby.error ||
      standby.ended ||
      standby.readyState < HAVE_FUTURE_DATA ||
      standbyPrimedSrc !== playableNextSrc
    ) {
      standby.load();
    } else if (standby.paused && standby.currentTime > 0.25) {
      try {
        standby.currentTime = 0;
      } catch {
        standby.load();
      }
    }
    standbyPrimedSrc = playableNextSrc;
    dlog(
      `GAPLESS standby-primed local=${isLocalBlob ? 1 : 0} rem=${Number.isFinite(remainingSec) ? remainingSec.toFixed(1) : '?'}s${alreadyLoadedLocalBlob ? ' reused=1' : ''}`
    );
  }
  return true;
};

const promotePrestartedStandby = (trigger: GaplessPromotionTrigger, opts?: { suppressAdvance?: boolean }): boolean => {
  if (pausedByUser || !standbyElement) return false;

  const prestartedInfo = getPrestartedInfo();
  const targetSrc = prestartedInfo?.remoteSrc ?? nextTrackSrc;
  if (!targetSrc || !sameSrc(standbyElement.src, targetSrc)) return false;

  const now = Date.now();
  const handoffId = prestartedInfo?.handoffId;
  const dirtyAtSeam = hadRecentWaitingOrStall(playerElement, now) || hadRecentWaitingOrStall(standbyElement, now);

  const deltaMs = completeGaplessPromotion({
    trigger,
    now,
    dirty: dirtyAtSeam,
    onPendingExpired: () => {
      clearPostEndedListeners();
    },
  });

  if (handoffId != null && hasPendingGaplessAdaptiveMeasurement(handoffId)) {
    clearPostEndedListeners();
    postEndedCleanup = standbyPrestartCleanup;
    standbyPrestartCleanup = null;
  } else {
    clearStandbyPrestartListeners();
    clearPostEndedListeners();
  }
  const promotedCodec = nextTrackCodec;
  const promotedDurationSec = nextTrackDurationSec;
  const promotedExpectedDurationSec = resolveTrustedDurationSec(standbyElement.duration || 0, promotedDurationSec);
  const deferEvict = !isShortTrackDuration(promotedExpectedDurationSec);

  // On natural `ended`, `prev` is already stopped — never call pause()/load() at the seam.
  // Defer previous-blob eviction until post-switch settle completes (while within budget).
  if (!swapToStandby({ pausePrev: trigger !== 'ended', deferEvict }) || !playerElement) return false;

  activeRemoteSrc = getCanonicalSrc(targetSrc);
  activeTrackCodec = promotedCodec;
  expectedDurationSec = promotedExpectedDurationSec;
  if (nextTrackSrc && sameSrc(nextTrackSrc, targetSrc)) {
    nextTrackSrc = null;
  }
  nextTrackCodec = null;
  nextTrackDurationSec = 0;
  justPromotedElement = playerElement;
  justPromotedSrc = targetSrc;
  progressHasMoved = true;

  armPostSwitchSettle(expectedDurationSec, true);
  syncPrebufferPriority('gapless-promote');
  stopHiddenLoadRecovery();
  endNetworkStall('gapless-promote');

  if (playerElement.paused && !pausedByUser) {
    clearIntentionalPauseMark(playerElement);
    void Promise.resolve(playerElement.play()).catch(() => null);
  }

  const livePos = Number.isFinite(playerElement.currentTime) ? playerElement.currentTime : 0;
  setMediaSessionPlaying();
  syncHiddenMediaSession(livePos, expectedDurationSec > 0 ? expectedDurationSec : undefined, { force: true });
  ensureAudioKeepAlive();
  onCanPlayCb();

  dlog(`GAPLESS promoted trigger=${trigger} delta=${deltaMs ?? 0}ms dur=${expectedDurationSec.toFixed(2)}s`);

  lastAdvancedToSrc = targetSrc;
  if (!opts?.suppressAdvance && !advanceFired) {
    requestTrackAdvance();
  }
  if (!trackEndPollId) {
    startTrackEndPolling();
  }
  return true;
};

const triggerGaplessPrestart = (
  remainingSec: number,
  leadInfo: GaplessLeadDetails,
  isHidden: boolean,
  isLocalBlob: boolean
): boolean => {
  if (pausedByUser || !standbyElement || !nextTrackSrc || isGaplessPrestarted()) return false;

  const generation = gaplessGeneration;
  const targetSrc = nextTrackSrc;
  const next = standbyElement;
  const now = Date.now();
  const leadSec = leadInfo.leadSec;

  clearStandbyPrestartListeners();
  clearPostEndedListeners();

  next.loop = false;
  next.volume = playerElement?.volume ?? next.volume;
  clearIntentionalPauseMark(next);
  if (next.currentTime > 0.05) {
    try {
      next.currentTime = 0;
    } catch {
      // ignore
    }
  }

  const refSrc = activeRemoteSrc ?? playerElement?.src ?? null;
  const entry = getPrebufferEntry(refSrc);
  const handoffId = markGaplessPrestarted({
    remoteSrc: targetSrc,
    remainingSec,
    leadSec,
    codec: activeTrackCodec,
    contentType: entry?.contentType ?? null,
    isLocalBlob,
    hidden: isHidden,
    bucket: leadInfo.bucket,
    dirty: hadRecentWaitingOrStall(playerElement, now) || hadRecentWaitingOrStall(next, now),
    now,
  });
  standbyPrestartCleanup = attachStandbyPrestartListeners(next, handoffId);
  setMediaSessionPlaying();
  ensureAudioKeepAlive();

  dlog(
    `GAPLESS prestart lead=${leadInfo.leadMs.toFixed(1)}ms rem=${Math.round(Math.max(0, remainingSec) * 1000)}ms codec=${activeTrackCodec ?? 'auto'} local=${isLocalBlob ? 1 : 0} hidden=${isHidden ? 1 : 0} adaptive=${leadInfo.adaptive ? 1 : 0}`
  );

  const onPlayResolved = () => {
    if (pausedByUser) {
      cancelActivePrestart('paused-during-prestart');
      return;
    }
    if (!next.paused && !next.ended && (isGaplessPrestartedFor(targetSrc) || next === playerElement)) {
      const wasPendingPostEnded = hasPendingGaplessAdaptiveMeasurement(handoffId);
      recordGaplessPrestartPlaying(Date.now(), handoffId);
      if (wasPendingPostEnded) {
        clearPostEndedListeners();
      }
    }
    if (generation !== gaplessGeneration || !isGaplessPrestartedFor(targetSrc)) {
      if (next !== playerElement) pauseElementIntentionally(next);
      return;
    }
    if (playerElement && (playerElement.ended || isPromotionFallbackDue())) {
      promotePrestartedStandby(playerElement.ended ? 'ended' : 'eof-fallback');
    }
  };

  if (!next.paused && !next.ended) {
    onPlayResolved();
  } else {
    Promise.resolve(next.play())
      .then(onPlayResolved)
      .catch(() => {
        if (hasPendingGaplessAdaptiveMeasurement(handoffId)) {
          markGaplessTransitionDirty('prestart-play-rejected', handoffId);
          clearPostEndedListeners();
        }
        if (generation === gaplessGeneration && isGaplessPrestartedFor(targetSrc)) {
          cancelActivePrestart('prestart-play-rejected');
        }
      });
  }

  // Safety fallback in case a heavily throttled hidden Tesla tab delays/drops `ended`.
  armPromotionFallback(Math.max(0, remainingSec * 1000) + GAPLESS_PROMOTION_FALLBACK_GRACE_MS, () => {
    if (pausedByUser || generation !== gaplessGeneration || !isGaplessPrestartedFor(targetSrc)) return;
    promotePrestartedStandby('eof-fallback');
  });

  return true;
};

const checkNearEndAndPrestart = (): void => {
  if (pausedByUser || !isGaplessEnabled() || !playerElement || !nextTrackSrc) {
    disarmNearEndMonitor();
    return;
  }

  if (isGaplessPrestarted()) {
    if (playerElement.ended || isPromotionFallbackDue()) {
      promotePrestartedStandby(playerElement.ended ? 'ended' : 'eof-fallback');
    }
    return;
  }

  const durationSec = accurateDurationFor(playerElement);
  if (!durationSec || durationSec <= 0) {
    disarmNearEndMonitor();
    return;
  }

  const currentSec = Number.isFinite(playerElement.currentTime) ? playerElement.currentTime : 0;
  const remainingSec = durationSec - currentSec;

  if (!shouldWatchNearEnd(remainingSec, durationSec)) {
    disarmNearEndMonitor();
    return;
  }

  maybePrimeStandbyElement();

  if (!isStandbyReadyFor(nextTrackSrc)) {
    return;
  }

  const isHidden = typeof document !== 'undefined' && document.hidden;
  const isLocalBlob = isStandbyLocalBlob();
  const leadInfo = computeCurrentGaplessLead(isHidden, isLocalBlob);
  const leadSec = leadInfo.leadSec;

  if (isReadyToPrestart(remainingSec, leadSec)) {
    const hasPlayed = currentSec > 0.2 || playerElement.ended;
    if (hasPlayed && (!playerElement.paused || remainingSec <= 0 || playerElement.ended)) {
      triggerGaplessPrestart(remainingSec, leadInfo, isHidden, isLocalBlob);
    }
    return;
  }

  armNearEndMonitor({
    remainingSec,
    leadSec,
    hidden: isHidden,
    onCheck: checkNearEndAndPrestart,
  });
};

export const setNextTrack = (
  trackSrc: string | null,
  opts?: { deferStandbyUntilPrebuffered?: boolean; codec?: string | null; durationMs?: number }
): void => {
  if (!sameSrc(nextTrackSrc, trackSrc)) {
    gaplessGeneration += 1;
    cancelActivePrestart('next-changed', { preservePostEnded: true });
  }
  nextTrackSrc = trackSrc;
  if (opts?.codec !== undefined) {
    nextTrackCodec = opts.codec;
  }
  if (opts?.durationMs !== undefined) {
    nextTrackDurationSec = opts.durationMs > 0 ? opts.durationMs / 1000 : 0;
  }
  if (!trackSrc) {
    preloadedSrc = null;
    standbyPrimedSrc = null;
    standbyDeferredForSrc = null;
    nextTrackCodec = null;
    nextTrackDurationSec = 0;
    cancelActivePrestart('next-cleared', { preservePostEnded: true });
    if (standbyElement && standbyElement.paused && standbyElement.src) {
      try {
        standbyElement.removeAttribute('src');
        standbyElement.load();
      } catch {
        // ignore
      }
    }
    return;
  }

  // When trackPrebuffer is actively fetching this exact URL into a local Blob,
  // avoid double-downloading the full FLAC concurrently on standby <audio>.
  if (opts?.deferStandbyUntilPrebuffered && !hasPrebufferedTrack(trackSrc)) {
    standbyDeferredForSrc = getCanonicalSrc(trackSrc);
    return;
  }

  standbyDeferredForSrc = null;
  maybePrimeStandbyElement();
  checkNearEndAndPrestart();
};

/**
 * Configure single-track pre-buffering for the active queue window (current + next 1 track).
 */
export const setUpcomingTracks = (
  currentSrc: string | null,
  upcomingSrcs: string[],
  nextSrcOverride?: string | null,
  meta?: { currentCodec?: string | null; nextCodec?: string | null; nextDurationMs?: number }
): void => {
  if (meta?.currentCodec !== undefined) {
    activeTrackCodec = meta.currentCodec;
  }
  const firstNext = nextSrcOverride !== undefined ? nextSrcOverride : (upcomingSrcs[0] ?? null);
  const firstWillPrebuffer = Boolean(
    firstNext && typeof fetch === 'function' && upcomingSrcs.some((src) => sameSrc(src, firstNext))
  );
  setNextTrack(firstNext, {
    deferStandbyUntilPrebuffered: firstWillPrebuffer,
    codec: meta?.nextCodec ?? null,
    durationMs: meta?.nextDurationMs ?? 0,
  });
  syncPrebufferPriority('queue-window');
  setQueueWindow({
    currentSrc: currentSrc ?? activeRemoteSrc,
    upcomingSrcs,
    deferEvict: isPostSwitchSettleActive(),
    onTrackBuffered: (remoteSrc, _entry) => {
      // Once Track +1 finishes downloading, attach its local Blob to standby (deferred mid-song,
      // primed automatically inside the final 10s or immediately for short tracks <= 15s).
      if (nextTrackSrc && sameSrc(remoteSrc, nextTrackSrc)) {
        standbyDeferredForSrc = null;
        maybePrimeStandbyElement();
        checkNearEndAndPrestart();
      }
    },
    onTrackFailed: (remoteSrc) => {
      // If fetch() failed (e.g. CORS on a remote server), fall back to direct <audio> standby preload.
      if (nextTrackSrc && sameSrc(remoteSrc, nextTrackSrc)) {
        standbyDeferredForSrc = null;
        maybePrimeStandbyElement();
        checkNearEndAndPrestart();
      }
    },
  });
};

export const setGaplessEnabled = (value: boolean): void => {
  setGaplessEngineEnabled(value);
  if (!value) {
    cancelActivePrestart('disabled');
  } else {
    maybeWarmStartNext();
  }
};

export const isGaplessActive = (): boolean =>
  Boolean(isGaplessEnabled() && (isGaplessPrestarted() || isNearEndMonitoring()));

export const getGaplessSnapshot = (): GaplessStateSnapshot => {
  const isHidden = typeof document !== 'undefined' && document.hidden;
  const leadInfo = playerElement?.src ? computeCurrentGaplessLead(isHidden) : null;
  return getGaplessControllerSnapshot({
    activeSrc: activeRemoteSrc,
    standbyReadySrc:
      nextTrackSrc && isStandbyReadyFor(nextTrackSrc, { allowCurrentData: true })
        ? getCanonicalSrc(nextTrackSrc)
        : null,
    leadMs: leadInfo?.leadMs ?? null,
    activeBucket: leadInfo?.bucket ?? null,
  });
};

export const getGaplessDebugState = (): GaplessStateSnapshot => getGaplessSnapshot();

export { clearPrebuffer, getPrebufferStats, isGaplessEnabled, resumePrebufferPump };

export const hasActiveSource = (): boolean => Boolean(playerElement?.src && !playerElement.error);

export const isActiveSourceLocal = (): boolean =>
  Boolean(playerElement?.src && isPrebufferedBlobUrl(playerElement.src));

export const getWatchdogAudioState = (): {
  hasSource: boolean;
  isLocal: boolean;
  paused: boolean;
  ended: boolean;
  seeking: boolean;
  readyState: number;
  currentTimeSec: number;
} => {
  const el = getCurrentPlayerElement();
  return {
    hasSource: Boolean(el?.src),
    isLocal: Boolean(el?.src && isPrebufferedBlobUrl(el.src)),
    paused: Boolean(el?.paused),
    ended: Boolean(el?.ended),
    seeking: Boolean(el?.seeking),
    readyState: el?.readyState ?? 0,
    currentTimeSec: el && Number.isFinite(el.currentTime) ? el.currentTime : 0,
  };
};

export const maybeWarmStartNext = (): void => {
  if (pausedByUser || !nextTrackSrc || !playerElement) return;

  // If standby already pre-started, wait for natural `ended` (or EOF fallback deadline).
  if (isGaplessPrestarted()) {
    if (playerElement.ended || isPromotionFallbackDue()) {
      promotePrestartedStandby(playerElement.ended ? 'ended' : 'eof-fallback');
    }
    return;
  }

  maybePrimeStandbyElement();

  const remaining = remainingMsOf(playerElement);
  const isHidden = typeof document !== 'undefined' && document.hidden;
  const standbyReady = isStandbyReadyFor(nextTrackSrc);

  if (isHidden && remaining <= hiddenLoopGuardRemainingMs && remaining > 0 && !standbyReady) {
    playerElement.loop = true;
  }

  // Any backward jump while looping is the wrap. A throttled Tesla timer often
  // skips the old "previous sample was inside the last 3s" window.
  const current = playerElement.currentTime || 0;
  const wrapped = Boolean(playerElement.loop && lastKnownCurrentTime > 1 && current + 0.5 < lastKnownCurrentTime);

  lastKnownCurrentTime = current;

  if (wrapped) {
    playerElement.loop = false;
    if (standbyReady && promotePrestartedStandby('eof-fallback')) {
      return;
    }
    requestTrackAdvance();
    return;
  }

  if (!isGaplessEnabled()) return;

  checkNearEndAndPrestart();
};

// ======================================================================
// AUDIO CONTEXT + SILENT-LOOP KEEP-ALIVE
// ======================================================================

const getAudioContextCtor = (): typeof AudioContext | null => {
  if (typeof window === 'undefined') return null;
  return (
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext ||
    null
  );
};

const createPlaybackAudioContext = (Ctor: typeof AudioContext): AudioContext => {
  try {
    // Use 'playback' buffer sizing so keep-alive never forces Chromium's audio stack into tiny interactive buffers.
    return new Ctor({ latencyHint: 'playback' });
  } catch {
    return new Ctor();
  }
};

export const SILENT_LOOP_SAMPLE_RATE = 48000;
export const SILENT_LOOP_DURATION_SEC = 60;
const SILENT_LOOP_FREQ_HZ = 20;

/**
 * 60-second mono 16-bit PCM WAV at 48 kHz with near-zero (-72 dBFS) 20 Hz content.
 * Cuts loop-wrap seeks/pipeline flushes from ~4x/sec (0.25s WAV) to 1x/min (240x fewer)
 * and matches native 48 kHz Linux/Tesla hardware output without 8 kHz resampling.
 */
export const buildNearSilentLoopWavBuffer = (): ArrayBuffer => {
  const sampleRate = SILENT_LOOP_SAMPLE_RATE;
  const numSamples = sampleRate * SILENT_LOOP_DURATION_SEC;
  const dataSize = numSamples * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, dataSize, true);

  // Extremely quiet 20 Hz sine wave: 1200 exact cycles in 60s -> zero-crossing seamless wrap.
  // Compute one cycle (2400 samples) and replicate via exponential doubling (~<1 ms).
  const samplesPerCycle = sampleRate / SILENT_LOOP_FREQ_HZ;
  const cycleBytes = samplesPerCycle * 2;
  for (let i = 0; i < samplesPerCycle; i++) {
    const sample = Math.round(Math.sin((2 * Math.PI * i) / samplesPerCycle) * 8); // ~ -72 dBFS
    view.setInt16(44 + i * 2, sample, true);
  }
  const pcmBytes = new Uint8Array(buffer, 44, dataSize);
  let filled = cycleBytes;
  while (filled < dataSize) {
    const copyLen = Math.min(filled, dataSize - filled);
    pcmBytes.set(pcmBytes.subarray(0, copyLen), filled);
    filled += copyLen;
  }

  return buffer;
};

/** Near-silent 60s WAV object URL — inaudible but not pure digital silence. */
const buildNearSilentLoopObjectUrl = (): string => {
  const blob = new Blob([buildNearSilentLoopWavBuffer()], { type: 'audio/wav' });
  return URL.createObjectURL(blob);
};

const bindAudioContextStateHandler = (ctx: AudioContext): void => {
  if (keepAliveStateHandler) {
    try {
      ctx.removeEventListener('statechange', keepAliveStateHandler);
    } catch {
      // ignore
    }
  }
  lastAudioKeepAliveCtxState = ctx.state;
  keepAliveStateHandler = () => {
    const prevState = lastAudioKeepAliveCtxState;
    const nextState = ctx.state;
    lastAudioKeepAliveCtxState = nextState;
    dlog(`AUDIO-CTX keepAlive statechange ${prevState ?? 'unknown'}->${nextState} paused=${pausedByUser ? 1 : 0}`);

    const isOsInterrupt =
      nextState === ('interrupted' as AudioContextState) ||
      (nextState === 'suspended' && prevState === 'running' && !isInMinimizePauseGrace());

    if (isOsInterrupt) {
      if (!pausedByUser && !hardStopped && mediaSessionPausePolicy.pauseLockEnabled && Boolean(playerElement?.src)) {
        cancelActivePrestart(`audio-context-${nextState}`);
        if (playerElement) {
          snapshotElementPosition(playerElement);
          pauseElementIntentionally(playerElement);
        }
        triggerInterruptionPause(`audio-context-${nextState}`);
        return;
      }
      if (nextState === ('interrupted' as AudioContextState)) {
        return;
      }
    }

    if (nextState === 'running' && (prevState === ('interrupted' as AudioContextState) || prevState === 'suspended')) {
      notifyAudioContextRunning();
    }

    if (pausedByUser && !shouldHoldKeepAliveWhilePaused()) return;
    if (nextState === 'suspended') {
      void ctx.resume().catch(() => null);
    }
  };
  ctx.addEventListener('statechange', keepAliveStateHandler);
};

const ensureWebAudioKeepAlive = (): void => {
  const Ctor = getAudioContextCtor();
  if (!Ctor) return;

  try {
    if (!audioKeepAliveCtx || audioKeepAliveCtx.state === 'closed') {
      audioKeepAliveOsc = null;
      audioKeepAliveGain = null;
      audioKeepAliveCtx = createPlaybackAudioContext(Ctor);
      bindAudioContextStateHandler(audioKeepAliveCtx);
    }

    const isHidden = typeof document !== 'undefined' && document.hidden;
    const pauseSource = getPauseSource();
    const suppressHiddenContextWake =
      isHidden && pausedByUser && (pauseSource === 'interruption' || pauseSource === 'lifecycle');
    if (
      !suppressHiddenContextWake &&
      (audioKeepAliveCtx.state === 'suspended' ||
        (!pausedByUser && audioKeepAliveCtx.state === ('interrupted' as AudioContextState)))
    ) {
      void audioKeepAliveCtx.resume().catch(() => null);
    }

    if (!audioKeepAliveOsc && audioKeepAliveCtx) {
      audioKeepAliveOsc = audioKeepAliveCtx.createOscillator();
      audioKeepAliveGain = audioKeepAliveCtx.createGain();
      // Near-silent but non-zero so the audio pipeline stays claimed.
      audioKeepAliveGain.gain.value = 0.00015;
      audioKeepAliveOsc.frequency.value = 20;
      audioKeepAliveOsc.type = 'sine';
      audioKeepAliveOsc.connect(audioKeepAliveGain);
      audioKeepAliveGain.connect(audioKeepAliveCtx.destination);
      audioKeepAliveOsc.start();
    } else if (audioKeepAliveGain && audioKeepAliveCtx && audioKeepAliveCtx.state === 'running') {
      // Micro-nudge gain infrequently (30s) and clear past timeline events so Chromium's
      // AudioParamTimeline does not grow unboundedly across long drives.
      const wallNow = Date.now();
      if (wallNow - lastKeepAliveGainNudgeAt >= keepAliveGainNudgeMs) {
        lastKeepAliveGainNudgeAt = wallNow;
        const g = audioKeepAliveGain.gain;
        const now = audioKeepAliveCtx.currentTime;
        try {
          g.cancelScheduledValues?.(0);
          g.setValueAtTime(0.00015, now);
          g.linearRampToValueAtTime(0.0002, now + 0.02);
          g.linearRampToValueAtTime(0.00015, now + 0.05);
        } catch {
          g.value = 0.00015;
        }
      }
    }
  } catch {
    // AudioContext may be blocked until a user gesture; ignore.
  }
};

const ensureSilentLoopKeepAlive = (): void => {
  if (typeof document === 'undefined') return;

  try {
    if (silentLoopElement && silentLoopElement.src && !silentLoopElement.paused && !silentLoopElement.ended) {
      return;
    }
    if (!silentLoopElement) {
      if (!silentLoopObjectUrl) {
        silentLoopObjectUrl = buildNearSilentLoopObjectUrl();
      }
      silentLoopElement = document.createElement('audio');
      silentLoopElement.setAttribute('playsinline', 'true');
      silentLoopElement.setAttribute('webkit-playsinline', 'true');
      silentLoopElement.setAttribute('aria-hidden', 'true');
      silentLoopElement.loop = true;
      silentLoopElement.preload = 'auto';
      // Keep independent of user volume; inaudible content only.
      silentLoopElement.volume = 0.01;
      silentLoopElement.src = silentLoopObjectUrl;

      const container = ensurePlayerContainer();
      if (container && silentLoopElement.parentNode !== container) {
        container.appendChild(silentLoopElement);
      }
    }

    if (silentLoopElement.paused) {
      void Promise.resolve(silentLoopElement.play()).catch(() => null);
    }
  } catch {
    // ignore — silent loop is best-effort
  }
};

const startKeepAliveHealthWatch = (): void => {
  if (keepAliveHealthId != null || typeof window === 'undefined') return;
  keepAliveHealthId = window.setInterval(() => {
    if (pausedByUser && !shouldHoldKeepAliveWhilePaused()) {
      stopKeepAliveHealthWatch();
      return;
    }
    ensureWebAudioKeepAlive();
    ensureSilentLoopKeepAlive();
    if (pausedByUser && mediaSessionPausePolicy.keepMediaSessionOnManualPause) {
      syncHiddenMediaSession();
    }
  }, keepAliveHealthMs);
};

const stopKeepAliveHealthWatch = (): void => {
  if (keepAliveHealthId != null) {
    window.clearInterval(keepAliveHealthId);
    keepAliveHealthId = null;
  }
};

const keepAliveDebugState = (): string => {
  const ac = audioKeepAliveCtx ? `ac=${audioKeepAliveCtx.state}` : 'ac=none';
  const silent = silentLoopElement
    ? `silent=${silentLoopElement.paused ? 'paused' : 'playing'} src=${silentLoopElement.src ? 1 : 0}`
    : 'silent=none';
  return `${ac} ${silent}`;
};

const holdAudioKeepAliveForPause = (): void => {
  if (mediaSessionPausePolicy.keepSilentKeepAlivePlayingOnPause) {
    ensureWebAudioKeepAlive();
    ensureSilentLoopKeepAlive();
    startKeepAliveHealthWatch();
    dlog(`keep-alive held playing during pause ${keepAliveDebugState()}`);
    return;
  }

  stopKeepAliveHealthWatch();
  try {
    silentLoopElement?.pause();
  } catch {
    // ignore
  }
  dlog(`keep-alive paused in place (no close, no src reset) ${keepAliveDebugState()}`);
};

export const ensureAudioKeepAlive = (): void => {
  if (typeof window === 'undefined' || hardStopped) return;
  if (pausedByUser && !shouldHoldKeepAliveWhilePaused()) return;
  const isHidden = typeof document !== 'undefined' && document.hidden;
  const pauseSource = getPauseSource();
  if (isHidden && pausedByUser && (pauseSource === 'interruption' || pauseSource === 'lifecycle')) {
    return;
  }

  ensureWebAudioKeepAlive();
  ensureSilentLoopKeepAlive();
  startKeepAliveHealthWatch();
};

export const resumeAudioContexts = async (): Promise<void> => {
  if (audioKeepAliveCtx && audioKeepAliveCtx.state !== 'closed' && audioKeepAliveCtx.state !== 'running') {
    try {
      await audioKeepAliveCtx.resume();
    } catch {
      // ignore — may require focus/gesture
    }
  }
};

export const stopAudioKeepAlive = (): void => {
  stopKeepAliveHealthWatch();

  try {
    if (audioKeepAliveOsc) {
      audioKeepAliveOsc.stop();
      audioKeepAliveOsc.disconnect();
    }
  } catch {
    // ignore
  }
  try {
    audioKeepAliveGain?.disconnect();
  } catch {
    // ignore
  }
  if (audioKeepAliveCtx && keepAliveStateHandler) {
    try {
      audioKeepAliveCtx.removeEventListener('statechange', keepAliveStateHandler);
    } catch {
      // ignore
    }
  }
  keepAliveStateHandler = null;
  try {
    void audioKeepAliveCtx?.close();
  } catch {
    // ignore
  }
  audioKeepAliveOsc = null;
  audioKeepAliveGain = null;
  audioKeepAliveCtx = null;
  lastAudioKeepAliveCtxState = null;

  try {
    if (silentLoopElement) {
      silentLoopElement.pause();
      silentLoopElement.removeAttribute('src');
      silentLoopElement.load();
      silentLoopElement.remove();
    }
  } catch {
    // ignore
  }
  silentLoopElement = null;
  if (silentLoopObjectUrl) {
    try {
      URL.revokeObjectURL(silentLoopObjectUrl);
    } catch {
      // ignore
    }
    silentLoopObjectUrl = null;
  }
};

const samplePlaybackProgress = (element: HTMLAudioElement): void => {
  const progressMs = element.currentTime * 1000;
  const now = Date.now();
  if (progressMs !== lastProgressSampleMs) {
    if (lastProgressSampleTime > 0) {
      progressHasMoved = true;
    }
    lastProgressSampleMs = progressMs;
    lastProgressSampleTime = now;
  } else if (lastProgressSampleTime === 0) {
    lastProgressSampleMs = progressMs;
    lastProgressSampleTime = now;
  }
};

const isProgressAdvancing = (): boolean => {
  if (!progressHasMoved || lastProgressSampleTime === 0) return false;
  // Wider window when hidden: Tesla throttles timers heavily when minimized, so
  // samples may arrive every few seconds even while audio is still advancing.
  const isHidden = typeof document !== 'undefined' && document.hidden;
  const stallMs = isHidden ? progressStallMsHidden : progressStallMsVisible;
  return Date.now() - lastProgressSampleTime < stallMs;
};

const isElementAudible = (element: HTMLAudioElement): boolean => {
  if (element.paused || element.ended) return false;

  samplePlaybackProgress(element);

  const isHidden = typeof document !== 'undefined' && document.hidden;
  if (!isHidden) return true;

  // Accept HAVE_CURRENT_DATA while progress advances — waiting for
  // HAVE_ENOUGH_DATA in a throttled background tab often never succeeds.
  return (
    element.readyState >= HAVE_FUTURE_DATA ||
    isProgressAdvancing() ||
    (element.readyState >= HAVE_CURRENT_DATA && progressHasMoved)
  );
};

const trustedDurationFor = (element: HTMLAudioElement): number =>
  resolveTrustedDurationSec(element.duration || 0, expectedDurationSec);

const snapshotElementPosition = (element: HTMLAudioElement | null): void => {
  if (!element) return;
  const timeSec = element.currentTime;
  if (!Number.isFinite(timeSec) || timeSec < 0) return;

  const trusted = trustedDurationFor(element);
  // Ignore a jump-to-end caused by a collapsed buffer or dropped stream.
  if (trusted > 0 && timeSec >= trusted - 0.15 && lastGoodPositionSec + 2 < trusted) {
    return;
  }
  // Ignore a reset to 0 while we already have a real mid-track position.
  if (timeSec < 0.25 && lastGoodPositionSec > 1.5) return;

  lastGoodPositionSec = timeSec;
};

const retireStalePendingSeek = (currentTime: number): void => {
  if (pendingSeekSec == null) return;
  // Playback has moved on. A later canplay must not jump back to the old seek.
  if (currentTime > pendingSeekSec + positionDriftSec) {
    pendingSeekSec = null;
  }
};

const applyPendingSeek = (element: HTMLAudioElement): void => {
  if (pendingSeekSec == null) return;
  const target = pendingSeekSec;
  const current = element.currentTime || 0;
  retireStalePendingSeek(current);
  if (pendingSeekSec == null) return;

  if (Math.abs(current - target) > positionDriftSec) {
    try {
      element.currentTime = target;
    } catch {
      return;
    }
  }
  if (Math.abs((element.currentTime || 0) - target) <= positionDriftSec) {
    pendingSeekSec = null;
    lastGoodPositionSec = target;
  }
};

const elementReachedDecodedEnd = (element: HTMLAudioElement): boolean =>
  endedAtDecodedDuration({
    ended: element.ended,
    elementDurationSec: element.duration,
    positionSec: Number.isFinite(element.currentTime) ? element.currentTime : lastGoodPositionSec,
    expectedDurationSec,
    lastGoodPositionSec,
  });

const shouldTreatAsTrackEnd = (element: HTMLAudioElement): boolean => {
  if (isElementAtTrackEnd(element)) return true;
  if (!element.ended) return false;
  // Broken/empty files fire ended immediately — still advance so playback does not stall.
  if (!progressHasMoved && lastGoodPositionSec < 1.5) return true;
  const trusted = trustedDurationFor(element);
  return trusted > 0 && element.currentTime >= trusted - 1.5;
};

const isElementAtTrackEnd = (element: HTMLAudioElement): boolean => {
  const trusted = accurateDurationFor(element);
  const progressMs = (Number.isFinite(element.currentTime) ? element.currentTime : 0) * 1000;
  const durationMs = trusted * 1000;

  if (element.ended) {
    return elementReachedDecodedEnd(element);
  }

  if (!durationMs || durationMs <= 0 || Number.isNaN(durationMs)) return false;
  // A brand-new (or just-swapped) element can report a tiny/stale duration.
  // Never treat the first 1.5s as "ended" unless the element itself did.
  if (progressMs < minPlayedBeforeEndMs) return false;

  // Never cut off an actively playing element 80ms early: let the native `ended`
  // event fire so the finishing track plays 100% of its samples. Only treat
  // `duration - 80ms` as stuck track-end when Tesla paused the element at EOF
  // without emitting `ended`, or after a pre-started handoff passed its deadline.
  if (!element.paused) {
    return isGaplessPrestarted() && isPromotionFallbackDue();
  }

  return progressMs >= durationMs - trackEndEpsilonMs;
};

export const recoverToSavedPosition = (
  play: boolean = true,
  opts?: { force?: boolean; minSeekDriftSec?: number }
): void => {
  const element = getCurrentPlayerElement();
  if (!element?.src) return;
  if (pausedByUser && !play) return;
  if (shouldTreatAsTrackEnd(element)) return;

  retireStalePendingSeek(element.currentTime || 0);
  const target = pendingSeekSec != null ? pendingSeekSec : lastGoodPositionSec;
  const needsReload = Boolean(opts?.force || element.ended || element.error || element.readyState < 1);

  // During a dead zone the stall controller owns reloads (with backoff). Reloading from
  // every 250 ms poll would hammer a dead connection and reset the buffer each time.
  if (needsReload && isNetworkStallActive() && !opts?.force) return;

  if (needsReload) {
    const playToken = ++activePlayToken;
    const src = element.src;
    element.src = src;
    element.load();
    syncPrebufferPriority('recovery-reload');
    if (target > 0) {
      pendingSeekSec = target;
      try {
        element.currentTime = target;
      } catch {
        // applied on canplay
      }
    }
    if (play && !pausedByUser) {
      playWhenReady(element, playToken);
      startHiddenLoadRecovery(playToken);
    }
    return;
  }

  const seekDriftSec = opts?.minSeekDriftSec ?? positionDriftSec;
  if (target > 0 && Math.abs((element.currentTime || 0) - target) > seekDriftSec) {
    try {
      element.currentTime = target;
    } catch {
      pendingSeekSec = target;
    }
  }

  if (pendingSeekSec != null && Math.abs((element.currentTime || 0) - target) <= positionDriftSec) {
    pendingSeekSec = null;
  }

  if (play && !pausedByUser) {
    playWhenReady(element, activePlayToken);
  }
};

// ======================================================================
// TRACK ADVANCE GUARD
// ======================================================================

export const setAdvanceLatchKey = (_key: string): void => {
  advanceFired = false;
};

export const resetTrackAdvanceLatch = (): void => {
  advanceFired = false;
};

export const setTrackEndedCallback = (handler: (() => void) | null): void => {
  onTrackEndedCallback = handler;
};

export const requestTrackAdvance = (): void => {
  if (pausedByUser) {
    logSuppressedPhantomPlay('auto-advance', `pos=${lastGoodPositionSec.toFixed(1)}s`);
    return;
  }
  if (advanceFired) return;

  advanceFired = true;
  lastAdvancedToSrc = nextTrackSrc;
  stopTrackEndPolling();
  // Keep silent audio pipeline open across the cold-load gap so Tesla does not
  // drop Bluetooth/media focus while the next track buffers.
  ensureAudioKeepAlive();
  onTrackEndedCallback?.();
};

// ======================================================================
// VARIOUS PLAYER FUNCTIONS
// ======================================================================

const stopHiddenLoadRecovery = (): void => {
  if (hiddenLoadRecoveryId) {
    window.clearInterval(hiddenLoadRecoveryId);
    hiddenLoadRecoveryId = null;
  }
  if (hiddenLoadRecoveryTimeoutId) {
    window.clearTimeout(hiddenLoadRecoveryTimeoutId);
    hiddenLoadRecoveryTimeoutId = null;
  }
};

const startHiddenLoadRecovery = (playToken: number): void => {
  stopHiddenLoadRecovery();
  if (typeof document === 'undefined' || !document.hidden || pausedByUser) return;

  hiddenLoadRecoveryToken = playToken;

  const tick = () => {
    if (pausedByUser || playToken !== activePlayToken || playToken !== hiddenLoadRecoveryToken) {
      stopHiddenLoadRecovery();
      return;
    }

    const element = getCurrentPlayerElement();
    if (!element?.src) return;

    const durationSec = element.duration || 0;
    syncHiddenMediaSession(element.currentTime || 0, durationSec > 0 ? durationSec : undefined);
    ensureAudioKeepAlive();

    if (isElementAudible(element)) {
      stopHiddenLoadRecovery();
      if (!trackEndPollId) {
        startTrackEndPolling();
      }
      return;
    }

    ensureActivePlayback();
  };

  tick();
  hiddenLoadRecoveryId = window.setInterval(tick, hiddenLoadRecoveryMs);
  hiddenLoadRecoveryTimeoutId = window.setTimeout(() => {
    if (pausedByUser || playToken !== activePlayToken || playToken !== hiddenLoadRecoveryToken) {
      stopHiddenLoadRecovery();
      return;
    }

    const element = getCurrentPlayerElement();
    if (!element?.src || isElementAudible(element)) {
      stopHiddenLoadRecovery();
      return;
    }

    // Re-arm instead of stopping — Tesla can throttle background tabs for minutes.
    startHiddenLoadRecovery(playToken);
  }, hiddenLoadRecoveryMaxMs);
};

export const isHiddenLoadRecoveryActive = (): boolean => hiddenLoadRecoveryId !== null;

export const ensureHiddenLoadRecovery = (): void => {
  if (typeof document === 'undefined' || !document.hidden || pausedByUser) return;

  const element = getCurrentPlayerElement();
  if (!element?.src || isElementAudible(element)) return;

  if (!isHiddenLoadRecoveryActive()) {
    startHiddenLoadRecovery(activePlayToken);
  }
};

export const unload = (opts?: { preserveKeepAlive?: boolean; keepMediaSessionPaused?: boolean }): void => {
  console.log('%c--- player - unload ---', 'color:#a18507');
  clearPendingPlaybackRecoveryTimers();
  clearPendingPlayReady();
  clearPostSwitchSettle();
  cancelActivePrestart('unload');
  stopHiddenLoadRecovery();
  clearWaitingWatchdog();
  resetMediaSessionPositionState();
  if (!opts?.preserveKeepAlive) {
    resetWatchdog('unload');
  }
  if (!opts?.preserveKeepAlive) {
    clearPrebuffer('unload');
    stopAudioKeepAlive();
  }
  if (playerElement) {
    playerElement.loop = false;
    pauseElementIntentionally(playerElement);
    playerElement.src = '';
    playerElement.load();
  }
  if (standbyElement) {
    standbyElement.loop = false;
    pauseElementIntentionally(standbyElement);
    standbyElement.src = '';
    standbyElement.load();
  }
  activeRemoteSrc = null;
  activeTrackCodec = null;
  standbyDeferredForSrc = null;
  activeRemoteBuffering = false;
  lastActiveStallAt = 0;
  justPromotedElement = null;
  justPromotedSrc = null;
  nextTrackSrc = null;
  nextTrackCodec = null;
  nextTrackDurationSec = 0;
  preloadedSrc = null;
  standbyPrimedSrc = null;
  lastKnownCurrentTime = 0;
  lastGoodPositionSec = 0;
  expectedDurationSec = 0;
  pendingSeekSec = null;
  lastAdvancedToSrc = null;
  advanceFired = false;
  hiddenPlayFailCount = 0;
  stopTrackEndPolling();
  if (!opts?.preserveKeepAlive) {
    setMediaSessionPlaybackState(opts?.keepMediaSessionPaused ? 'paused' : 'none');
  }
};

const setMediaSessionPlaying = (): void => {
  if (!pausedByUser) {
    setMediaSessionPlaybackState('playing');
  }
};

const applyMediaSessionPosition = (
  playbackState: MediaSessionPlaybackState,
  positionSec?: number,
  durationSec?: number,
  opts?: { force?: boolean }
): void => {
  if (!('mediaSession' in navigator)) return;

  const stateChanged = setMediaSessionPlaybackState(playbackState);

  const element = getCurrentPlayerElement();
  const position = positionSec ?? element?.currentTime ?? 0;
  const duration = durationSec ?? (element ? accurateDurationFor(element) : 0);

  setMediaSessionPositionState(playbackState, position, duration, {
    force: Boolean(opts?.force) || stateChanged,
  });
};

export const syncHiddenMediaSession = (
  positionSec?: number,
  durationSec?: number,
  opts?: { force?: boolean }
): void => {
  if (!('mediaSession' in navigator) || hardStopped) return;
  if (pausedByUser) {
    if (!mediaSessionPausePolicy.keepMediaSessionOnManualPause) return;
    applyMediaSessionPosition('paused', positionSec, durationSec, opts);
    return;
  }
  applyMediaSessionPosition('playing', positionSec, durationSec, opts);
};

const attemptElementPlay = (
  element: HTMLAudioElement,
  playToken: number,
  attempt: number,
  onSuccess: () => void
): void => {
  if (pausedByUser || playToken !== activePlayToken) return;

  setMediaSessionPlaying();
  ensureAudioKeepAlive();
  clearIntentionalPauseMark(element);

  if (!element.paused && !element.ended) {
    hiddenPlayFailCount = 0;
    onSuccess();
    return;
  }

  // Some environments / mocks return void from play(); normalize to a Promise.
  Promise.resolve(element.play())
    .then(() => {
      if (playToken !== activePlayToken) return;
      hiddenPlayFailCount = 0;
      onSuccess();
    })
    .catch(() => {
      if (pausedByUser || playToken !== activePlayToken) return;

      hiddenPlayFailCount += 1;
      const maxRetries = typeof document !== 'undefined' && document.hidden ? hiddenPlayMaxRetries : 1;
      const retryDelay = typeof document !== 'undefined' && document.hidden ? hiddenPlayRetryMs : playRetryMs;

      if (attempt < maxRetries) {
        window.setTimeout(() => attemptElementPlay(element, playToken, attempt + 1, onSuccess), retryDelay);
        return;
      }

      if (typeof document !== 'undefined' && document.hidden && hiddenPlayFailCount >= hiddenPlayReloadThreshold) {
        // Hard reload mid-track often kills Tesla media focus. Only do it near
        // the start of a track (or before progress has moved).
        const progressMs = (element.currentTime || 0) * 1000;
        if (!progressHasMoved || progressMs < midTrackReloadGuardMs) {
          reloadElementAndPlay(element, playToken, onSuccess);
        } else {
          // Soft recovery: keep trying play() without destroying the buffer.
          hiddenPlayFailCount = Math.floor(hiddenPlayReloadThreshold / 2);
          window.setTimeout(() => attemptElementPlay(element, playToken, 0, onSuccess), hiddenPlayRetryMs);
        }
      }
    });
};

const reloadElementAndPlay = (element: HTMLAudioElement, playToken: number, onSuccess: () => void): void => {
  const src = element.src;
  if (!src || pausedByUser || playToken !== activePlayToken) return;

  const savedTime = element.currentTime;
  // Avoid full load() when we already have a position mid-track — it resets the
  // network pipeline and can leave Tesla silent until the next user gesture.
  if (savedTime * 1000 >= midTrackReloadGuardMs && progressHasMoved) {
    hiddenPlayFailCount = 0;
    attemptElementPlay(element, playToken, 0, onSuccess);
    return;
  }

  hiddenPlayFailCount = 0;
  element.load();
  if (savedTime > 0) {
    element.currentTime = savedTime;
  }

  const startAfterReady = () => {
    if (pausedByUser || playToken !== activePlayToken) return;
    attemptElementPlay(element, playToken, 0, onSuccess);
  };

  if (element.readyState >= HAVE_FUTURE_DATA) {
    startAfterReady();
  } else {
    // Guard against the element never becoming ready (e.g. Tesla background
    // tab throttling the network). Without this, the once:true listener would
    // never fire and playback would stay dead after a transient error burst.
    let started = false;
    let fallbackTimerId: number | null = null;
    const guardedStart = () => {
      if (started) return;
      started = true;
      if (fallbackTimerId != null) {
        window.clearTimeout(fallbackTimerId);
        fallbackTimerId = null;
      }
      element.removeEventListener('canplay', guardedStart);
      element.removeEventListener('loadeddata', guardedStart);
      startAfterReady();
    };
    element.addEventListener('canplay', guardedStart, { once: true });
    element.addEventListener('loadeddata', guardedStart, { once: true });
    fallbackTimerId = window.setTimeout(() => {
      fallbackTimerId = null;
      if (started) return;
      if (pausedByUser || playToken !== activePlayToken) return;
      // Force a play attempt even if canplay never fired.
      guardedStart();
    }, reloadReadyTimeoutMs);
  }
};

const startPlaybackWithRetry = (element: HTMLAudioElement, playToken: number): void => {
  const onPlaySuccess = () => {
    if (playToken !== activePlayToken) return;
    if (isElementAudible(element)) {
      stopHiddenLoadRecovery();
      startTrackEndPolling();
    } else if (typeof document !== 'undefined' && document.hidden) {
      // play() resolved but element not yet considered audible — keep recovery.
      ensureHiddenLoadRecovery();
      if (!trackEndPollId) startTrackEndPolling();
    }
  };

  attemptElementPlay(element, playToken, 0, onPlaySuccess);
};

// Start playback once the element is ready, but never block forever: a Tesla
// background tab can throttle the network so that canplay/canplaythrough never
// fire. Without the timeout fallback the once:true listeners would linger and
// playback would die, which is the "music stops after a few songs" symptom.
//
// When hidden we wait only for canplay / HAVE_CURRENT_DATA — canplaythrough
// often never fires under background network throttling.
const beginPlaybackWhenReady = (element: HTMLAudioElement, playToken: number, onStart: () => void): void => {
  const isHidden = typeof document !== 'undefined' && document.hidden;
  const readyThreshold = isHidden ? HAVE_CURRENT_DATA : HAVE_FUTURE_DATA;
  const readyEvent = isHidden ? 'canplay' : 'canplay';

  if (element.readyState >= readyThreshold) {
    onStart();
    return;
  }

  // Avoid attaching duplicate canplay listeners / 2s fallback timers for the same load
  // (e.g. loadTrack() followed immediately by nudgeActivePlayback()).
  if (pendingPlayReadyElement === element && pendingPlayReadyToken === playToken) {
    return;
  }
  pendingPlayReadyElement = element;
  pendingPlayReadyToken = playToken;

  let started = false;
  let fallbackTimerId: number | null = null;
  const clearPending = () => {
    if (fallbackTimerId != null) {
      window.clearTimeout(fallbackTimerId);
      fallbackTimerId = null;
    }
    if (pendingPlayReadyElement === element && pendingPlayReadyToken === playToken) {
      clearPendingPlayReady();
    }
  };
  const guardedStart = () => {
    if (started || pausedByUser || playToken !== activePlayToken) {
      clearPending();
      return;
    }
    started = true;
    clearPending();
    element.removeEventListener(readyEvent, guardedStart);
    element.removeEventListener('canplay', guardedStart);
    element.removeEventListener('loadeddata', guardedStart);
    element.removeEventListener('canplaythrough', guardedStart);
    onStart();
  };

  element.addEventListener(readyEvent, guardedStart, { once: true });
  if (isHidden) {
    element.addEventListener('loadeddata', guardedStart, { once: true });
    // Also accept canplaythrough if it happens to fire first.
    element.addEventListener('canplaythrough', guardedStart, { once: true });
  }

  fallbackTimerId = window.setTimeout(() => {
    fallbackTimerId = null;
    if (started || pausedByUser || playToken !== activePlayToken) {
      clearPending();
      return;
    }
    // Force a start attempt even if the ready event was never emitted.
    started = true;
    clearPending();
    element.removeEventListener(readyEvent, guardedStart);
    element.removeEventListener('canplay', guardedStart);
    element.removeEventListener('loadeddata', guardedStart);
    element.removeEventListener('canplaythrough', guardedStart);
    onStart();
  }, reloadReadyTimeoutMs);
};

const playWhenReady = (element: HTMLAudioElement, playToken: number): void => {
  beginPlaybackWhenReady(element, playToken, () => startPlaybackWithRetry(element, playToken));
};

export const setManualPause = (paused: boolean, source: PauseSource = 'user'): void => {
  if (paused) {
    clearPendingPlaybackRecoveryTimers();
    cancelNetworkStall(`pause-${source}`);
    clearWaitingWatchdog();
    resetWatchdog(`pause-${source}`);
    notifyPause(source);
  }
  if (paused && hardStopped) {
    pausedByUser = true;
    engagePauseLock(source);
    return;
  }
  if (!paused) {
    hardStopped = false;
    pausedByUser = false;
    clearPauseLock('manual-unpause');
    return;
  }
  if (paused && pausedByUser) {
    engagePauseLock(source);
    if (mediaSessionPausePolicy.keepMediaSessionOnManualPause) {
      syncHiddenMediaSession();
    }
    dlog(
      `MS pause already held source=${getPauseSource() ?? source} ${describeMediaSessionPausePolicy()} ${keepAliveDebugState()}`
    );
    return;
  }

  pausedByUser = true;
  engagePauseLock(source);
  gaplessGeneration += 1;
  clearPostSwitchSettle();
  flushDeferredEviction(`pause-${source}`);
  cancelActivePrestart(`pause-${source}`);
  stopHiddenLoadRecovery();
  stopTrackEndPolling();
  if (playerElement) playerElement.loop = false;
  if (source === 'init') {
    setMediaSessionPlaybackState('paused');
    return;
  }
  if (source === 'lifecycle' || source === 'interruption') {
    holdAudioKeepAliveForPause();
    syncHiddenMediaSession();
    setMediaSessionPlaybackState('paused');
    dlog(`MS pause ${source} hold ${describeMediaSessionPausePolicy()} ${keepAliveDebugState()}`);
    return;
  }
  if (mediaSessionPausePolicy.keepMediaSessionOnManualPause) {
    holdAudioKeepAliveForPause();
    syncHiddenMediaSession();
    dlog(`MS pause hold source=${source} ${describeMediaSessionPausePolicy()} ${keepAliveDebugState()}`);
  } else {
    stopAudioKeepAlive();
    setMediaSessionPlaybackState('paused');
    dlog(`MS pause tore down keep-alive source=${source} ${describeMediaSessionPausePolicy()}`);
  }
};

subscribeMediaSessionPausePolicy(() => {
  if (!pausedByUser || hardStopped) return;
  if (mediaSessionPausePolicy.keepMediaSessionOnManualPause) {
    holdAudioKeepAliveForPause();
    syncHiddenMediaSession();
    dlog(`MS policy applied while paused ${describeMediaSessionPausePolicy()} ${keepAliveDebugState()}`);
    return;
  }
  stopAudioKeepAlive();
  setMediaSessionPlaybackState('paused');
  dlog(`MS policy tore down keep-alive while paused ${describeMediaSessionPausePolicy()}`);
});

export const loadTrack = (
  trackSrc: string,
  progress: number = 0,
  play: boolean = true,
  durationMs: number = 0,
  opts?: { forceReload?: boolean; codec?: string | null }
): void => {
  console.log('%c--- player - loadTrack ---', 'color:#a18507');
  const forceReload = Boolean(opts?.forceReload);
  const incomingCodec = opts?.codec ?? null;
  gaplessGeneration += 1;
  clearPendingPlayReady();
  stopHiddenLoadRecovery();
  clearWaitingWatchdog();
  resetTrackAdvanceLatch();
  hiddenPlayFailCount = 0;
  const wasJustPromoted =
    !forceReload &&
    justPromotedElement !== null &&
    justPromotedElement === playerElement &&
    sameSrc(justPromotedSrc, trackSrc) &&
    Boolean(playerElement && !playerElement.error);
  justPromotedElement = null;
  justPromotedSrc = null;

  const playToken = ++activePlayToken;

  if (play) {
    hardStopped = false;
    lastTrackStartAt = Date.now();
    clearIntentionalPauseMark(playerElement);
    setMediaSessionPlaying();
    ensureAudioKeepAlive();
  } else {
    resetWatchdog('load-paused');
  }

  // Fast-path 1: Dual-<audio> gapless ALREADY promoted this exact track on `ended`!
  // Zero src swap, zero load(), zero pause/seek — keep audio streaming completely undisturbed.
  if (wasJustPromoted && playerElement) {
    if (incomingCodec) activeTrackCodec = incomingCodec;
    if (durationMs > 0 && expectedDurationSec <= 0) {
      expectedDurationSec = durationMs / 1000;
      if (isShortTrackDuration(expectedDurationSec)) {
        clearPostSwitchSettle();
        flushDeferredEviction('short-track');
        syncPrebufferPriority('short-track');
      }
    }
    activeRemoteSrc = getCanonicalSrc(trackSrc);
    pinCurrentTrack(trackSrc, { deferEvict: play && isPostSwitchSettleActive() });
    lastAdvancedToSrc = trackSrc;
    if (progress > 0) {
      playerElement.currentTime = progress / 1000;
      lastGoodPositionSec = progress / 1000;
      pendingSeekSec = null;
    }
    if (play) {
      endNetworkStall('gapless-promoted-load');
      onCanPlayCb();
      if (playerElement.paused) {
        playWhenReady(playerElement, playToken);
        startHiddenLoadRecovery(playToken);
      } else if (!trackEndPollId) {
        startTrackEndPolling();
      }
      maybeWarmStartNext();
    } else {
      clearPostSwitchSettle();
      flushDeferredEviction('load-paused');
      pauseElementIntentionally(playerElement);
      stopTrackEndPolling();
    }
    return;
  }

  // Fast-path 2: Track +1 was ALREADY pre-started on standby <audio> during the final lead window
  // (e.g. manual skip or race right before `ended`) -> promote immediately without double-start!
  if (
    !forceReload &&
    play &&
    progress === 0 &&
    isGaplessPrestartedFor(trackSrc) &&
    standbyElement &&
    sameSrc(standbyElement.src, trackSrc) &&
    !standbyElement.error
  ) {
    if (incomingCodec) nextTrackCodec = incomingCodec;
    if (durationMs > 0) nextTrackDurationSec = durationMs / 1000;
    if (promotePrestartedStandby('direct-adopt', { suppressAdvance: true })) {
      justPromotedElement = null;
      justPromotedSrc = null;
      return;
    }
  }

  cancelActivePrestart('load-track');
  lastProgressSampleMs = 0;
  lastProgressSampleTime = 0;
  progressHasMoved = false;
  lastKnownCurrentTime = 0;
  expectedDurationSec = durationMs > 0 ? durationMs / 1000 : 0;
  lastGoodPositionSec = progress > 0 ? progress / 1000 : 0;
  pendingSeekSec = progress > 0 ? progress / 1000 : null;
  lastAdvancedToSrc = trackSrc;
  activeRemoteSrc = getCanonicalSrc(trackSrc);
  activeTrackCodec = incomingCodec;
  activeRemoteBuffering = false;
  armPostSwitchSettle(expectedDurationSec, play);
  pinCurrentTrack(trackSrc, { deferEvict: isPostSwitchSettleActive() });

  if (play) {
    noteWatchdogPlaybackStart(lastGoodPositionSec, { isRecoveryReload: forceReload });
  }

  if (playerElement) {
    playerElement.loop = false;
  }

  const startHtmlAudioLoad = (srcToPlay: string, shouldStartPlay: boolean = play) => {
    if (!playerElement) return;
    // NOTE: intentionally no explicit pause() before src swap on auto-next.
    // Assigning src aborts current playback; explicit pause() + load() can
    // extend the silent gap and make Tesla drop Bluetooth audio focus.
    playerElement.preload = 'auto';
    playerElement.src = srcToPlay;
    playerElement.load();
    yieldPrebufferForFreshRemoteLoad('load-track');
    syncPrebufferPriority('load-track');
    if (progress) {
      playerElement.currentTime = progress / 1000;
    }
    if (shouldStartPlay && !pausedByUser) {
      playWhenReady(playerElement, playToken);
      startHiddenLoadRecovery(playToken);
      // Immediate play attempt in addition to ready-wait — some Chromium builds
      // buffer more reliably once play() has been requested.
      if (typeof document !== 'undefined' && document.hidden) {
        attemptElementPlay(playerElement, playToken, 0, () => {
          if (!trackEndPollId) startTrackEndPolling();
        });
      }
    } else {
      stopTrackEndPolling();
    }
  };

  const prebuffered = !forceReload ? getPrebufferEntry(trackSrc) : null;
  const brokenBlob = Boolean(forceReload && playerElement?.error && isPrebufferedBlobUrl(playerElement.src));
  const playableSrc = brokenBlob ? trackSrc : prebuffered ? prebuffered.blobUrl : getPlayableSrc(trackSrc);
  if (prebuffered) {
    dlog(`PREBUF hit slot=current size=${(prebuffered.bytes / (1024 * 1024)).toFixed(1)}MB mode=dual-audio`);
  }

  // Same src already active & healthy — avoid reloading unless explicitly forced.
  if (
    !forceReload &&
    playerElement &&
    sameSrc(playerElement.src, trackSrc) &&
    !playerElement.ended &&
    !playerElement.error
  ) {
    if (progress) {
      playerElement.currentTime = progress / 1000;
      lastGoodPositionSec = progress / 1000;
    }
    if (play) {
      if (playerElement.paused) {
        playWhenReady(playerElement, playToken);
        startHiddenLoadRecovery(playToken);
      } else if (!trackEndPollId) {
        startTrackEndPolling();
      }
      maybeWarmStartNext();
    } else {
      stopTrackEndPolling();
    }
    return;
  }

  if (!forceReload && tryAdoptStandby(trackSrc, progress, play, playToken)) {
    // The adopted standby element may still be a remote stream that is not buffered far ahead.
    yieldPrebufferForFreshRemoteLoad('standby-adopt');
    syncPrebufferPriority('standby-adopt');
    return;
  }

  startHtmlAudioLoad(playableSrc);
};

export const pause = (source: PauseSource = 'user'): void => {
  clearPendingPlayReady();
  clearPostSwitchSettle();
  flushDeferredEviction(`pause-${source}`);
  cancelActivePrestart(`pause-${source}`);
  snapshotElementPosition(playerElement);
  activeRemoteBuffering = false;
  setManualPause(true, source);
  pauseElementIntentionally(playerElement);
  pauseElementIntentionally(standbyElement);
  syncPrebufferPriority('pause');
};

/**
 * Hard stop / exit signal (the Stop button): end playback,
 * drop the stream connection on both elements, tear down the silent keep-alive, and
 * arm the timed exit pause-lock. Media Session metadata and `playbackState = 'paused'`
 * stay intact (without silent noise running) so a later single tap on the Tesla card
 * can resume once the exit lock expires; position and queue are preserved.
 */
export const hardStop = (): void => {
  snapshotElementPosition(playerElement);
  const savedPositionSec = lastGoodPositionSec;
  const savedExpectedDurationSec = expectedDurationSec;

  pausedByUser = true;
  hardStopped = true;
  clearPendingPlaybackRecoveryTimers();
  notifyPause('exit');
  cancelNetworkStall('stop');
  clearWaitingWatchdog();
  resetWatchdog('stop');
  clearMediaSessionPauseOrigin();
  activePlayToken += 1;
  engagePauseLock('exit');
  clearPrebuffer('stop');
  unload({ keepMediaSessionPaused: true });
  lastGoodPositionSec = savedPositionSec;
  expectedDurationSec = savedExpectedDurationSec;
  pendingSeekSec = savedPositionSec > 0 ? savedPositionSec : null;
  [playerElement, standbyElement].forEach((element) => {
    if (!element) return;
    element.removeAttribute('src');
    element.load();
  });
  setMediaSessionPlaybackState('paused');
  const lockMs = exitLockRemainingMs();
  const lockInfo = lockMs > 0 ? `${Math.round(lockMs / 1000)}s` : 'off';
  dlog(
    `EXIT-SIGNAL STOP hard: stream released, keep-alive stopped, mediaSession=paused, pauseLock=${lockInfo} pos=${savedPositionSec.toFixed(1)}s ${keepAliveDebugState()}`
  );
};

export const isHardStopped = (): boolean => hardStopped;

export const resume = (reason: string = 'user-play'): void => {
  pausedByUser = false;
  hardStopped = false;
  clearMediaSessionPauseOrigin();
  clearPauseLock(reason);
  clearIntentionalPauseMark(playerElement);
  noteWatchdogPlaybackStart(getPlaybackProgressMs() / 1000);
  syncPrebufferPriority('resume');
  dlog(
    `MS/player resume reason=${reason} ${describeMediaSessionPausePolicy()} ${keepAliveDebugState()} active=${playerElement?.paused ? 'paused' : 'playing'}`
  );
  setMediaSessionPlaybackState('playing');
  ensureAudioKeepAlive();
  if (playerElement) {
    recoverToSavedPosition(true);
    if (playerElement.paused) {
      Promise.resolve(playerElement.play())
        .then(() => {
          startTrackEndPolling();
          maybeWarmStartNext();
        })
        .catch((_error: any) => {
          // Resume can be rejected when the element is not ready yet (common
          // after a long Tesla background freeze). Re-arm hidden load recovery so
          // the keep-alive poll can bring playback back instead of leaving it dead.
          recoverToSavedPosition(true);
          ensureHiddenLoadRecovery();
        });
    } else if (!trackEndPollId) {
      startTrackEndPolling();
    }
  }
};

export const clearManualPauseFlag = (reason: string = 'user-play'): void => {
  pausedByUser = false;
  hardStopped = false;
  clearMediaSessionPauseOrigin();
  clearPauseLock(reason);
};

export const isManualPause = (): boolean => pausedByUser;

export const isPlaybackExpected = (): boolean => !pausedByUser;

export const isAtTrackEnd = (): boolean => Boolean(playerElement && shouldTreatAsTrackEnd(playerElement));

/**
 * Single conservative soft recovery for a hung native stream: pause()+play() at the saved
 * position without calling load(), preserving the buffer and Tesla Bluetooth focus.
 */
export const softRecoverFromStall = (): void => {
  if (pausedByUser || hardStopped) return;
  const element = getCurrentPlayerElement();
  if (!element?.src || shouldTreatAsTrackEnd(element)) return;

  snapshotElementPosition(element);
  setMediaSessionPlaying();
  ensureAudioKeepAlive();
  if (!element.paused) {
    pauseElementIntentionally(element);
  }
  recoverToSavedPosition(true);
  if (typeof document !== 'undefined' && document.hidden) {
    ensureHiddenLoadRecovery();
  }
};

export const ensureActivePlayback = (): void => {
  if (pausedByUser) return;

  const element = getCurrentPlayerElement();
  if (!element?.src) return;

  setMediaSessionPlaying();
  ensureAudioKeepAlive();

  if (shouldTreatAsTrackEnd(element)) {
    if (isGaplessPrestartedFor(nextTrackSrc) && promotePrestartedStandby('eof-fallback')) return;
    requestTrackAdvance();
    return;
  }

  // While the network-stall or hang-watchdog controller owns backoff retries, do not
  // hammer play()/pause() on every keep-alive tick.
  if (isNetworkStallActive() || isWatchdogRecovering()) {
    return;
  }

  if (element.ended || element.error) {
    recoverToSavedPosition(true);
    return;
  }

  if (element.paused) {
    const onPlaySuccess = () => startTrackEndPolling();
    beginPlaybackWhenReady(element, activePlayToken, () =>
      attemptElementPlay(element, activePlayToken, 0, onPlaySuccess)
    );
    return;
  }

  if (!trackEndPollId) {
    startTrackEndPolling();
  }
};

export const restart = (): void => {
  pausedByUser = false;
  hardStopped = false;
  clearMediaSessionPauseOrigin();
  clearPauseLock('user-restart');
  clearIntentionalPauseMark(playerElement);
  cancelActivePrestart('restart');
  lastGoodPositionSec = 0;
  pendingSeekSec = null;
  noteWatchdogPlaybackStart(0);
  if (playerElement) {
    try {
      playerElement.currentTime = 0;
    } catch {
      pendingSeekSec = 0;
    }
    playerElement.play().catch((_error: any) => null);
  }
};

export const setVolume = (volumeLevel: number): void => {
  const volume = volumeLevel / 100;
  if (playerElement) {
    playerElement.volume = volume;
  }
  if (standbyElement) {
    standbyElement.volume = volume;
  }
};

export const setProgress = (progress: number): void => {
  const target = Math.max(0, progress / 1000);
  cancelActivePrestart('seek');
  if (!playerElement) return;
  lastGoodPositionSec = target;
  pendingSeekSec = target;
  noteWatchdogSeek(target);
  const readyState = playerElement.readyState;
  try {
    playerElement.currentTime = target;
  } catch {
    // applied on loadedmetadata / canplay
  }
  // Seeked within the buffer (or the element already reports the target): nothing pending.
  if (
    readyState >= 1 &&
    Math.abs((playerElement.currentTime || 0) - target) <= positionDriftSec &&
    !playerElement.seeking
  ) {
    pendingSeekSec = null;
  }
  syncPrebufferPriority('seek');
  maybeWarmStartNext();
  dlog(
    `SEEK native target=${target.toFixed(1)}s paused=${playerElement.paused ? 1 : 0} readyState=${readyState}${pendingSeekSec != null ? ' pending' : ''}`
  );
};

/** Seek target that has not landed yet, in seconds (`null` when none). */
export const getPendingSeekSec = (): number | null => pendingSeekSec;

export const getCurrentProgress = (): number => {
  if (!playerElement) return 0;
  return getPlaybackProgressMs() / 1000;
};

export const getCurrentDuration = (): number => {
  if (!playerElement) return expectedDurationSec || 0;
  return accurateDurationFor(playerElement);
};

const startTrackEndPolling = (): void => {
  stopTrackEndPolling();
  trackEndPollMsCurrent = trackEndPollMs;

  const tick = () => {
    if (pausedByUser) {
      stopTrackEndPolling();
      return;
    }

    const element = getCurrentPlayerElement();
    if (!element || advanceFired) {
      if (typeof window === 'undefined') return;
      trackEndPollId = window.setTimeout(tick, trackEndPollMsCurrent);
      return;
    }

    maybeWarmStartNext();

    const remaining = remainingMsOf(element);
    trackEndPollMsCurrent =
      Number.isFinite(remaining) && remaining <= nearEndPollRemainingMs ? trackEndNearEndPollMs : trackEndPollMs;

    // Also check when paused: Tesla may leave the element paused at track end.
    if (isElementAtTrackEnd(element)) {
      if (isGaplessPrestartedFor(nextTrackSrc) && promotePrestartedStandby(element.ended ? 'ended' : 'eof-fallback')) {
        return;
      }
      requestTrackAdvance();
      return;
    }

    if (element.paused && !pausedByUser && element.src) {
      ensureActivePlayback();
    }

    if (typeof window === 'undefined') return;
    trackEndPollId = window.setTimeout(tick, trackEndPollMsCurrent);
  };

  trackEndPollId = window.setTimeout(tick, trackEndPollMsCurrent);
};

const stopTrackEndPolling = (): void => {
  if (trackEndPollId) {
    window.clearTimeout(trackEndPollId);
    window.clearInterval(trackEndPollId);
    trackEndPollId = null;
  }
};

export const runBackgroundPlaybackTick = (): void => {
  if (pausedByUser) return;

  const element = getCurrentPlayerElement();
  if (!element || advanceFired || !element.src) return;

  ensureAudioKeepAlive();
  maybeWarmStartNext();

  if (shouldTreatAsTrackEnd(element)) {
    if (isGaplessPrestartedFor(nextTrackSrc) && promotePrestartedStandby(element.ended ? 'ended' : 'eof-fallback')) {
      return;
    }
    requestTrackAdvance();
    return;
  }

  if (element.ended || element.error) {
    recoverToSavedPosition(true);
    return;
  }

  samplePlaybackProgress(element);

  if (!isNetworkStallActive() && !isWatchdogRecovering() && (element.paused || !isElementAudible(element))) {
    ensureActivePlayback();
    if (typeof document !== 'undefined' && document.hidden) {
      ensureHiddenLoadRecovery();
    }
  }

  if (typeof document !== 'undefined' && document.hidden) {
    const durationSec = accurateDurationFor(element);
    syncHiddenMediaSession(element.currentTime || 0, durationSec > 0 ? durationSec : undefined);
  }
};

export const nudgeActivePlayback = (): void => {
  if (pausedByUser) return;
  const element = getCurrentPlayerElement();
  if (element && !element.paused && !element.ended && !element.error && isElementAudible(element)) {
    return;
  }
  ensureActivePlayback();
};

export const isActivePlaybackAudible = (): boolean => {
  const element = getCurrentPlayerElement();
  return Boolean(element && isElementAudible(element));
};

export const wasPlaybackRecentlyActive = (windowMs: number = 1500): boolean => {
  if (isActivePlaybackAudible()) return true;
  const element = getCurrentPlayerElement();
  if (!element || element.paused || element.ended || element.error) return false;
  samplePlaybackProgress(element);
  return lastProgressSampleTime > 0 && Date.now() - lastProgressSampleTime <= windowMs;
};

export const getPlaybackProgressMs = (): number => {
  const element = getCurrentPlayerElement();
  if (!element) return 0;
  const live = Number.isFinite(element.currentTime) ? element.currentTime * 1000 : 0;
  const saved = lastGoodPositionSec * 1000;
  if (live < 500 && saved > 1500) return saved;
  const trustedMs = element ? accurateDurationFor(element) * 1000 : expectedDurationSec * 1000;
  if (trustedMs > 0 && saved + 2000 < trustedMs && live >= trustedMs - 150) return saved;
  if (live > 0) {
    lastGoodPositionSec = live / 1000;
    return live;
  }
  return saved;
};

/**
 * Called when the page becomes hidden (Tesla browser minimized).
 * Aggressively re-asserts playback intent so system auto-pause does not stick.
 */
export const handleBecameHidden = (): void => {
  lastHiddenAt = Date.now();
  if (pausedByUser) return;

  if (hiddenBurstTimerIds.length > 0) {
    hiddenBurstTimerIds.forEach((id) => window.clearTimeout(id));
    hiddenBurstTimerIds = [];
  }

  ensureAudioKeepAlive();
  setMediaSessionPlaying();
  maybeWarmStartNext();

  const element = getCurrentPlayerElement();
  if (!element?.src) return;

  if (shouldTreatAsTrackEnd(element)) {
    if (isGaplessPrestartedFor(nextTrackSrc) && promotePrestartedStandby(element.ended ? 'ended' : 'eof-fallback')) {
      return;
    }
    requestTrackAdvance();
    return;
  }

  if (element.ended || element.error) {
    recoverToSavedPosition(true);
    return;
  }

  if (!isNetworkStallActive() && !isWatchdogRecovering() && (element.paused || !isElementAudible(element))) {
    ensureActivePlayback();
    ensureHiddenLoadRecovery();
  }

  // Long burst of re-play attempts — Tesla often pauses right after hide and
  // again after tens of seconds when background throttling kicks in harder.
  becameHiddenBurstMs.forEach((delayMs) => {
    const id = window.setTimeout(() => {
      hiddenBurstTimerIds = hiddenBurstTimerIds.filter((t) => t !== id);
      if (pausedByUser) return;
      const el = getCurrentPlayerElement();
      if (!el?.src) return;
      if (shouldTreatAsTrackEnd(el)) {
        if (isGaplessPrestartedFor(nextTrackSrc) && promotePrestartedStandby(el.ended ? 'ended' : 'eof-fallback')) {
          return;
        }
        requestTrackAdvance();
        return;
      }
      if (el.ended || el.error) {
        recoverToSavedPosition(true);
        return;
      }
      if (!isNetworkStallActive() && !isWatchdogRecovering() && (el.paused || !isElementAudible(el))) {
        ensureActivePlayback();
        ensureHiddenLoadRecovery();
      }
      syncHiddenMediaSession();
      ensureAudioKeepAlive();
    }, delayMs);
    hiddenBurstTimerIds.push(id);
  });
};
