// ======================================================================
// WEB AUDIO GAPLESS PLAYBACK ENGINE
// ======================================================================
//
// Plays pre-buffered tracks (especially FLAC) through Web Audio API using
// sample-accurate `AudioBufferSourceNode.start(exactEndTime, 0)` scheduling.
//
// Key properties for Tesla Chromium & desktop:
// - 0.0 ms hardware-clock transition between consecutive tracks (no JS timer
//   jitter, no decoder startup delay, survives minimized-tab timer throttling).
// - Just-in-time decoding: only decodes Track +1 near the end of the current
//   track (or immediately for short tracks) and drops finished AudioBuffers
//   immediately so RAM stays bounded.
// - Safe automatic fallback: oversized files (> 85 MB compressed or > 12 min),
//   unsupported environments (jsdom), or decodeAudioData failures cleanly fall
//   back to HTMLAudioElement playback from the local pre-buffered Blob URL.

import { dlog } from 'js/debug/audioDebug';
import { getCanonicalSrc, type PrebufferEntry } from './trackPrebuffer';

// ======================================================================
// CONSTANTS & TYPES
// ======================================================================

/** Max compressed blob size eligible for full PCM decode in Web Audio (Tesla RAM safety). */
export const MAX_GAPLESS_BLOB_BYTES = 85 * 1024 * 1024;
/** Max track duration (seconds) eligible for full PCM decode in Web Audio. */
export const MAX_GAPLESS_DURATION_SEC = 720;
/** Start decoding Track +1 once remaining time drops below this threshold (seconds). */
export const GAPLESS_DECODE_LEAD_SEC = 25;
/**
 * Small future lookahead for fresh Web Audio starts so the audio render thread receives
 * `start(startAt)` strictly before `startAt` arrives (preventing past-time clamping that
 * shifts the actual start forward relative to `endCtxTime` and overlaps Track +1).
 */
export const GAPLESS_START_LOOKAHEAD_SEC = 0.025;
/** Minimum render-clock lead for Track 1 (<audio>) -> Track 2 (Web Audio) handoffs. */
const GAPLESS_HANDOFF_MIN_RENDER_LEAD_SEC = 0.01;
/** Maximum accepted handoff delay window from `<audio>` Track 1 (seconds). */
const GAPLESS_HANDOFF_MAX_DELAY_SEC = 0.6;
/** Sanity cap for AudioContext output latency compensation (seconds). */
const GAPLESS_MAX_OUTPUT_LATENCY_SEC = 0.5;
/**
 * Margin past `endCtxTime` before tick-based promotion can disconnect the finished source
 * (> 1 render quantum of 128/44100 ≈ 2.9ms so Track N's final samples are never clipped).
 */
const GAPLESS_TICK_PAST_END_MARGIN_SEC = 0.005;
/** Sub-sample scheduling comparison tolerance (seconds). */
const GAPLESS_SCHEDULE_EPSILON_SEC = 1e-6;

export interface GaplessCallbacks {
  onTrackPromoted: (newRemoteSrc: string) => void;
  onTrackEnded: (endedRemoteSrc: string) => void;
  onError: (remoteSrc: string, error: unknown) => void;
  onInterrupted?: (state: string) => void;
  onResumed?: () => void;
}

export interface GaplessStateSnapshot {
  supported: boolean;
  enabled: boolean;
  active: boolean;
  playing: boolean;
  ended: boolean;
  contextState: AudioContextState | 'none';
  activeSrc: string | null;
  decodedNextSrc: string | null;
  scheduledNextSrc: string | null;
  currentTimeSec: number;
  durationSec: number;
  scheduledStartCtxTime: number | null;
  outputLatencyMs: number;
  transitionsCount: number;
  lastTransitionGapMs: number | null;
}

interface ActiveTrackState {
  remoteSrc: string;
  buffer: AudioBuffer;
  source: AudioBufferSourceNode | null;
  startCtxTime: number;
  startOffsetSec: number;
  endCtxTime: number;
  pausedAtSec: number;
  playing: boolean;
  ended: boolean;
  generation: number;
}

interface ScheduledNextState {
  remoteSrc: string;
  buffer: AudioBuffer;
  source: AudioBufferSourceNode;
  scheduledStartCtxTime: number;
  endCtxTime: number;
  generation: number;
}

// ======================================================================
// STATE
// ======================================================================

let enabled = true;
let volume01 = 1;
let callbacks: GaplessCallbacks = {
  onTrackPromoted: () => undefined,
  onTrackEnded: () => undefined,
  onError: () => undefined,
};

let ctx: AudioContext | null = null;
let gainNode: GainNode | null = null;
let lastGaplessCtxState: AudioContextState | null = null;
let gaplessCtxStateHandler: (() => void) | null = null;

let active: ActiveTrackState | null = null;
let decodedNext: { remoteSrc: string; buffer: AudioBuffer } | null = null;
let scheduledNext: ScheduledNextState | null = null;
let desiredNextRemoteSrc: string | null = null;
let adoptedScheduledGen: number | null = null;
let pendingNextAfterAdopted: string | null = null;

let trackGeneration = 0;
let loadGeneration = 0;
let decodeGeneration = 0;
let decodeInFlightSrc: string | null = null;

let transitionsCount = 0;
let lastTransitionGapMs: number | null = null;

// ======================================================================
// HELPERS
// ======================================================================

/** Sample-exact duration of an AudioBuffer (`buffer.length / buffer.sampleRate`). */
export const getExactBufferDurationSec = (buffer: AudioBuffer): number => {
  if (
    typeof buffer.length === 'number' &&
    typeof buffer.sampleRate === 'number' &&
    buffer.length > 0 &&
    buffer.sampleRate > 0
  ) {
    return buffer.length / buffer.sampleRate;
  }
  return buffer.duration;
};

const computeSpeakerAlignedStartCtxTime = (
  audioCtx: AudioContext,
  remainingSec: number
): { targetCtxTime: number; outputLatencySec: number; usedTimestamp: boolean } => {
  const ts = typeof audioCtx.getOutputTimestamp === 'function' ? audioCtx.getOutputTimestamp() : null;
  const perfNow = typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : 0;
  if (
    ts &&
    perfNow > 0 &&
    typeof ts.contextTime === 'number' &&
    Number.isFinite(ts.contextTime) &&
    ts.contextTime > 0 &&
    typeof ts.performanceTime === 'number' &&
    Number.isFinite(ts.performanceTime) &&
    ts.performanceTime > 0
  ) {
    const elapsedSinceTsSec = Math.max(-0.05, Math.min(0.25, (perfNow - ts.performanceTime) / 1000));
    const speakerCtxTime = ts.contextTime + elapsedSinceTsSec;
    const measuredLatency = audioCtx.currentTime - speakerCtxTime;
    if (measuredLatency >= 0 && measuredLatency <= GAPLESS_MAX_OUTPUT_LATENCY_SEC) {
      return {
        targetCtxTime: speakerCtxTime + remainingSec,
        outputLatencySec: measuredLatency,
        usedTimestamp: true,
      };
    }
  }

  const baseLatency =
    typeof audioCtx.baseLatency === 'number' && Number.isFinite(audioCtx.baseLatency) && audioCtx.baseLatency > 0
      ? audioCtx.baseLatency
      : 0;
  const outputLatency =
    typeof audioCtx.outputLatency === 'number' && Number.isFinite(audioCtx.outputLatency) && audioCtx.outputLatency > 0
      ? audioCtx.outputLatency
      : 0;
  const totalLatency = Math.min(GAPLESS_MAX_OUTPUT_LATENCY_SEC, baseLatency + outputLatency);
  return {
    targetCtxTime: audioCtx.currentTime + remainingSec - totalLatency,
    outputLatencySec: totalLatency,
    usedTimestamp: false,
  };
};

/** Estimated delay (seconds) between `ctx.currentTime` (render clock) and speaker output. */
export const getGaplessOutputLatencySec = (): number => {
  if (!ctx || ctx.state === 'closed') return 0;
  return computeSpeakerAlignedStartCtxTime(ctx, 0).outputLatencySec;
};

const getAudioContextCtor = (): typeof AudioContext | null => {
  if (typeof window === 'undefined') return null;
  return (
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext ||
    null
  );
};

export const isGaplessSupported = (): boolean => {
  const Ctor = getAudioContextCtor();
  return typeof Ctor === 'function';
};

const createPlaybackAudioContext = (Ctor: typeof AudioContext): AudioContext => {
  try {
    // Request a large playback hardware audio buffer (~50-100ms instead of 'interactive' ~3-6ms)
    // so CPU/GC/IPC spikes on embedded Chromium (Tesla MCU) cannot cause audio FIFO underruns.
    return new Ctor({ latencyHint: 'playback' });
  } catch {
    return new Ctor();
  }
};

const ensureContext = (): AudioContext | null => {
  if (!isGaplessSupported()) return null;
  const Ctor = getAudioContextCtor();
  if (!Ctor) return null;

  if (!ctx || ctx.state === 'closed') {
    const instance = createPlaybackAudioContext(Ctor);
    if (typeof instance.decodeAudioData !== 'function' || typeof instance.createBufferSource !== 'function') {
      try {
        void instance.close?.();
      } catch {
        // ignore
      }
      return null;
    }
    ctx = instance;
    lastGaplessCtxState = ctx.state;
    gaplessCtxStateHandler = () => {
      if (!ctx) return;
      const prevState = lastGaplessCtxState;
      const nextState = ctx.state;
      lastGaplessCtxState = nextState;
      dlog(`AUDIO-CTX gapless statechange ${prevState ?? 'unknown'}->${nextState} active=${active ? 1 : 0}`);
      const isInterrupted =
        nextState === ('interrupted' as AudioContextState) || (nextState === 'suspended' && prevState === 'running');
      if (isInterrupted && active) {
        callbacks.onInterrupted?.(nextState);
      } else if (
        nextState === 'running' &&
        (prevState === ('interrupted' as AudioContextState) || prevState === 'suspended')
      ) {
        callbacks.onResumed?.();
      }
    };
    ctx.addEventListener?.('statechange', gaplessCtxStateHandler);
    gainNode = ctx.createGain();
    gainNode.gain.value = volume01;
    gainNode.connect(ctx.destination);
  }
  return ctx;
};

const stopAndDisconnectSource = (source: AudioBufferSourceNode | null | undefined): void => {
  if (!source) return;
  try {
    source.onended = null;
  } catch {
    // ignore
  }
  try {
    source.stop();
  } catch {
    // already stopped or never started
  }
  try {
    source.disconnect();
  } catch {
    // ignore
  }
};

const cancelScheduledNext = (reason?: string): void => {
  adoptedScheduledGen = null;
  pendingNextAfterAdopted = null;
  if (!scheduledNext) return;
  stopAndDisconnectSource(scheduledNext.source);
  scheduledNext = null;
  if (reason) {
    dlog(`GAPLESS cancel-scheduled reason=${reason}`);
  }
};

const readBlobArrayBuffer = async (blob: Blob): Promise<ArrayBuffer> => {
  if (typeof blob.arrayBuffer === 'function') {
    return blob.arrayBuffer();
  }
  return new Response(blob).arrayBuffer();
};

const decodeEntryBuffer = async (audioCtx: AudioContext, entry: PrebufferEntry): Promise<AudioBuffer> => {
  // readBlobArrayBuffer() allocates a fresh ArrayBuffer per call, so detaching it
  // in decodeAudioData cannot mutate entry.blob and avoids an extra 50-85 MB copy.
  const raw = await readBlobArrayBuffer(entry.blob);
  return audioCtx.decodeAudioData(raw);
};

const bindActiveSourceEnded = (source: AudioBufferSourceNode, gen: number): void => {
  source.onended = () => {
    if (!active || active.generation !== gen || !active.playing) return;
    handleActiveBoundaryReached('onended');
  };
};

const scheduleNextIfReady = (): boolean => {
  if (!enabled || !ctx || !gainNode || !active || !active.playing || active.ended) return false;
  if (!desiredNextRemoteSrc) return false;

  // Already scheduled for this exact track and sample-exact boundary.
  if (
    scheduledNext &&
    scheduledNext.remoteSrc === desiredNextRemoteSrc &&
    Math.abs(scheduledNext.scheduledStartCtxTime - active.endCtxTime) < GAPLESS_SCHEDULE_EPSILON_SEC
  ) {
    return true;
  }

  // Reuse active buffer for zero-cost sample-accurate Repeat-1.
  let nextBuffer: AudioBuffer | null = null;
  if (desiredNextRemoteSrc === active.remoteSrc) {
    nextBuffer = active.buffer;
  } else if (decodedNext && decodedNext.remoteSrc === desiredNextRemoteSrc) {
    nextBuffer = decodedNext.buffer;
  }

  if (!nextBuffer) return false;

  cancelScheduledNext();

  const exactNextDuration = getExactBufferDurationSec(nextBuffer);
  const startAt = active.endCtxTime >= ctx.currentTime ? active.endCtxTime : ctx.currentTime;
  const nextSource = ctx.createBufferSource();
  nextSource.buffer = nextBuffer;
  nextSource.connect(gainNode);
  nextSource.start(startAt, 0);

  const nextGen = ++trackGeneration;
  scheduledNext = {
    remoteSrc: desiredNextRemoteSrc,
    buffer: nextBuffer,
    source: nextSource,
    scheduledStartCtxTime: startAt,
    endCtxTime: startAt + exactNextDuration,
    generation: nextGen,
  };

  dlog(
    `GAPLESS scheduled next in ${Math.max(0, startAt - ctx.currentTime).toFixed(2)}s dur=${exactNextDuration.toFixed(3)}s`
  );
  return true;
};

const handleActiveBoundaryReached = (trigger: 'onended' | 'tick'): void => {
  if (!active || !ctx) return;
  const finished = active;

  // Seamless hardware-clock promotion: Track +1 is ALREADY running from exact `endCtxTime`.
  if (
    scheduledNext &&
    (adoptedScheduledGen === scheduledNext.generation ||
      !desiredNextRemoteSrc ||
      scheduledNext.remoteSrc === desiredNextRemoteSrc)
  ) {
    const promoted = scheduledNext;
    const wasAdopted = adoptedScheduledGen === promoted.generation;
    const queuedNextAfter = pendingNextAfterAdopted;
    scheduledNext = null;
    adoptedScheduledGen = null;
    pendingNextAfterAdopted = null;

    // Measured scheduling delta between expected end of Track N and scheduled start of Track N+1.
    const gapMs = Math.max(0, (promoted.scheduledStartCtxTime - finished.endCtxTime) * 1000);
    lastTransitionGapMs = Math.round(gapMs * 1000) / 1000;
    transitionsCount += 1;

    // Detach finished source and release old buffer reference immediately for GC.
    if (finished.source) {
      finished.source.onended = null;
      try {
        finished.source.disconnect();
      } catch {
        // ignore
      }
    }

    if (decodedNext && decodedNext.remoteSrc === promoted.remoteSrc) {
      decodedNext = null;
    }
    if (queuedNextAfter) {
      desiredNextRemoteSrc = queuedNextAfter;
    } else if (desiredNextRemoteSrc === promoted.remoteSrc) {
      desiredNextRemoteSrc = null;
    }

    active = {
      remoteSrc: promoted.remoteSrc,
      buffer: promoted.buffer,
      source: promoted.source,
      startCtxTime: promoted.scheduledStartCtxTime,
      startOffsetSec: 0,
      endCtxTime: promoted.endCtxTime,
      pausedAtSec: 0,
      playing: true,
      ended: false,
      generation: promoted.generation,
    };

    bindActiveSourceEnded(promoted.source, promoted.generation);
    if (desiredNextRemoteSrc) {
      scheduleNextIfReady();
    }
    const promotedDur = getExactBufferDurationSec(promoted.buffer);
    dlog(`GAPLESS promoted trigger=${trigger} gap=${lastTransitionGapMs.toFixed(3)}ms dur=${promotedDur.toFixed(3)}s`);
    // If store already advanced early via adoptScheduledGaplessNext, avoid a second advance.
    if (!wasAdopted) {
      callbacks.onTrackPromoted(promoted.remoteSrc);
    }
    return;
  }

  // No scheduled next track (end of queue, DASH next, or oversized fallback) -> normal track end.
  const finishedDur = getExactBufferDurationSec(finished.buffer);
  finished.playing = false;
  finished.ended = true;
  finished.pausedAtSec = finishedDur;
  if (finished.source) {
    finished.source.onended = null;
    try {
      finished.source.disconnect();
    } catch {
      // ignore
    }
    finished.source = null;
  }
  dlog(`GAPLESS ended trigger=${trigger} (no scheduled next)`);
  callbacks.onTrackEnded(finished.remoteSrc);
};

const startActiveBufferAt = (remoteSrc: string, buffer: AudioBuffer, offsetSec: number, play: boolean): boolean => {
  const audioCtx = ensureContext();
  if (!audioCtx || !gainNode) return false;

  cancelScheduledNext();
  if (active?.source) {
    stopAndDisconnectSource(active.source);
  }

  const exactDuration = getExactBufferDurationSec(buffer);
  const hasSamples =
    typeof buffer.length === 'number' &&
    typeof buffer.sampleRate === 'number' &&
    buffer.length > 0 &&
    buffer.sampleRate > 0;
  const rawClampedOffset = Math.min(Math.max(0, offsetSec), Math.max(0, exactDuration - 0.01));
  const offsetSamples = hasSamples ? Math.min(buffer.length - 1, Math.floor(rawClampedOffset * buffer.sampleRate)) : 0;
  const clampedOffset = hasSamples ? offsetSamples / buffer.sampleRate : rawClampedOffset;
  const remainingDuration = hasSamples
    ? Math.max(0, buffer.length - offsetSamples) / buffer.sampleRate
    : Math.max(0, exactDuration - clampedOffset);
  const gen = ++trackGeneration;

  if (!play) {
    active = {
      remoteSrc,
      buffer,
      source: null,
      startCtxTime: audioCtx.currentTime,
      startOffsetSec: clampedOffset,
      endCtxTime: audioCtx.currentTime + remainingDuration,
      pausedAtSec: clampedOffset,
      playing: false,
      ended: false,
      generation: gen,
    };
    return true;
  }

  if (audioCtx.state === 'suspended' || audioCtx.state === ('interrupted' as AudioContextState)) {
    void audioCtx.resume().catch(() => undefined);
  }

  const source = audioCtx.createBufferSource();
  source.buffer = buffer;
  source.connect(gainNode);
  const startAt = audioCtx.currentTime + GAPLESS_START_LOOKAHEAD_SEC;
  source.start(startAt, clampedOffset);
  bindActiveSourceEnded(source, gen);

  active = {
    remoteSrc,
    buffer,
    source,
    startCtxTime: startAt,
    startOffsetSec: clampedOffset,
    endCtxTime: startAt + remainingDuration,
    pausedAtSec: clampedOffset,
    playing: true,
    ended: false,
    generation: gen,
  };

  scheduleNextIfReady();
  return true;
};

// ======================================================================
// PUBLIC API
// ======================================================================

export const initGapless = (cbs: GaplessCallbacks): void => {
  callbacks = cbs;
};

export const setGaplessEnabled = (value: boolean): void => {
  enabled = Boolean(value);
  if (!enabled) {
    cancelScheduledNext('disabled');
    decodedNext = null;
    decodeGeneration += 1;
    decodeInFlightSrc = null;
  } else {
    scheduleNextIfReady();
  }
};

export const isGaplessEnabled = (): boolean => enabled && isGaplessSupported();

/** Resume an existing Web Audio context inside a user gesture without allocating one prematurely. */
export const warmUpGaplessContext = (): void => {
  if (!enabled || !ctx || ctx.state === 'closed') return;
  try {
    if (ctx.state === 'suspended' || ctx.state === ('interrupted' as AudioContextState)) {
      void ctx.resume().catch(() => undefined);
    }
  } catch {
    // ignore
  }
};

export const setGaplessVolume = (volume: number): void => {
  volume01 = Math.min(1, Math.max(0, Number.isFinite(volume) ? volume : 1));
  if (gainNode && ctx && ctx.state !== 'closed') {
    try {
      gainNode.gain.setValueAtTime(volume01, ctx.currentTime);
    } catch {
      gainNode.gain.value = volume01;
    }
  }
};

export const canUseGaplessForEntry = (entry: PrebufferEntry | null | undefined, durationMs?: number): boolean => {
  if (!entry || !enabled || !isGaplessSupported()) return false;
  if (entry.bytes <= 0 || entry.bytes > MAX_GAPLESS_BLOB_BYTES) return false;
  if (durationMs && durationMs > MAX_GAPLESS_DURATION_SEC * 1000) return false;
  return true;
};

/**
 * Decode and start (or load paused) a pre-buffered entry on the Web Audio gapless engine.
 * Returns `true` if Web Audio took over playback, `false` if caller should fall back to `<audio>`.
 */
export const loadGaplessEntry = async (
  entry: PrebufferEntry,
  opts: { offsetSec?: number; play: boolean; durationMs?: number; shouldPlay?: () => boolean }
): Promise<boolean> => {
  if (!canUseGaplessForEntry(entry, opts.durationMs)) return false;

  const canonical = getCanonicalSrc(entry.remoteSrc) ?? entry.remoteSrc;
  const myLoadGen = ++loadGeneration;

  // Reuse already-decoded buffer when available (zero decode latency!).
  let buffer: AudioBuffer | null = null;
  if (active && active.remoteSrc === canonical) {
    buffer = active.buffer;
  } else if (decodedNext && decodedNext.remoteSrc === canonical) {
    buffer = decodedNext.buffer;
    decodedNext = null;
  }

  // Stop any previously playing/scheduled Web Audio sources immediately so the old track
  // never bleeds over or fires a stale boundary promotion while the new track decodes.
  cancelScheduledNext('load-entry');
  if (active?.source) {
    stopAndDisconnectSource(active.source);
  }
  active = null;

  const audioCtx = ensureContext();
  if (!audioCtx) return false;

  if (!buffer) {
    try {
      buffer = await decodeEntryBuffer(audioCtx, entry);
    } catch (err) {
      dlog(`GAPLESS decode-failed fallback-to-audio`);
      callbacks.onError(canonical, err);
      return false;
    }
  }

  // User skipped, stopped, or loaded another track while decoding.
  if (myLoadGen !== loadGeneration) return false;

  const exactDuration = getExactBufferDurationSec(buffer);
  if (exactDuration > MAX_GAPLESS_DURATION_SEC) {
    dlog(`GAPLESS skip-long dur=${exactDuration.toFixed(0)}s fallback-to-audio`);
    return false;
  }

  const shouldStartPlaying = opts.play && (opts.shouldPlay ? opts.shouldPlay() : true);
  if (
    shouldStartPlaying &&
    (audioCtx.state === 'suspended' || audioCtx.state === ('interrupted' as AudioContextState))
  ) {
    try {
      await Promise.race([
        audioCtx.resume(),
        new Promise<void>((resolve) => {
          setTimeout(resolve, 150);
        }),
      ]);
    } catch {
      // ignore — attempt start anyway
    }
    if (myLoadGen !== loadGeneration) return false;
  }

  const finalPlay = opts.play && (opts.shouldPlay ? opts.shouldPlay() : true);
  const ok = startActiveBufferAt(canonical, buffer, opts.offsetSec ?? 0, finalPlay);
  if (ok) {
    dlog(
      `GAPLESS active play=${finalPlay ? 1 : 0} pos=${(opts.offsetSec ?? 0).toFixed(1)}s dur=${exactDuration.toFixed(3)}s`
    );
  }
  return ok;
};

/**
 * Auto-advance can call loadTrack for Track +1 while that track is already scheduled
 * sample-accurately on the Web Audio clock (just before, or right after, the boundary
 * but before `onended` promoted it). Restarting it from 0 would cancel the scheduled
 * source and replay the track start -> audible glitch / lost gapless transition.
 * Returns true if the scheduled (or just started) Track +1 was kept instead.
 */
export const adoptScheduledGaplessNext = (remoteSrc: string, offsetSec: number = 0): boolean => {
  if (!enabled || !ctx || !scheduledNext || !active) return false;
  if (offsetSec > 0) return false;
  const canonical = getCanonicalSrc(remoteSrc);
  if (!canonical || scheduledNext.remoteSrc !== canonical) return false;

  const untilStartSec = scheduledNext.scheduledStartCtxTime - ctx.currentTime;
  // Manual skip well before the boundary must still jump immediately.
  if (untilStartSec > 0.35) return false;

  // Only force-promote if the active track's final sample has already finished rendering.
  if (ctx.currentTime >= active.endCtxTime + GAPLESS_TICK_PAST_END_MARGIN_SEC) {
    handleActiveBoundaryReached('tick');
    if (active && active.remoteSrc === canonical && active.playing && !active.ended) {
      dlog('GAPLESS adopt scheduled next (promoted on load)');
      return true;
    }
    return false;
  }

  // Boundary imminent: lock scheduledNext against subsequent setGaplessNextRemoteSrc(N+2)
  // calls and let the hardware clock cross the exact sample boundary undisturbed.
  adoptedScheduledGen = scheduledNext.generation;
  dlog(`GAPLESS adopt scheduled next (starts in ${Math.max(0, untilStartSec * 1000).toFixed(1)}ms)`);
  return true;
};

/** Tell the gapless engine which canonical remote URL is next in queue. */
export const setGaplessNextRemoteSrc = (remoteSrc: string | null): void => {
  const canonical = getCanonicalSrc(remoteSrc);

  // If the store already adopted an imminent scheduled Track +1 and immediately queued Track +2,
  // keep Track +1 armed on the hardware clock and defer Track +2 until Track +1 promotes.
  if (scheduledNext && adoptedScheduledGen === scheduledNext.generation && canonical !== scheduledNext.remoteSrc) {
    pendingNextAfterAdopted = canonical;
    if (decodedNext && decodedNext.remoteSrc !== canonical && decodedNext.remoteSrc !== scheduledNext.remoteSrc) {
      decodedNext = null;
    }
    if (decodeInFlightSrc && decodeInFlightSrc !== canonical) {
      decodeGeneration += 1;
      decodeInFlightSrc = null;
    }
    return;
  }

  if (desiredNextRemoteSrc === canonical) {
    scheduleNextIfReady();
    return;
  }

  desiredNextRemoteSrc = canonical;
  cancelScheduledNext('next-changed');

  if (decodedNext && decodedNext.remoteSrc !== canonical) {
    decodedNext = null;
  }
  if (decodeInFlightSrc && decodeInFlightSrc !== canonical) {
    decodeGeneration += 1;
    decodeInFlightSrc = null;
  }

  if (canonical) {
    scheduleNextIfReady();
  }
};

/**
 * Pre-decode Track +1 into `decodedNext` and schedule it at `active.endCtxTime`
 * when Web Audio is currently playing.
 */
export const prepareGaplessNextEntry = async (
  entry: PrebufferEntry | null,
  durationMs?: number,
  opts?: { warmContext?: boolean }
): Promise<boolean> => {
  if (!entry || !canUseGaplessForEntry(entry, durationMs)) return false;

  const canonical = getCanonicalSrc(entry.remoteSrc) ?? entry.remoteSrc;
  const expectedNext = pendingNextAfterAdopted ?? desiredNextRemoteSrc;
  if (expectedNext && expectedNext !== canonical) return false;

  // Repeat-1 reuses `active.buffer` directly — zero extra decode or RAM!
  if (active && active.remoteSrc === canonical) {
    return scheduleNextIfReady();
  }
  if (decodedNext && decodedNext.remoteSrc === canonical) {
    return scheduleNextIfReady();
  }
  if (decodeInFlightSrc === canonical) {
    return false;
  }

  const audioCtx = ensureContext();
  if (!audioCtx) return false;

  const myDecodeGen = ++decodeGeneration;
  decodeInFlightSrc = canonical;

  try {
    const buffer = await decodeEntryBuffer(audioCtx, entry);
    if (decodeInFlightSrc === canonical) {
      decodeInFlightSrc = null;
    }
    if (myDecodeGen !== decodeGeneration || !enabled) return false;
    const latestExpectedNext = pendingNextAfterAdopted ?? desiredNextRemoteSrc;
    if (latestExpectedNext && latestExpectedNext !== canonical) return false;
    const exactDuration = getExactBufferDurationSec(buffer);
    if (exactDuration > MAX_GAPLESS_DURATION_SEC) {
      dlog(`GAPLESS next-skip-long dur=${exactDuration.toFixed(0)}s`);
      return false;
    }

    decodedNext = { remoteSrc: canonical, buffer };
    // Pre-warm the AudioContext render thread while Track 1 (<audio>) is still playing so
    // `ctx.currentTime` and `getOutputTimestamp()` are already live before the handoff boundary.
    if (opts?.warmContext !== false && audioCtx.state === 'suspended') {
      void audioCtx.resume().catch(() => undefined);
    }
    dlog(`GAPLESS next-decoded dur=${exactDuration.toFixed(3)}s`);
    scheduleNextIfReady();
    return true;
  } catch {
    if (decodeInFlightSrc === canonical) {
      decodeInFlightSrc = null;
    }
    dlog(`GAPLESS next-decode-failed (will fallback to audio element)`);
    return false;
  }
};

/** True if Track +1 is already decoded in memory and ready for instant handoff from `<audio>`. */
export const hasDecodedNextFor = (remoteSrc: string | null): boolean => {
  const canonical = getCanonicalSrc(remoteSrc);
  if (!canonical) return false;
  return Boolean(decodedNext && decodedNext.remoteSrc === canonical);
};

/** True if Track +1 is already scheduled sample-accurately on the Web Audio clock. */
export const hasScheduledNextFor = (remoteSrc: string | null): boolean => {
  const canonical = getCanonicalSrc(remoteSrc);
  if (!canonical) return false;
  return Boolean(scheduledNext && scheduledNext.remoteSrc === canonical);
};

/** True while Track +1 is already being decoded in the background. */
export const isGaplessDecodeInFlightFor = (remoteSrc: string | null): boolean => {
  const canonical = getCanonicalSrc(remoteSrc);
  if (!canonical) return false;
  return decodeInFlightSrc === canonical;
};

/**
 * Hand off from cold `<audio>` Track 1 directly into pre-decoded Web Audio Track 2.
 * Compensates for Web Audio's output latency (`getOutputTimestamp` / `baseLatency + outputLatency`)
 * so Track 2's first sample exits the speakers at the exact millisecond Track 1 ends.
 */
export const startDecodedNextHandoff = (remoteSrc: string, delaySec: number = 0): boolean => {
  const canonical = getCanonicalSrc(remoteSrc);
  if (!canonical || !decodedNext || decodedNext.remoteSrc !== canonical) return false;

  const audioCtx = ensureContext();
  if (!audioCtx || !gainNode) return false;

  const buffer = decodedNext.buffer;
  decodedNext = null;
  if (desiredNextRemoteSrc === canonical) {
    desiredNextRemoteSrc = null;
  }
  cancelScheduledNext();
  if (active?.source) {
    stopAndDisconnectSource(active.source);
  }

  if (audioCtx.state === 'suspended' || audioCtx.state === ('interrupted' as AudioContextState)) {
    void audioCtx.resume().catch(() => undefined);
  }

  const gen = ++trackGeneration;
  const clampedDelay = Math.max(0, Math.min(GAPLESS_HANDOFF_MAX_DELAY_SEC, Number.isFinite(delaySec) ? delaySec : 0));
  const aligned = computeSpeakerAlignedStartCtxTime(audioCtx, clampedDelay);
  const minRenderStart = audioCtx.currentTime + GAPLESS_HANDOFF_MIN_RENDER_LEAD_SEC;
  const startAt = Math.max(minRenderStart, aligned.targetCtxTime);
  const exactDuration = getExactBufferDurationSec(buffer);

  const source = audioCtx.createBufferSource();
  source.buffer = buffer;
  source.connect(gainNode);
  source.start(startAt, 0);
  bindActiveSourceEnded(source, gen);

  active = {
    remoteSrc: canonical,
    buffer,
    source,
    startCtxTime: startAt,
    startOffsetSec: 0,
    endCtxTime: startAt + exactDuration,
    pausedAtSec: 0,
    playing: true,
    ended: false,
    generation: gen,
  };

  transitionsCount += 1;
  const speakerDeltaMs = Math.max(0, (startAt - aligned.targetCtxTime) * 1000);
  lastTransitionGapMs = Math.round(speakerDeltaMs * 1000) / 1000;
  dlog(
    `GAPLESS handoff-from-audio rem=${(clampedDelay * 1000).toFixed(1)}ms lat=${(aligned.outputLatencySec * 1000).toFixed(1)}ms${aligned.usedTimestamp ? '(ts)' : ''} renderLead=${((startAt - audioCtx.currentTime) * 1000).toFixed(1)}ms dur=${exactDuration.toFixed(3)}s`
  );
  return true;
};

export const pauseGapless = (): number => {
  loadGeneration += 1;
  if (!active) return 0;

  const pos = getGaplessCurrentTimeSec();
  cancelScheduledNext('pause');
  stopAndDisconnectSource(active.source);
  active.source = null;
  active.pausedAtSec = pos;
  active.playing = false;
  return pos;
};

export const resumeGapless = async (): Promise<boolean> => {
  if (!active || active.ended) return false;
  const audioCtx = ensureContext();
  if (!audioCtx || !gainNode) return false;

  const myLoadGen = ++loadGeneration;
  if (audioCtx.state === 'suspended' || audioCtx.state === ('interrupted' as AudioContextState)) {
    try {
      await audioCtx.resume();
    } catch {
      // ignore — attempt start anyway
    }
  }

  if (myLoadGen !== loadGeneration || !active || active.ended) return false;
  return startActiveBufferAt(active.remoteSrc, active.buffer, active.pausedAtSec, true);
};

export const seekGapless = (targetSec: number): boolean => {
  if (!active) return false;
  const exactDuration = getExactBufferDurationSec(active.buffer);
  const clamped = Math.min(Math.max(0, targetSec), Math.max(0, exactDuration - 0.01));
  cancelScheduledNext('seek');
  active.ended = false;
  if (active.playing) {
    return startActiveBufferAt(active.remoteSrc, active.buffer, clamped, true);
  }
  active.pausedAtSec = clamped;
  active.startOffsetSec = clamped;
  return true;
};

/** Periodic tick to catch background-tab throttled `onended` events and ensure scheduling stays armed. */
export const tickGapless = (): void => {
  if (!active || !active.playing || !ctx) return;

  if (ctx.state === 'suspended' || ctx.state === ('interrupted' as AudioContextState)) {
    void ctx.resume().catch(() => undefined);
    return;
  }

  // Only fire tick-based promotion strictly PAST endCtxTime + 1 render quantum so the
  // finishing track's final samples are never disconnected prematurely.
  if (ctx.currentTime >= active.endCtxTime + GAPLESS_TICK_PAST_END_MARGIN_SEC) {
    handleActiveBoundaryReached('tick');
    return;
  }

  if (!scheduledNext && desiredNextRemoteSrc) {
    scheduleNextIfReady();
  }
};

export const isGaplessActive = (): boolean => active !== null;

export const isGaplessPlaying = (): boolean => Boolean(active && active.playing && !active.ended);

export const isGaplessAudible = (): boolean =>
  Boolean(active && active.playing && !active.ended && active.source && ctx && ctx.state === 'running');

export const isGaplessEnded = (): boolean => Boolean(active && active.ended);

export const isGaplessAlreadyPlayingSrc = (remoteSrc: string | null): boolean => {
  const canonical = getCanonicalSrc(remoteSrc);
  if (!canonical || !active) return false;
  return active.remoteSrc === canonical && active.playing && !active.ended;
};

export const hasGaplessTrackFor = (remoteSrc: string | null): boolean => {
  const canonical = getCanonicalSrc(remoteSrc);
  if (!canonical || !active) return false;
  return active.remoteSrc === canonical && !active.ended;
};

export const getGaplessCurrentTimeSec = (): number => {
  if (!active) return 0;
  const exactDuration = getExactBufferDurationSec(active.buffer);
  if (!active.playing || !ctx) return Math.min(exactDuration, active.pausedAtSec);
  const elapsed = ctx.currentTime - active.startCtxTime;
  return Math.min(exactDuration, Math.max(0, active.startOffsetSec + elapsed));
};

export const getGaplessDurationSec = (): number => (active ? getExactBufferDurationSec(active.buffer) : 0);

export const getGaplessRemainingSec = (): number => {
  if (!active) return Number.POSITIVE_INFINITY;
  return Math.max(0, getExactBufferDurationSec(active.buffer) - getGaplessCurrentTimeSec());
};

export const stopGapless = (opts?: { closeContext?: boolean }): void => {
  loadGeneration += 1;
  decodeGeneration += 1;
  decodeInFlightSrc = null;
  cancelScheduledNext();
  if (active?.source) {
    stopAndDisconnectSource(active.source);
  }
  active = null;
  decodedNext = null;
  desiredNextRemoteSrc = null;

  if (opts?.closeContext && ctx) {
    if (gaplessCtxStateHandler) {
      try {
        ctx.removeEventListener?.('statechange', gaplessCtxStateHandler);
      } catch {
        // ignore
      }
      gaplessCtxStateHandler = null;
    }
    lastGaplessCtxState = null;
    try {
      gainNode?.disconnect();
    } catch {
      // ignore
    }
    try {
      void ctx.close();
    } catch {
      // ignore
    }
    gainNode = null;
    ctx = null;
  }
};

export const getGaplessSnapshot = (): GaplessStateSnapshot => ({
  supported: isGaplessSupported(),
  enabled,
  active: isGaplessActive(),
  playing: isGaplessPlaying(),
  ended: isGaplessEnded(),
  contextState: ctx?.state ?? 'none',
  activeSrc: active?.remoteSrc ?? null,
  decodedNextSrc: decodedNext?.remoteSrc ?? null,
  scheduledNextSrc: scheduledNext?.remoteSrc ?? null,
  currentTimeSec: getGaplessCurrentTimeSec(),
  durationSec: getGaplessDurationSec(),
  scheduledStartCtxTime: scheduledNext?.scheduledStartCtxTime ?? null,
  outputLatencyMs: Math.round(getGaplessOutputLatencySec() * 1000 * 10) / 10,
  transitionsCount,
  lastTransitionGapMs,
});

export const resetGaplessForTest = (): void => {
  stopGapless({ closeContext: true });
  enabled = true;
  volume01 = 1;
  transitionsCount = 0;
  lastTransitionGapMs = null;
  callbacks = {
    onTrackPromoted: () => undefined,
    onTrackEnded: () => undefined,
    onError: () => undefined,
  };
};

/** Best-effort resume of the gapless AudioContext (used during interruption recovery). */
export const resumeGaplessAudioContext = async (): Promise<void> => {
  if (!ctx || ctx.state === 'closed' || ctx.state === 'running') return;
  try {
    await ctx.resume();
  } catch {
    // ignore — may require user gesture
  }
};
