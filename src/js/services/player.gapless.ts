// ======================================================================
// DUAL-AUDIO GAPLESS TIMING & HANDOFF CONTROLLER
// ======================================================================
//
// Coordinates seamless track-to-track transitions across two native
// HTMLAudioElement instances (active + standby) without full-file
// `decodeAudioData()` PCM decoding or a second AudioContext:
//
// - Streaming C++ media pipeline for every track (Track 1, 2, 3, ..., N)
//   eliminates embedded-CPU FLAC decode spikes and 100-250 MB PCM GC cliffs.
// - Two-stage near-end scheduling:
//     1) Standby priming in the last 10s (local Blob) / 15s (remote), or
//        immediately for short tracks (<= 15s), keeping standby idle mid-song.
//     2) High-precision near-end monitoring (4ms visible / 16ms hidden +
//        exact backup timeout) ONLY during the final 2.0s of a track.
// - Codec- and source-aware pipeline-warmup lead:
//     * Local pre-buffered RAM Blob: 15ms lossless / 45ms lossy visible;
//       40ms / 80ms hidden (primed local Blob starts in ~0-1ms on Tesla).
//     * Remote stream fallback: 65ms lossless / 116ms lossy visible;
//       120ms / 165ms hidden.
//   Starts standby right before EOF while letting the finishing track play
//   all the way to its natural `ended` event (0 samples chopped off), then
//   promotes standby seamlessly on `ended` (with an EOF-fallback safety
//   deadline for heavily throttled hidden tabs).

import { dlog } from 'js/debug/audioDebug';
import { getCanonicalSrc } from './trackPrebuffer';

// ======================================================================
// CONSTANTS & TYPES
// ======================================================================

/** Pipeline startup lead for pre-buffered local Blob lossless formats (FLAC/WAV/ALAC/PCM) on visible tabs (seconds). */
export const GAPLESS_LEAD_LOCAL_LOSSLESS_VISIBLE_SEC = 0.015;
/** Pipeline startup + trailing-padding lead for pre-buffered local Blob lossy formats (MP3/AAC/OGG/Opus) on visible tabs (seconds). */
export const GAPLESS_LEAD_LOCAL_LOSSY_VISIBLE_SEC = 0.045;
/** Pipeline startup lead for pre-buffered local Blob lossless formats on minimized/hidden tabs (seconds). */
export const GAPLESS_LEAD_LOCAL_LOSSLESS_HIDDEN_SEC = 0.04;
/** Pipeline startup + trailing-padding lead for pre-buffered local Blob lossy formats on minimized/hidden tabs (seconds). */
export const GAPLESS_LEAD_LOCAL_LOSSY_HIDDEN_SEC = 0.08;

/** Pipeline startup lead for remote-stream lossless formats (FLAC/WAV/ALAC) on visible tabs (seconds). */
export const GAPLESS_LEAD_LOSSLESS_VISIBLE_SEC = 0.065;
/** Pipeline startup + trailing-padding lead for remote-stream lossy formats (MP3/AAC/OGG) on visible tabs (seconds). */
export const GAPLESS_LEAD_LOSSY_VISIBLE_SEC = 0.116;
/** Pipeline startup lead for remote-stream lossless formats on minimized/hidden tabs (seconds). */
export const GAPLESS_LEAD_LOSSLESS_HIDDEN_SEC = 0.12;
/** Pipeline startup + trailing-padding lead for remote-stream lossy formats on minimized/hidden tabs (seconds). */
export const GAPLESS_LEAD_LOSSY_HIDDEN_SEC = 0.165;

/** Prime standby <audio> from a local pre-buffered Blob inside this remaining-time window (seconds). */
export const GAPLESS_STANDBY_PRIME_LOCAL_SEC = 10;
/** Prime standby <audio> from a remote URL fallback inside this remaining-time window (seconds). */
export const GAPLESS_STANDBY_PRIME_REMOTE_SEC = 15;
/** Tracks at or under this duration prime standby and pre-buffer immediately without settle delay (seconds). */
export const GAPLESS_SHORT_TRACK_SEC = 15;
/** Activate high-precision near-end polling only inside the final N seconds of a track. */
export const GAPLESS_NEAR_END_WATCH_SEC = 2.0;
/** High-precision near-end polling cadence on visible tabs (ms). */
export const GAPLESS_PRECISION_POLL_VISIBLE_MS = 4;
/** High-precision near-end polling cadence on hidden tabs (ms). */
export const GAPLESS_PRECISION_POLL_HIDDEN_MS = 16;
/** Grace period past expected EOF before promoting a pre-started standby if `ended` was dropped while hidden (ms). */
export const GAPLESS_PROMOTION_FALLBACK_GRACE_MS = 220;
/** Quiet settle window after a track starts/promotes before background prebuffer fetch begins (ms). */
export const PREBUFFER_POST_SWITCH_DELAY_MS = 3_000;

/** Minimum target drift required before rescheduling the exact near-end backup timeout (ms). */
const NEAR_END_TIMEOUT_DRIFT_TOLERANCE_MS = 25;

const LOSSLESS_CODECS = new Set([
  'flac',
  'wav',
  'wave',
  'pcm',
  'alac',
  'aiff',
  'aif',
  'ape',
  'wv',
  'wavpack',
  'dsd',
  'dsf',
  'dff',
]);

const LOSSY_CODECS = new Set(['mp3', 'mpeg', 'aac', 'm4a', 'mp4', 'mp4a', 'ogg', 'vorbis', 'opus', 'webm', 'wma']);

export interface FormatHints {
  codec?: string | null;
  contentType?: string | null;
  src?: string | null;
}

export interface PrestartedHandoff {
  remoteSrc: string;
  startedAtMs: number;
  expectedEndWallMs: number;
  leadMs: number;
  remainingAtStartMs: number;
  codec: string | null;
  isLocalBlob: boolean;
}

export interface GaplessStateSnapshot {
  mode: 'dual-audio';
  supported: boolean;
  enabled: boolean;
  active: boolean;
  monitoringNearEnd: boolean;
  prestarted: boolean;
  activeSrc: string | null;
  prestartedNextSrc: string | null;
  standbyReadySrc: string | null;
  leadMs: number | null;
  transitionsCount: number;
  lastTransitionGapMs: number | null;
}

export interface GaplessSnapshotLiveState {
  activeSrc?: string | null;
  standbyReadySrc?: string | null;
  leadMs?: number | null;
}

// ======================================================================
// STATE
// ======================================================================

let enabled = true;
let prestarted: PrestartedHandoff | null = null;
let precisionMonitorId: number | null = null;
let precisionMonitorHidden: boolean | null = null;
let precisionTimeoutId: number | null = null;
let precisionTimeoutTargetWallMs = 0;
let promotionFallbackTimerId: number | null = null;

let transitionsCount = 0;
let lastTransitionGapMs: number | null = null;
let lastLeadMs: number | null = null;

// ======================================================================
// FORMAT & TIMING HELPERS
// ======================================================================

const extractExtensionFromSrc = (src: string | null | undefined): string | null => {
  if (!src || typeof src !== 'string') return null;
  try {
    const base = typeof location !== 'undefined' ? location.href : 'http://localhost/';
    const pathname = new URL(src, base).pathname.toLowerCase();
    const match = pathname.match(/\.([a-z0-9]{2,6})$/);
    return match ? match[1] : null;
  } catch {
    const clean = src.split(/[?#]/)[0].toLowerCase();
    const match = clean.match(/\.([a-z0-9]{2,6})$/);
    return match ? match[1] : null;
  }
};

/**
 * Determine whether the finishing track is lossless (zero trailing encoder padding)
 * using explicit track codec metadata first, then MIME contentType, then URL extension.
 */
export const isLosslessFormat = ({ codec, contentType, src }: FormatHints): boolean => {
  const normCodec = codec?.trim().toLowerCase() ?? '';
  if (normCodec) {
    if (LOSSLESS_CODECS.has(normCodec)) return true;
    if (LOSSY_CODECS.has(normCodec)) return false;
    if (normCodec.startsWith('pcm')) return true;
  }

  const normType = contentType?.split(';')[0]?.trim().toLowerCase() ?? '';
  if (normType) {
    if (
      normType.includes('flac') ||
      normType.includes('wav') ||
      normType.includes('wave') ||
      normType.includes('aiff') ||
      normType.includes('alac') ||
      normType.includes('pcm')
    ) {
      return true;
    }
    if (
      normType.includes('mpeg') ||
      normType.includes('mp3') ||
      normType.includes('mp4') ||
      normType.includes('aac') ||
      normType.includes('ogg') ||
      normType.includes('opus') ||
      normType.includes('webm')
    ) {
      return false;
    }
  }

  const ext = extractExtensionFromSrc(src);
  if (ext && LOSSLESS_CODECS.has(ext)) return true;
  return false;
};

/**
 * Return the codec-, source- and visibility-aware pre-start lead time in seconds.
 * Pre-buffered local RAM Blobs (`isLocalBlob: true`) start nearly instantaneously
 * (~0-1ms on Tesla Chromium) so they use tight leads to avoid overlap, while
 * unbuffered remote streams (`isLocalBlob: false`) keep wider pipeline-warmup leads.
 * Lossy formats add compensation for typical trailing frame padding.
 */
export const getGaplessLeadSec = (opts: FormatHints & { hidden?: boolean; isLocalBlob?: boolean }): number => {
  const lossless = isLosslessFormat(opts);
  if (opts.isLocalBlob) {
    if (opts.hidden) {
      return lossless ? GAPLESS_LEAD_LOCAL_LOSSLESS_HIDDEN_SEC : GAPLESS_LEAD_LOCAL_LOSSY_HIDDEN_SEC;
    }
    return lossless ? GAPLESS_LEAD_LOCAL_LOSSLESS_VISIBLE_SEC : GAPLESS_LEAD_LOCAL_LOSSY_VISIBLE_SEC;
  }
  if (opts.hidden) {
    return lossless ? GAPLESS_LEAD_LOSSLESS_HIDDEN_SEC : GAPLESS_LEAD_LOSSY_HIDDEN_SEC;
  }
  return lossless ? GAPLESS_LEAD_LOSSLESS_VISIBLE_SEC : GAPLESS_LEAD_LOSSY_VISIBLE_SEC;
};

/** True when a track is short enough that standby priming and prebuffering must start immediately. */
export const isShortTrackDuration = (durationSec: number): boolean =>
  Number.isFinite(durationSec) && durationSec > 0 && durationSec <= GAPLESS_SHORT_TRACK_SEC;

/** True when the standby `<audio>` decoder should be primed (`preload="auto"` + `load()`). */
export const shouldPrimeStandby = (
  remainingSec: number,
  durationSec: number,
  opts?: { isLocalBlob?: boolean }
): boolean => {
  if (isShortTrackDuration(durationSec)) return true;
  if (!Number.isFinite(remainingSec) || remainingSec < 0) return false;
  const threshold = opts?.isLocalBlob === false ? GAPLESS_STANDBY_PRIME_REMOTE_SEC : GAPLESS_STANDBY_PRIME_LOCAL_SEC;
  return remainingSec <= threshold;
};

/** True when playback is inside the final high-precision monitoring window (<= 2.0s). */
export const shouldWatchNearEnd = (remainingSec: number, durationSec: number): boolean => {
  if (!Number.isFinite(remainingSec) || remainingSec < 0) return false;
  if (Number.isFinite(durationSec) && durationSec > 0 && durationSec <= GAPLESS_NEAR_END_WATCH_SEC + 0.5) {
    return true;
  }
  return remainingSec <= GAPLESS_NEAR_END_WATCH_SEC;
};

/** True when the active track has reached the pre-start instant (`currentTime + lead >= duration`). */
export const isReadyToPrestart = (remainingSec: number, leadSec: number): boolean =>
  Number.isFinite(remainingSec) &&
  Number.isFinite(leadSec) &&
  leadSec > 0 &&
  remainingSec <= leadSec &&
  remainingSec >= -0.25;

// ======================================================================
// PUBLIC CONTROLLER API
// ======================================================================

export const isGaplessSupported = (): boolean => typeof document !== 'undefined';

export const setGaplessEnabled = (value: boolean): void => {
  enabled = Boolean(value);
  if (!enabled) {
    cancelGaplessHandoff('disabled');
  }
};

export const isGaplessEnabled = (): boolean => enabled && isGaplessSupported();

export const isGaplessPrestarted = (): boolean => prestarted !== null;

export const isGaplessPrestartedFor = (remoteSrc: string | null | undefined): boolean => {
  if (!prestarted || !remoteSrc) return false;
  const canonical = getCanonicalSrc(remoteSrc);
  return Boolean(canonical && prestarted.remoteSrc === canonical);
};

export const getPrestartedInfo = (): Readonly<PrestartedHandoff> | null => prestarted;

export const isNearEndMonitoring = (): boolean => precisionMonitorId !== null || precisionTimeoutId !== null;

const clearPromotionFallbackTimer = (): void => {
  if (promotionFallbackTimerId != null && typeof window !== 'undefined') {
    window.clearTimeout(promotionFallbackTimerId);
    promotionFallbackTimerId = null;
  }
};

export const disarmNearEndMonitor = (): void => {
  if (typeof window !== 'undefined') {
    if (precisionMonitorId != null) {
      window.clearInterval(precisionMonitorId);
      precisionMonitorId = null;
    }
    if (precisionTimeoutId != null) {
      window.clearTimeout(precisionTimeoutId);
      precisionTimeoutId = null;
    }
  } else {
    precisionMonitorId = null;
    precisionTimeoutId = null;
  }
  precisionMonitorHidden = null;
  precisionTimeoutTargetWallMs = 0;
};

/**
 * Arm the high-precision near-end monitor (4ms visible / 16ms hidden) plus an exact
 * one-shot `setTimeout` for the trigger instant. Idempotent across repeated ticks so
 * it never churns timers while inside the final 2 seconds.
 */
export const armNearEndMonitor = ({
  remainingSec,
  leadSec,
  hidden,
  onCheck,
  now = Date.now(),
}: {
  remainingSec: number;
  leadSec: number;
  hidden: boolean;
  onCheck: () => void;
  now?: number;
}): void => {
  if (typeof window === 'undefined' || !enabled || prestarted) {
    disarmNearEndMonitor();
    return;
  }

  const pollMs = hidden ? GAPLESS_PRECISION_POLL_HIDDEN_MS : GAPLESS_PRECISION_POLL_VISIBLE_MS;
  if (precisionMonitorId == null || precisionMonitorHidden !== hidden) {
    if (precisionMonitorId != null) {
      window.clearInterval(precisionMonitorId);
    }
    precisionMonitorHidden = hidden;
    precisionMonitorId = window.setInterval(onCheck, pollMs);
  }

  const delayMs = Math.max(0, Math.round((remainingSec - leadSec) * 1000));
  const nextTargetWallMs = now + delayMs;
  if (
    precisionTimeoutId == null ||
    Math.abs(nextTargetWallMs - precisionTimeoutTargetWallMs) > NEAR_END_TIMEOUT_DRIFT_TOLERANCE_MS
  ) {
    if (precisionTimeoutId != null) {
      window.clearTimeout(precisionTimeoutId);
    }
    precisionTimeoutTargetWallMs = nextTargetWallMs;
    precisionTimeoutId = window.setTimeout(() => {
      precisionTimeoutId = null;
      precisionTimeoutTargetWallMs = 0;
      onCheck();
    }, delayMs);
  }
};

/** Record that standby `<audio>` has started playing Track +1 ahead of Track N's natural EOF. */
export const markGaplessPrestarted = ({
  remoteSrc,
  remainingSec,
  leadSec,
  codec = null,
  isLocalBlob = false,
  now = Date.now(),
}: {
  remoteSrc: string;
  remainingSec: number;
  leadSec: number;
  codec?: string | null;
  isLocalBlob?: boolean;
  now?: number;
}): void => {
  disarmNearEndMonitor();
  const canonical = getCanonicalSrc(remoteSrc) ?? remoteSrc;
  const clampedRemMs = Math.max(0, remainingSec * 1000);
  const leadMs = Math.round(leadSec * 1000 * 10) / 10;
  lastLeadMs = leadMs;
  prestarted = {
    remoteSrc: canonical,
    startedAtMs: now,
    expectedEndWallMs: now + clampedRemMs,
    leadMs,
    remainingAtStartMs: Math.round(clampedRemMs * 10) / 10,
    codec,
    isLocalBlob: Boolean(isLocalBlob),
  };
};

/** Arm a fallback timer to promote a pre-started standby if `ended` is dropped on a hidden tab. */
export const armPromotionFallback = (delayMs: number, onFallback: () => void): void => {
  clearPromotionFallbackTimer();
  if (typeof window === 'undefined' || !prestarted) return;
  const clampedDelay = Math.max(20, Math.round(delayMs));
  promotionFallbackTimerId = window.setTimeout(() => {
    promotionFallbackTimerId = null;
    if (!prestarted) return;
    onFallback();
  }, clampedDelay);
};

/** True when a pre-started handoff has passed its expected EOF + fallback grace deadline. */
export const isPromotionFallbackDue = (now: number = Date.now()): boolean => {
  if (!prestarted) return false;
  return now >= prestarted.expectedEndWallMs + GAPLESS_PROMOTION_FALLBACK_GRACE_MS;
};

/**
 * Finalize a gapless promotion on `ended` (or EOF fallback), recording transition telemetry
 * and clearing all transient handoff timers.
 */
export const completeGaplessTransition = (now: number = Date.now()): number | null => {
  disarmNearEndMonitor();
  clearPromotionFallbackTimer();
  const prev = prestarted;
  prestarted = null;
  transitionsCount += 1;
  if (!prev) {
    lastTransitionGapMs = 0;
    return 0;
  }
  const deltaMs = Math.round((now - prev.expectedEndWallMs) * 10) / 10;
  lastTransitionGapMs = deltaMs;
  return deltaMs;
};

/** Cancel any pending near-end monitor, pre-start state, and promotion fallback timer. */
export const cancelGaplessHandoff = (reason?: string): void => {
  const hadState = prestarted !== null || isNearEndMonitoring() || promotionFallbackTimerId !== null;
  disarmNearEndMonitor();
  clearPromotionFallbackTimer();
  prestarted = null;
  if (hadState && reason) {
    dlog(`GAPLESS cancel reason=${reason}`);
  }
};

export const getGaplessSnapshot = (live?: GaplessSnapshotLiveState): GaplessStateSnapshot => ({
  mode: 'dual-audio',
  supported: isGaplessSupported(),
  enabled,
  active: isGaplessEnabled() && (prestarted !== null || isNearEndMonitoring() || Boolean(live?.standbyReadySrc)),
  monitoringNearEnd: isNearEndMonitoring(),
  prestarted: prestarted !== null,
  activeSrc: live?.activeSrc ?? null,
  prestartedNextSrc: prestarted?.remoteSrc ?? null,
  standbyReadySrc: live?.standbyReadySrc ?? null,
  leadMs: live?.leadMs ?? prestarted?.leadMs ?? lastLeadMs,
  transitionsCount,
  lastTransitionGapMs,
});

export const resetGaplessForTest = (): void => {
  cancelGaplessHandoff();
  enabled = true;
  transitionsCount = 0;
  lastTransitionGapMs = null;
  lastLeadMs = null;
};
