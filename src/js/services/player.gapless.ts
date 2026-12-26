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
// - Adaptive codec-, source- and visibility-aware pre-start lead per bucket
//   (`(local|remote):(lossless|lossy):(visible|hidden)`):
//     * Local pre-buffered RAM Blob defaults: 15ms lossless / 45ms lossy visible;
//       40ms / 80ms hidden (primed local Blob starts in ~0-1ms on Tesla).
//     * Remote stream fallback defaults: 65ms lossless / 116ms lossy visible;
//       120ms / 165ms hidden.
//   Continuously calibrates each bucket in normal operation (no `?debug=1`
//   required) from clean natural `ended` transitions using damped EMA
//   (`alpha = 0.25`), ±10ms per-transition step clamping, outlier/stall
//   filtering, and deferred `localStorage` persistence (3.2s after switch)
//   so zero synchronous I/O ever touches the audio seam.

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
/** Minimum effective trigger window when an adaptive lead reaches 0 ms so pre-start still fires right before EOF (seconds). */
export const GAPLESS_ZERO_LEAD_TRIGGER_WINDOW_SEC = 0.004;
/** Grace period past expected EOF before promoting a pre-started standby if `ended` was dropped while hidden (ms). */
export const GAPLESS_PROMOTION_FALLBACK_GRACE_MS = 220;
/** Quiet settle window after a track starts/promotes before background prebuffer fetch begins (ms). */
export const PREBUFFER_POST_SWITCH_DELAY_MS = 3_000;

/** localStorage key for persisted per-bucket adaptive gapless lead times. */
export const GAPLESS_ADAPTIVE_STORAGE_KEY = 'chromatix:gapless-adaptive-lead-v1';
/** Exponential moving average smoothing factor for adaptive lead updates. */
export const GAPLESS_ADAPTIVE_EMA_ALPHA = 0.25;
/** Maximum allowed lead adjustment per clean natural transition (ms). */
export const GAPLESS_ADAPTIVE_MAX_STEP_MS = 10;
/** Transitions with |observedOverlapMs| or startupMs above this threshold are rejected as outliers (ms). */
export const GAPLESS_ADAPTIVE_OUTLIER_MAX_MS = 250;
/** Deferred delay before flushing updated adaptive leads to localStorage (past the 3s post-switch settle window). */
export const GAPLESS_ADAPTIVE_PERSIST_DELAY_MS = 3_200;

/** Minimum target drift required before rescheduling the exact near-end backup timeout (ms). */
const NEAR_END_TIMEOUT_DRIFT_TOLERANCE_MS = 25;

export type GaplessLeadBucket =
  | 'local:lossless:visible'
  | 'local:lossless:hidden'
  | 'local:lossy:visible'
  | 'local:lossy:hidden'
  | 'remote:lossless:visible'
  | 'remote:lossless:hidden'
  | 'remote:lossy:visible'
  | 'remote:lossy:hidden';

export interface GaplessAdaptiveBucketConfig {
  defaultMs: number;
  minMs: number;
  maxMs: number;
  targetMarginMs: number;
}

export const GAPLESS_ADAPTIVE_BUCKETS: Readonly<Record<GaplessLeadBucket, GaplessAdaptiveBucketConfig>> = {
  'local:lossless:visible': { defaultMs: 15, minMs: 0, maxMs: 45, targetMarginMs: 6 },
  'local:lossless:hidden': { defaultMs: 40, minMs: 15, maxMs: 100, targetMarginMs: 12 },
  'local:lossy:visible': { defaultMs: 45, minMs: 10, maxMs: 90, targetMarginMs: 12 },
  'local:lossy:hidden': { defaultMs: 80, minMs: 30, maxMs: 140, targetMarginMs: 18 },
  'remote:lossless:visible': { defaultMs: 65, minMs: 25, maxMs: 120, targetMarginMs: 10 },
  'remote:lossless:hidden': { defaultMs: 120, minMs: 60, maxMs: 180, targetMarginMs: 15 },
  'remote:lossy:visible': { defaultMs: 116, minMs: 50, maxMs: 160, targetMarginMs: 15 },
  'remote:lossy:hidden': { defaultMs: 165, minMs: 80, maxMs: 220, targetMarginMs: 20 },
};

export const GAPLESS_ADAPTIVE_BUCKET_KEYS = Object.keys(GAPLESS_ADAPTIVE_BUCKETS) as readonly GaplessLeadBucket[];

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

export interface GaplessLeadDetails {
  bucket: GaplessLeadBucket;
  leadSec: number;
  leadMs: number;
  defaultMs: number;
  minMs: number;
  maxMs: number;
  targetMarginMs: number;
  samples: number;
  adaptive: boolean;
}

interface GaplessAdaptiveBucketSnapshot {
  leadMs: number;
  defaultMs: number;
  minMs: number;
  maxMs: number;
  targetMarginMs: number;
  samples: number;
  adaptive: boolean;
  lastOverlapMs: number | null;
  lastStartupMs: number | null;
}

interface GaplessAdaptiveLastMeasurement {
  bucket: GaplessLeadBucket;
  observedOverlapMs: number;
  startupMs: number;
  usedLeadMs: number;
  idealLeadMs: number;
  prevLeadMs: number;
  nextLeadMs: number;
  samples: number;
}

export interface PrestartedHandoff {
  handoffId: number;
  remoteSrc: string;
  startedAtMs: number;
  prestartWallMs: number;
  expectedEndWallMs: number;
  leadMs: number;
  usedLeadMs: number;
  remainingAtStartMs: number;
  remainingAtPrestartMs: number;
  bucket: GaplessLeadBucket;
  codec: string | null;
  isLocalBlob: boolean;
  standbyPlayingWallMs: number | null;
  dirty: boolean;
}

export type GaplessPromotionTrigger = 'ended' | 'eof-fallback' | 'direct-adopt';

export interface CompleteGaplessPromotionOptions {
  trigger?: GaplessPromotionTrigger;
  now?: number;
  dirty?: boolean;
  onPendingExpired?: () => void;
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
  activeBucket: GaplessLeadBucket | null;
  adaptiveActive: boolean;
  adaptiveLeads: Record<GaplessLeadBucket, number>;
  adaptiveBuckets: Record<GaplessLeadBucket, GaplessAdaptiveBucketSnapshot>;
  lastAdaptiveUpdate: GaplessAdaptiveLastMeasurement | null;
  transitionsCount: number;
  lastTransitionGapMs: number | null;
}

export interface GaplessSnapshotLiveState {
  activeSrc?: string | null;
  standbyReadySrc?: string | null;
  leadMs?: number | null;
  activeBucket?: GaplessLeadBucket | null;
}

interface BucketRuntimeState {
  leadMs: number;
  samples: number;
  lastOverlapMs: number | null;
  lastStartupMs: number | null;
}

interface PendingPostEndedMeasurement {
  handoffId: number;
  bucket: GaplessLeadBucket;
  prestartWallMs: number;
  usedLeadMs: number;
  endedWallMs: number;
  onExpire: (() => void) | null;
}

interface PersistedAdaptiveBucket {
  leadMs: number;
  samples: number;
}

interface PersistedAdaptivePayload {
  version: 1;
  buckets: Partial<Record<GaplessLeadBucket, PersistedAdaptiveBucket>>;
}

// ======================================================================
// STATE
// ======================================================================

const round1 = (value: number): number => {
  const rounded = Math.round(value * 10) / 10;
  return Object.is(rounded, -0) ? 0 : rounded;
};

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

const createDefaultAdaptiveState = (): Record<GaplessLeadBucket, BucketRuntimeState> => {
  const out = {} as Record<GaplessLeadBucket, BucketRuntimeState>;
  for (const bucket of GAPLESS_ADAPTIVE_BUCKET_KEYS) {
    out[bucket] = {
      leadMs: GAPLESS_ADAPTIVE_BUCKETS[bucket].defaultMs,
      samples: 0,
      lastOverlapMs: null,
      lastStartupMs: null,
    };
  }
  return out;
};

let enabled = true;
let handoffSeq = 0;
let prestarted: PrestartedHandoff | null = null;
let pendingPostEnded: PendingPostEndedMeasurement | null = null;
let pendingPostEndedTimerId: number | null = null;
let precisionMonitorId: number | null = null;
let precisionMonitorHidden: boolean | null = null;
let precisionTimeoutId: number | null = null;
let precisionTimeoutTargetWallMs = 0;
let promotionFallbackTimerId: number | null = null;

let adaptiveState: Record<GaplessLeadBucket, BucketRuntimeState> = createDefaultAdaptiveState();
let adaptivePersistTimerId: number | null = null;
let adaptivePersistDirty = false;
let lastAdaptiveUpdate: GaplessAdaptiveLastMeasurement | null = null;

let transitionsCount = 0;
let lastTransitionGapMs: number | null = null;
let lastLeadMs: number | null = null;
let lastBucket: GaplessLeadBucket | null = null;

// ======================================================================
// ADAPTIVE PERSISTENCE & CALIBRATION
// ======================================================================

const clearAdaptivePersistTimer = (): void => {
  if (adaptivePersistTimerId != null && typeof window !== 'undefined') {
    window.clearTimeout(adaptivePersistTimerId);
    adaptivePersistTimerId = null;
  } else {
    adaptivePersistTimerId = null;
  }
};

const clearPendingPostEnded = (opts?: { invokeExpire?: boolean }): void => {
  if (pendingPostEndedTimerId != null && typeof window !== 'undefined') {
    window.clearTimeout(pendingPostEndedTimerId);
  }
  pendingPostEndedTimerId = null;
  const expired = pendingPostEnded;
  pendingPostEnded = null;
  if (opts?.invokeExpire && expired?.onExpire) {
    try {
      expired.onExpire();
    } catch {
      // ignore cleanup errors
    }
  }
};

const flushAdaptiveLeadPersist = (): void => {
  if (!adaptivePersistDirty || typeof window === 'undefined') return;
  adaptivePersistDirty = false;
  const buckets: Partial<Record<GaplessLeadBucket, PersistedAdaptiveBucket>> = {};
  for (const bucket of GAPLESS_ADAPTIVE_BUCKET_KEYS) {
    const entry = adaptiveState[bucket];
    if (entry.samples > 0) {
      buckets[bucket] = {
        leadMs: entry.leadMs,
        samples: entry.samples,
      };
    }
  }
  const payload: PersistedAdaptivePayload = { version: 1, buckets };
  try {
    window.localStorage.setItem(GAPLESS_ADAPTIVE_STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage quota / privacy errors
  }
};

const scheduleAdaptivePersist = (): void => {
  adaptivePersistDirty = true;
  if (typeof window === 'undefined') return;
  clearAdaptivePersistTimer();
  adaptivePersistTimerId = window.setTimeout(() => {
    adaptivePersistTimerId = null;
    flushAdaptiveLeadPersist();
  }, GAPLESS_ADAPTIVE_PERSIST_DELAY_MS);
};

/**
 * Load persisted per-bucket adaptive lead values from `localStorage`, defensively
 * validating JSON shape, types, finiteness, and clamping every bucket into its
 * `[minMs, maxMs]` bounds. Safe against corrupt data or disabled storage.
 */
export const hydrateGaplessAdaptiveLead = (): void => {
  adaptiveState = createDefaultAdaptiveState();
  lastAdaptiveUpdate = null;
  adaptivePersistDirty = false;
  clearAdaptivePersistTimer();

  if (typeof window === 'undefined') return;
  try {
    const raw = window.localStorage.getItem(GAPLESS_ADAPTIVE_STORAGE_KEY);
    if (!raw) return;
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    const record = parsed as Record<string, unknown>;
    if (record.version !== 1) return;
    const rawBuckets = record.buckets;
    if (!rawBuckets || typeof rawBuckets !== 'object' || Array.isArray(rawBuckets)) return;
    const bucketsMap = rawBuckets as Record<string, unknown>;

    for (const bucket of GAPLESS_ADAPTIVE_BUCKET_KEYS) {
      const rawEntry = bucketsMap[bucket];
      if (!rawEntry || typeof rawEntry !== 'object' || Array.isArray(rawEntry)) continue;
      const entryRecord = rawEntry as Record<string, unknown>;
      const rawLead = entryRecord.leadMs;
      const rawSamples = entryRecord.samples;
      if (typeof rawLead !== 'number' || !Number.isFinite(rawLead)) continue;
      if (typeof rawSamples !== 'number' || !Number.isFinite(rawSamples) || rawSamples < 1) continue;

      const cfg = GAPLESS_ADAPTIVE_BUCKETS[bucket];
      adaptiveState[bucket] = {
        leadMs: clamp(round1(rawLead), cfg.minMs, cfg.maxMs),
        samples: Math.floor(rawSamples),
        lastOverlapMs: null,
        lastStartupMs: null,
      };
    }
  } catch {
    // ignore corrupt JSON or unavailable localStorage
  }
};

// Load saved adaptive calibration once at module startup (safe no-op if absent/corrupt).
hydrateGaplessAdaptiveLead();

const applyAdaptiveMeasurement = (
  handoff: Pick<PrestartedHandoff, 'bucket' | 'prestartWallMs' | 'usedLeadMs'>,
  standbyPlayingWallMs: number,
  endedWallMs: number
): GaplessAdaptiveLastMeasurement | null => {
  if (
    !Number.isFinite(handoff.prestartWallMs) ||
    !Number.isFinite(handoff.usedLeadMs) ||
    !Number.isFinite(standbyPlayingWallMs) ||
    !Number.isFinite(endedWallMs)
  ) {
    return null;
  }

  const rawStartupMs = standbyPlayingWallMs - handoff.prestartWallMs;
  if (rawStartupMs < -GAPLESS_ADAPTIVE_OUTLIER_MAX_MS) {
    return null;
  }
  const startupMs = Math.max(0, rawStartupMs);
  const observedOverlapMs = endedWallMs - standbyPlayingWallMs;

  if (Math.abs(observedOverlapMs) > GAPLESS_ADAPTIVE_OUTLIER_MAX_MS || startupMs > GAPLESS_ADAPTIVE_OUTLIER_MAX_MS) {
    return null;
  }

  const cfg = GAPLESS_ADAPTIVE_BUCKETS[handoff.bucket];
  const state = adaptiveState[handoff.bucket];
  const prevLeadMs = state.leadMs;
  const idealLeadMs = handoff.usedLeadMs - (observedOverlapMs - cfg.targetMarginMs);
  const emaTargetMs = prevLeadMs + GAPLESS_ADAPTIVE_EMA_ALPHA * (idealLeadMs - prevLeadMs);
  const limitedDeltaMs = clamp(emaTargetMs - prevLeadMs, -GAPLESS_ADAPTIVE_MAX_STEP_MS, GAPLESS_ADAPTIVE_MAX_STEP_MS);
  const nextLeadMs = clamp(round1(prevLeadMs + limitedDeltaMs), cfg.minMs, cfg.maxMs);
  const nextSamples = state.samples + 1;

  state.leadMs = nextLeadMs;
  state.samples = nextSamples;
  state.lastOverlapMs = round1(observedOverlapMs);
  state.lastStartupMs = round1(startupMs);

  const measurement: GaplessAdaptiveLastMeasurement = {
    bucket: handoff.bucket,
    observedOverlapMs: round1(observedOverlapMs),
    startupMs: round1(startupMs),
    usedLeadMs: round1(handoff.usedLeadMs),
    idealLeadMs: round1(idealLeadMs),
    prevLeadMs,
    nextLeadMs,
    samples: nextSamples,
  };
  lastAdaptiveUpdate = measurement;
  scheduleAdaptivePersist();

  dlog(
    `GAPLESS adaptive bucket=${handoff.bucket} overlap=${observedOverlapMs.toFixed(1)}ms startup=${startupMs.toFixed(1)}ms lead=${prevLeadMs.toFixed(1)}ms->${nextLeadMs.toFixed(1)}ms n=${nextSamples}`
  );

  return measurement;
};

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

/** Map source (`local`|`remote`), format (`lossless`|`lossy`), and tab visibility (`visible`|`hidden`) to its calibration bucket. */
export const getGaplessLeadBucket = (
  opts: FormatHints & { hidden?: boolean; isLocalBlob?: boolean }
): GaplessLeadBucket => {
  const source = opts.isLocalBlob ? 'local' : 'remote';
  const format = isLosslessFormat(opts) ? 'lossless' : 'lossy';
  const visibility = opts.hidden ? 'hidden' : 'visible';
  return `${source}:${format}:${visibility}` as GaplessLeadBucket;
};

/** Return the active calibration details (bucket, adaptive lead, bounds, sample count) for the given context. */
export const getGaplessLeadDetails = (
  opts: FormatHints & { hidden?: boolean; isLocalBlob?: boolean }
): GaplessLeadDetails => {
  const bucket = getGaplessLeadBucket(opts);
  const cfg = GAPLESS_ADAPTIVE_BUCKETS[bucket];
  const state = adaptiveState[bucket];
  return {
    bucket,
    leadSec: state.leadMs / 1000,
    leadMs: state.leadMs,
    defaultMs: cfg.defaultMs,
    minMs: cfg.minMs,
    maxMs: cfg.maxMs,
    targetMarginMs: cfg.targetMarginMs,
    samples: state.samples,
    adaptive: state.samples > 0,
  };
};

/**
 * Return the codec-, source- and visibility-aware pre-start lead time in seconds.
 * Starts from safe bucket defaults (local RAM Blob: 15ms lossless / 45ms lossy visible;
 * 40ms / 80ms hidden; remote fallback: 65ms / 116ms visible; 120ms / 165ms hidden) and
 * adapts automatically per bucket from clean natural `ended` transitions.
 */
export const getGaplessLeadSec = (opts: FormatHints & { hidden?: boolean; isLocalBlob?: boolean }): number =>
  getGaplessLeadDetails(opts).leadSec;

/** Effective trigger window in seconds: ensures `leadSec === 0` still fires right before/at EOF (`<= 4ms`). */
export const getEffectivePrestartTriggerSec = (leadSec: number): number => {
  if (!Number.isFinite(leadSec) || leadSec < 0) return 0;
  return Math.max(leadSec, GAPLESS_ZERO_LEAD_TRIGGER_WINDOW_SEC);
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

/**
 * True when the active track has reached the pre-start instant (`currentTime + trigger >= duration`).
 * When an adaptive bucket converges to `leadSec === 0`, falls back to a minimal 4 ms trigger window
 * (`GAPLESS_ZERO_LEAD_TRIGGER_WINDOW_SEC`) so pre-start still fires cleanly right before/on `ended`.
 */
export const isReadyToPrestart = (remainingSec: number, leadSec: number): boolean => {
  if (!Number.isFinite(remainingSec) || !Number.isFinite(leadSec) || leadSec < 0) return false;
  const triggerSec = getEffectivePrestartTriggerSec(leadSec);
  return remainingSec <= triggerSec + 1e-9 && remainingSec >= -0.25;
};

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

export const hasPendingGaplessAdaptiveMeasurement = (handoffId?: number): boolean =>
  pendingPostEnded !== null && (handoffId == null || pendingPostEnded.handoffId === handoffId);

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

  const triggerSec = getEffectivePrestartTriggerSec(leadSec);
  const delayMs = Math.max(0, Math.round((remainingSec - triggerSec) * 1000));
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
  contentType = null,
  isLocalBlob = false,
  hidden = false,
  bucket,
  dirty = false,
  now = Date.now(),
}: {
  remoteSrc: string;
  remainingSec: number;
  leadSec: number;
  codec?: string | null;
  contentType?: string | null;
  isLocalBlob?: boolean;
  hidden?: boolean;
  bucket?: GaplessLeadBucket;
  dirty?: boolean;
  now?: number;
}): number => {
  disarmNearEndMonitor();
  clearPendingPostEnded({ invokeExpire: true });
  const handoffId = ++handoffSeq;
  const canonical = getCanonicalSrc(remoteSrc) ?? remoteSrc;
  const clampedRemMs = Math.max(0, remainingSec * 1000);
  const usedLeadMs = round1(Math.max(0, leadSec * 1000));
  const remainingAtPrestartMs = round1(clampedRemMs);
  const resolvedBucket =
    bucket ??
    getGaplessLeadBucket({
      codec,
      contentType,
      src: remoteSrc,
      hidden: Boolean(hidden),
      isLocalBlob: Boolean(isLocalBlob),
    });

  lastLeadMs = usedLeadMs;
  lastBucket = resolvedBucket;
  prestarted = {
    handoffId,
    remoteSrc: canonical,
    startedAtMs: now,
    prestartWallMs: now,
    expectedEndWallMs: now + clampedRemMs,
    leadMs: usedLeadMs,
    usedLeadMs,
    remainingAtStartMs: remainingAtPrestartMs,
    remainingAtPrestartMs,
    bucket: resolvedBucket,
    codec,
    isLocalBlob: Boolean(isLocalBlob),
    standbyPlayingWallMs: null,
    dirty: Boolean(dirty),
  };
  return handoffId;
};

/**
 * Record the wall-clock instant when the pre-started standby element actually enters
 * playback (`playing` event, or immediate `play()` resolution while `!standby.paused`).
 * Idempotent per handoff; also completes a post-`ended` gap measurement when `playing`
 * arrives shortly after `ended`.
 */
export const recordGaplessPrestartPlaying = (now: number = Date.now(), handoffId?: number): boolean => {
  if (!Number.isFinite(now)) return false;

  if (prestarted && (handoffId == null || prestarted.handoffId === handoffId)) {
    if (prestarted.standbyPlayingWallMs != null) return false;
    prestarted.standbyPlayingWallMs = now;
    return true;
  }

  if (pendingPostEnded && (handoffId == null || pendingPostEnded.handoffId === handoffId)) {
    const pending = pendingPostEnded;
    clearPendingPostEnded({ invokeExpire: false });
    applyAdaptiveMeasurement(pending, now, pending.endedWallMs);
    return true;
  }

  return false;
};

/** Mark the active or post-ended handoff as unclean (e.g. `waiting`/`stalled`) so adaptive calibration skips it. */
export const markGaplessTransitionDirty = (_reason?: string, handoffId?: number): void => {
  if (prestarted && (handoffId == null || prestarted.handoffId === handoffId)) {
    prestarted.dirty = true;
  }
  if (pendingPostEnded && (handoffId == null || pendingPostEnded.handoffId === handoffId)) {
    clearPendingPostEnded({ invokeExpire: true });
  }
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
 * Finalize a gapless promotion on `ended` (or fallback/direct adopt), recording transition
 * telemetry, clearing transient handoff timers, and updating the adaptive lead bucket for
 * clean natural `ended` transitions.
 */
export const completeGaplessPromotion = (opts?: CompleteGaplessPromotionOptions): number | null => {
  disarmNearEndMonitor();
  clearPromotionFallbackTimer();
  const prev = prestarted;
  prestarted = null;
  clearPendingPostEnded({ invokeExpire: true });
  transitionsCount += 1;

  if (!prev) {
    lastTransitionGapMs = 0;
    return 0;
  }

  const endedWallMs = opts?.now ?? Date.now();
  const deltaMs = round1(endedWallMs - prev.expectedEndWallMs);
  lastTransitionGapMs = deltaMs;

  const trigger: GaplessPromotionTrigger = opts?.trigger ?? 'ended';
  const isDirty = prev.dirty || Boolean(opts?.dirty);

  if (trigger === 'ended' && !isDirty) {
    if (prev.standbyPlayingWallMs != null) {
      applyAdaptiveMeasurement(prev, prev.standbyPlayingWallMs, endedWallMs);
    } else {
      // Standby has not emitted `playing` yet at `ended` (potential gap: observedOverlapMs < 0).
      // Wait briefly (up to outlier window) for `recordGaplessPrestartPlaying` before discarding.
      pendingPostEnded = {
        handoffId: prev.handoffId,
        bucket: prev.bucket,
        prestartWallMs: prev.prestartWallMs,
        usedLeadMs: prev.usedLeadMs,
        endedWallMs,
        onExpire: opts?.onPendingExpired ?? null,
      };
      if (typeof window !== 'undefined') {
        const expectedId = prev.handoffId;
        pendingPostEndedTimerId = window.setTimeout(() => {
          pendingPostEndedTimerId = null;
          if (pendingPostEnded?.handoffId === expectedId) {
            clearPendingPostEnded({ invokeExpire: true });
          }
        }, GAPLESS_ADAPTIVE_OUTLIER_MAX_MS);
      }
    }
  }

  return deltaMs;
};

/**
 * Backward-compatible alias for `completeGaplessPromotion()`. Accepts either a timestamp
 * number or an options object.
 */
export const completeGaplessTransition = (nowOrOpts?: number | CompleteGaplessPromotionOptions): number | null => {
  if (typeof nowOrOpts === 'number') {
    return completeGaplessPromotion({ now: nowOrOpts, trigger: 'ended' });
  }
  return completeGaplessPromotion(nowOrOpts);
};

/** Cancel any pending near-end monitor, pre-start state, and promotion fallback timer. */
export const cancelGaplessHandoff = (reason?: string, opts?: { preservePostEnded?: boolean }): void => {
  const hadState =
    prestarted !== null ||
    isNearEndMonitoring() ||
    promotionFallbackTimerId !== null ||
    (!opts?.preservePostEnded && pendingPostEnded !== null);
  disarmNearEndMonitor();
  clearPromotionFallbackTimer();
  prestarted = null;
  if (!opts?.preservePostEnded) {
    clearPendingPostEnded({ invokeExpire: true });
  }
  if (hadState && reason) {
    dlog(`GAPLESS cancel reason=${reason}`);
  }
};

const buildAdaptiveLeadsMap = (): Record<GaplessLeadBucket, number> => {
  const out = {} as Record<GaplessLeadBucket, number>;
  for (const bucket of GAPLESS_ADAPTIVE_BUCKET_KEYS) {
    out[bucket] = adaptiveState[bucket].leadMs;
  }
  return out;
};

const buildAdaptiveBucketsSnapshot = (): Record<GaplessLeadBucket, GaplessAdaptiveBucketSnapshot> => {
  const out = {} as Record<GaplessLeadBucket, GaplessAdaptiveBucketSnapshot>;
  for (const bucket of GAPLESS_ADAPTIVE_BUCKET_KEYS) {
    const cfg = GAPLESS_ADAPTIVE_BUCKETS[bucket];
    const entry = adaptiveState[bucket];
    out[bucket] = {
      leadMs: entry.leadMs,
      defaultMs: cfg.defaultMs,
      minMs: cfg.minMs,
      maxMs: cfg.maxMs,
      targetMarginMs: cfg.targetMarginMs,
      samples: entry.samples,
      adaptive: entry.samples > 0,
      lastOverlapMs: entry.lastOverlapMs,
      lastStartupMs: entry.lastStartupMs,
    };
  }
  return out;
};

export const getGaplessSnapshot = (live?: GaplessSnapshotLiveState): GaplessStateSnapshot => {
  const activeBucket = live?.activeBucket ?? prestarted?.bucket ?? lastBucket;
  const adaptiveActive = activeBucket ? adaptiveState[activeBucket].samples > 0 : false;
  return {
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
    activeBucket,
    adaptiveActive,
    adaptiveLeads: buildAdaptiveLeadsMap(),
    adaptiveBuckets: buildAdaptiveBucketsSnapshot(),
    lastAdaptiveUpdate: lastAdaptiveUpdate ? { ...lastAdaptiveUpdate } : null,
    transitionsCount,
    lastTransitionGapMs,
  };
};

/** Return the full gapless debug state snapshot including all per-bucket adaptive lead values. */
export const getGaplessDebugState = (live?: GaplessSnapshotLiveState): GaplessStateSnapshot => getGaplessSnapshot(live);

export const resetGaplessForTest = (opts?: { clearStorage?: boolean }): void => {
  cancelGaplessHandoff();
  clearAdaptivePersistTimer();
  enabled = true;
  handoffSeq = 0;
  transitionsCount = 0;
  lastTransitionGapMs = null;
  lastLeadMs = null;
  lastBucket = null;
  lastAdaptiveUpdate = null;
  adaptivePersistDirty = false;
  adaptiveState = createDefaultAdaptiveState();
  if (opts?.clearStorage !== false && typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(GAPLESS_ADAPTIVE_STORAGE_KEY);
    } catch {
      // ignore
    }
  }
};
