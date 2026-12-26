// ======================================================================
// SINGLE-TRACK FLAC PRE-BUFFER MANAGER
// ======================================================================
//
// Pre-fetches the next 1 upcoming queued audio track into a local Blob
// (and Object URL) within a Tesla-safe byte budget once the currently
// playing track is fully buffered, so:
//   1. Cellular dead zones / border roaming play seamlessly into Track +1
//      with zero network calls.
//   2. Decoded Web Audio gapless playback can decode Track +1 from local
//      memory with zero network latency.
//   3. Played and stale tracks are revoked (`URL.revokeObjectURL`) and
//      dropped immediately to prevent Chromium OOM tab kills.

import { dlog } from 'js/debug/audioDebug';

// ======================================================================
// CONSTANTS & TYPES
// ======================================================================

export const MIN_PREBUFFER_TRACKS = 1;
export const DEFAULT_PREBUFFER_TRACKS = 1;
export const MAX_PREBUFFER_TRACKS = 1;

/** 150 MB RAM budget for the single pre-buffered upcoming track (typical 25-90 MB FLACs). */
export const PREBUFFER_BUDGET_BYTES_STANDARD = 150 * 1024 * 1024;

/** Cooldown before retrying a URL whose pre-fetch failed (prevents tight error loops). */
const FAILURE_BACKOFF_MS = 15_000;
/** Minimum hold time between yield state flips to prevent abortInFlight ping-pong on fluctuating networks. */
export const PREBUFFER_YIELD_MIN_HOLD_MS = 4_000;
/**
 * Compact streamed Uint8Array chunks into an off-heap Blob every 2 MB so V8's external
 * ArrayBuffer memory stays bounded instead of spiking to 40-60 MB and triggering GC pauses.
 */
export const PREBUFFER_BLOB_BATCH_BYTES = 2 * 1024 * 1024;
/** Yield to the event loop at batch boundaries if a burst drained chunks for >= 12 ms continuously. */
const PREBUFFER_STREAM_YIELD_MS = 12;
const MAX_NORMALIZED_URL_CACHE = 64;

export interface PrebufferEntry {
  remoteSrc: string;
  blob: Blob;
  blobUrl: string;
  bytes: number;
  contentType: string;
  createdAt: number;
}

export interface PrebufferStats {
  maxUpcomingTracks: number;
  budgetBytes: number;
  totalBytes: number;
  cachedCount: number;
  cachedRemoteSrcs: string[];
  pinnedSrc: string | null;
  inFlightSrc: string | null;
  yielded: boolean;
  revokedCount: number;
}

export interface QueueWindowParams {
  currentSrc: string | null;
  upcomingSrcs: string[];
  /** Keep stale outside-window blobs until post-switch settle completes (while within byte budget). */
  deferEvict?: boolean;
  onTrackBuffered?: (remoteSrc: string, entry: PrebufferEntry) => void;
  onTrackFailed?: (remoteSrc: string) => void;
}

// ======================================================================
// HELPERS
// ======================================================================

/** Always normalises any legacy stored track count (1/2/3/invalid) to the fixed depth of 1. */
export const normalizePrebufferTrackCount = (_value?: unknown): 1 => DEFAULT_PREBUFFER_TRACKS;

export const getBudgetBytesForTrackCount = (_count?: number): number => PREBUFFER_BUDGET_BYTES_STANDARD;

const fmtMB = (bytes: number): string => (bytes / (1024 * 1024)).toFixed(1);

const normalizedUrlCache = new Map<string, string>();

const normalizeUrl = (src: string | null | undefined): string | null => {
  if (!src || typeof src !== 'string') return null;
  const trimmed = src.trim();
  if (!trimmed) return null;
  const isAbsolute = /^(?:https?|blob|data):/i.test(trimmed);
  if (isAbsolute) {
    const cached = normalizedUrlCache.get(trimmed);
    if (cached !== undefined) return cached;
  }
  let normalized: string;
  try {
    const base = typeof location !== 'undefined' ? location.href : 'http://localhost/';
    normalized = new URL(trimmed, base).href;
  } catch {
    normalized = trimmed;
  }
  if (isAbsolute) {
    if (normalizedUrlCache.size >= MAX_NORMALIZED_URL_CACHE) {
      normalizedUrlCache.clear();
    }
    normalizedUrlCache.set(trimmed, normalized);
  }
  return normalized;
};

const isFetchableAudioUrl = (src: string): boolean => {
  if (/^(?:blob|data):/i.test(src)) return false;
  return /^https?:/i.test(src);
};

const inferContentType = (src: string, headerType: string | null): string => {
  const cleanHeader = headerType?.split(';')[0]?.trim();
  if (cleanHeader && cleanHeader !== 'application/octet-stream') return cleanHeader;
  const lower = src.toLowerCase();
  if (lower.includes('.flac')) return 'audio/flac';
  if (lower.includes('.mp3')) return 'audio/mpeg';
  if (lower.includes('.m4a') || lower.includes('.aac')) return 'audio/mp4';
  if (lower.includes('.ogg') || lower.includes('.opus')) return 'audio/ogg';
  if (lower.includes('.wav')) return 'audio/wav';
  return cleanHeader || 'audio/flac';
};

// ======================================================================
// MANAGER STATE
// ======================================================================

let maxUpcomingTracks: 1 = DEFAULT_PREBUFFER_TRACKS;
let budgetBytesOverride: number | null = null;
let pinnedRemoteSrc: string | null = null;
let upcomingQueue: string[] = [];
let onTrackBufferedCb: ((remoteSrc: string, entry: PrebufferEntry) => void) | null = null;
let onTrackFailedCb: ((remoteSrc: string) => void) | null = null;

const entries = new Map<string, PrebufferEntry>();
const blobUrlToRemote = new Map<string, string>();
const failedAt = new Map<string, number>();

let windowGeneration = 0;
let pumpRunning = false;
let pumpPending = false;
let yieldedForActiveStream = false;
let lastYieldChangeAt = 0;
let pendingYieldReleaseTimer: number | null = null;

const cancelPendingYieldRelease = (): void => {
  if (pendingYieldReleaseTimer != null && typeof window !== 'undefined') {
    window.clearTimeout(pendingYieldReleaseTimer);
    pendingYieldReleaseTimer = null;
  }
};

let revokedCount = 0;

interface InFlightFetch {
  remoteSrc: string;
  slotIndex: number;
  controller: AbortController;
  generation: number;
}

let inFlight: InFlightFetch | null = null;

const activeBudgetBytes = (): number =>
  budgetBytesOverride != null ? budgetBytesOverride : getBudgetBytesForTrackCount(maxUpcomingTracks);

const getTotalBytes = (): number => {
  let sum = 0;
  for (const entry of entries.values()) {
    sum += entry.bytes;
  }
  return sum;
};

const countCachedUpcoming = (): number => {
  let count = 0;
  for (const src of upcomingQueue) {
    if (entries.has(src)) count += 1;
  }
  return count;
};

const revokeAndDelete = (remoteSrc: string): number => {
  const entry = entries.get(remoteSrc);
  if (!entry) return 0;
  entries.delete(remoteSrc);
  blobUrlToRemote.delete(entry.blobUrl);
  try {
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(entry.blobUrl);
    }
  } catch {
    // ignore
  }
  revokedCount += 1;
  return entry.bytes;
};

const abortInFlight = (reason: string): void => {
  if (!inFlight) return;
  const current = inFlight;
  inFlight = null;
  try {
    current.controller.abort();
  } catch {
    // ignore
  }
  dlog(`PREBUF abort slot=+${current.slotIndex + 1} reason=${reason}`);
};

const evictOutsideWindow = (reason: string): number => {
  const keep = new Set<string>();
  if (pinnedRemoteSrc) keep.add(pinnedRemoteSrc);
  for (const src of upcomingQueue) keep.add(src);

  let evictedCount = 0;
  let freedBytes = 0;
  for (const key of Array.from(entries.keys())) {
    if (!keep.has(key)) {
      freedBytes += revokeAndDelete(key);
      evictedCount += 1;
    }
  }
  if (evictedCount > 0) {
    dlog(
      `PREBUF evict count=${evictedCount} freed=${fmtMB(freedBytes)}MB mem=${fmtMB(getTotalBytes())}/${fmtMB(activeBudgetBytes())}MB reason=${reason}`
    );
  }
  return freedBytes;
};

/** Evict lower-priority upcoming tracks (+3, then +2) to free room for priority slot +1. */
const evictLowerPriorityForSlot = (targetSlotIndex: number, neededBytes: number): void => {
  const budget = activeBudgetBytes();
  let freedBytes = 0;
  let evictedCount = 0;
  for (let i = upcomingQueue.length - 1; i > targetSlotIndex; i--) {
    if (getTotalBytes() + neededBytes <= budget) break;
    const candidate = upcomingQueue[i];
    if (candidate === pinnedRemoteSrc) continue;
    if (entries.has(candidate)) {
      freedBytes += revokeAndDelete(candidate);
      evictedCount += 1;
    }
  }
  if (evictedCount > 0) {
    dlog(
      `PREBUF evict count=${evictedCount} freed=${fmtMB(freedBytes)}MB mem=${fmtMB(getTotalBytes())}/${fmtMB(budget)}MB reason=budget-priority`
    );
  }
};

// ======================================================================
// STREAMING FETCH WITH BUDGET ENFORCEMENT
// ======================================================================

const fetchTrackWithinBudget = async (
  remoteSrc: string,
  slotIndex: number,
  controller: AbortController,
  generation: number
): Promise<PrebufferEntry | 'aborted' | 'budget-skip' | 'failed'> => {
  const isPriorityFirst = slotIndex === 0;
  const budget = activeBudgetBytes();

  if (typeof fetch !== 'function') return 'failed';
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'failed';

  let response: Response;
  try {
    // Low priority: the browser should prefer the active <audio> stream's own requests.
    const init: RequestInit & { priority?: 'low' | 'high' | 'auto' } = {
      signal: controller.signal,
      priority: 'low',
    };
    response = await fetch(remoteSrc, init);
  } catch {
    return controller.signal.aborted || generation !== windowGeneration ? 'aborted' : 'failed';
  }

  if (controller.signal.aborted || generation !== windowGeneration) return 'aborted';
  if (!response.ok) return 'failed';

  const contentType = inferContentType(remoteSrc, response.headers?.get?.('content-type') ?? null);
  const rawLength = response.headers?.get?.('content-length');
  const declaredBytes = rawLength ? Number.parseInt(rawLength, 10) : NaN;

  if (Number.isFinite(declaredBytes) && declaredBytes > 0) {
    if (isPriorityFirst) {
      if (getTotalBytes() + declaredBytes > budget) {
        evictLowerPriorityForSlot(slotIndex, declaredBytes);
      }
    } else if (getTotalBytes() + declaredBytes > budget) {
      try {
        controller.abort();
      } catch {
        // ignore
      }
      dlog(
        `PREBUF skip-budget slot=+${slotIndex + 1} need=${fmtMB(declaredBytes)}MB mem=${fmtMB(getTotalBytes())}/${fmtMB(budget)}MB`
      );
      return 'budget-skip';
    }
  }

  // Stream chunks when ReadableStream is available so chunked responses cannot blow the budget.
  // Compact every 2 MB of Uint8Arrays into an off-heap Blob handle to avoid 50+ MB V8 GC cliffs.
  const blobParts: BlobPart[] = [];
  const pendingChunks: BlobPart[] = [];
  let pendingBytes = 0;
  let receivedBytes = 0;
  let lastYieldAt = Date.now();

  try {
    const body = response.body;
    if (body && typeof body.getReader === 'function') {
      const reader = body.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (controller.signal.aborted || generation !== windowGeneration) {
            void reader.cancel().catch(() => undefined);
            return 'aborted';
          }
          if (value && value.byteLength > 0) {
            receivedBytes += value.byteLength;
            if (!isPriorityFirst && getTotalBytes() + receivedBytes > budget) {
              try {
                controller.abort();
              } catch {
                // ignore
              }
              void reader.cancel().catch(() => undefined);
              dlog(
                `PREBUF skip-budget slot=+${slotIndex + 1} streamed=${fmtMB(receivedBytes)}MB mem=${fmtMB(getTotalBytes())}/${fmtMB(budget)}MB`
              );
              return 'budget-skip';
            }
            pendingChunks.push(value);
            pendingBytes += value.byteLength;
            if (pendingBytes >= PREBUFFER_BLOB_BATCH_BYTES) {
              blobParts.push(new Blob(pendingChunks));
              pendingChunks.length = 0;
              pendingBytes = 0;
              const now = Date.now();
              if (now - lastYieldAt >= PREBUFFER_STREAM_YIELD_MS && typeof setTimeout === 'function') {
                await new Promise<void>((resolve) => setTimeout(resolve, 0));
                lastYieldAt = Date.now();
                if (controller.signal.aborted || generation !== windowGeneration) {
                  void reader.cancel().catch(() => undefined);
                  return 'aborted';
                }
              }
            }
          }
        }
      } finally {
        try {
          reader.releaseLock();
        } catch {
          // ignore
        }
      }
    } else if (typeof response.arrayBuffer === 'function') {
      const buf = await response.arrayBuffer();
      if (controller.signal.aborted || generation !== windowGeneration) return 'aborted';
      receivedBytes = buf.byteLength;
      if (!isPriorityFirst && getTotalBytes() + receivedBytes > budget) {
        dlog(
          `PREBUF skip-budget slot=+${slotIndex + 1} need=${fmtMB(receivedBytes)}MB mem=${fmtMB(getTotalBytes())}/${fmtMB(budget)}MB`
        );
        return 'budget-skip';
      }
      blobParts.push(buf);
    } else if (typeof response.blob === 'function') {
      const b = await response.blob();
      if (controller.signal.aborted || generation !== windowGeneration) return 'aborted';
      receivedBytes = b.size;
      if (!isPriorityFirst && getTotalBytes() + receivedBytes > budget) {
        dlog(
          `PREBUF skip-budget slot=+${slotIndex + 1} need=${fmtMB(receivedBytes)}MB mem=${fmtMB(getTotalBytes())}/${fmtMB(budget)}MB`
        );
        return 'budget-skip';
      }
      blobParts.push(b);
    } else {
      return 'failed';
    }
  } catch {
    return controller.signal.aborted || generation !== windowGeneration ? 'aborted' : 'failed';
  }

  if (controller.signal.aborted || generation !== windowGeneration) return 'aborted';
  if (receivedBytes <= 0) return 'failed';

  // Ensure track is still in our active window after awaiting network I/O.
  const stillNeeded = remoteSrc === pinnedRemoteSrc || upcomingQueue.includes(remoteSrc);
  if (!stillNeeded) return 'aborted';

  if (isPriorityFirst && getTotalBytes() + receivedBytes > budget) {
    evictLowerPriorityForSlot(slotIndex, receivedBytes);
  }

  if (pendingChunks.length > 0) {
    blobParts.push(...pendingChunks);
    pendingChunks.length = 0;
    pendingBytes = 0;
  }
  const blob = new Blob(blobParts, { type: contentType });
  const blobUrl = URL.createObjectURL(blob);
  const entry: PrebufferEntry = {
    remoteSrc,
    blob,
    blobUrl,
    bytes: blob.size || receivedBytes,
    contentType,
    createdAt: Date.now(),
  };

  // Replace any stale copy cleanly.
  if (entries.has(remoteSrc)) {
    revokeAndDelete(remoteSrc);
  }
  entries.set(remoteSrc, entry);
  blobUrlToRemote.set(blobUrl, remoteSrc);
  failedAt.delete(remoteSrc);
  return entry;
};

const pumpPrefetchQueue = async (): Promise<void> => {
  if (yieldedForActiveStream) return;
  if (pumpRunning) {
    pumpPending = true;
    return;
  }
  pumpRunning = true;

  try {
    do {
      pumpPending = false;
      if (yieldedForActiveStream) break;
      const gen = windowGeneration;
      const budget = activeBudgetBytes();

      for (let slotIndex = 0; slotIndex < upcomingQueue.length; slotIndex++) {
        if (gen !== windowGeneration || yieldedForActiveStream) break;

        const remoteSrc = upcomingQueue[slotIndex];
        if (!remoteSrc || !isFetchableAudioUrl(remoteSrc)) continue;
        if (entries.has(remoteSrc)) continue;

        const prevFail = failedAt.get(remoteSrc);
        if (prevFail != null && Date.now() - prevFail < FAILURE_BACKOFF_MS) continue;

        if (typeof navigator !== 'undefined' && navigator.onLine === false) break;

        // Free any stale entries whose eviction was deferred before downloading Track +1.
        evictOutsideWindow('prefetch-cleanup');

        // Track +2 / +3 stop immediately if budget is already full.
        if (slotIndex > 0 && getTotalBytes() >= budget) {
          dlog(
            `PREBUF skip-budget slot=+${slotIndex + 1} mem=${fmtMB(getTotalBytes())}/${fmtMB(budget)}MB (budget full)`
          );
          break;
        }

        const controller = new AbortController();
        inFlight = { remoteSrc, slotIndex, controller, generation: gen };
        dlog(
          `PREBUF start slot=+${slotIndex + 1} tracks=${countCachedUpcoming()}/${maxUpcomingTracks} mem=${fmtMB(getTotalBytes())}/${fmtMB(budget)}MB`
        );

        const result = await fetchTrackWithinBudget(remoteSrc, slotIndex, controller, gen);
        if (inFlight && inFlight.controller === controller) {
          inFlight = null;
        }

        if (gen !== windowGeneration) break;

        if (result === 'aborted') {
          break;
        }
        if (result === 'budget-skip') {
          // Remaining later slots are unlikely to fit either, but if a smaller track follows we can stop
          // or continue; stopping preserves strict queue order (+1 before +2 before +3).
          break;
        }
        if (result === 'failed') {
          failedAt.set(remoteSrc, Date.now());
          dlog(`PREBUF failed slot=+${slotIndex + 1}`);
          try {
            onTrackFailedCb?.(remoteSrc);
          } catch {
            // listener errors must not break the prebuffer loop
          }
          continue;
        }

        dlog(
          `PREBUF ready slot=+${slotIndex + 1} size=${fmtMB(result.bytes)}MB tracks=${countCachedUpcoming()}/${maxUpcomingTracks} mem=${fmtMB(getTotalBytes())}/${fmtMB(budget)}MB`
        );
        try {
          onTrackBufferedCb?.(remoteSrc, result);
        } catch {
          // listener errors must not break the prebuffer loop
        }
      }
    } while (pumpPending);
  } finally {
    pumpRunning = false;
  }
};

// ======================================================================
// PUBLIC API
// ======================================================================

/** Configure pre-buffer options (upcoming count is fixed to 1; optional test budget override). */
export const configurePrebuffer = (opts: { maxUpcomingTracks?: number; budgetBytes?: number | null }): void => {
  if (opts.maxUpcomingTracks !== undefined) {
    maxUpcomingTracks = normalizePrebufferTrackCount(opts.maxUpcomingTracks);
  }
  if (opts.budgetBytes !== undefined) {
    budgetBytesOverride = opts.budgetBytes;
  }
  const budget = activeBudgetBytes();
  let shrank = false;
  if (upcomingQueue.length > maxUpcomingTracks) {
    upcomingQueue = upcomingQueue.slice(0, maxUpcomingTracks);
    windowGeneration += 1;
    shrank = true;
    if (inFlight && !upcomingQueue.includes(inFlight.remoteSrc)) {
      abortInFlight('config-shrink');
    }
    evictOutsideWindow('config-shrink');
  }
  if (getTotalBytes() > budget) {
    evictOutsideWindow('config-budget');
    evictLowerPriorityForSlot(0, 0);
  }
  if (!shrank && upcomingQueue.length > 0) {
    void pumpPrefetchQueue();
  }
};

/** Flush any cached blobs outside the active pinned + upcoming window (e.g. after post-switch settle). */
export const flushDeferredEviction = (reason: string = 'post-switch-settle'): number => evictOutsideWindow(reason);

/**
 * Pin the currently playing track so its local blob URL stays valid until track change/stop.
 * When `deferEvict` is true and total cached bytes remain within the budget, stale blobs are
 * kept untouched until `flushDeferredEviction()` runs after the post-switch settle window.
 */
export const pinCurrentTrack = (src: string | null, opts?: { deferEvict?: boolean }): void => {
  const canonical = getCanonicalSrc(src);
  pinnedRemoteSrc = canonical;
  if (opts?.deferEvict && getTotalBytes() <= activeBudgetBytes()) {
    return;
  }
  evictOutsideWindow('pin-change');
};

/**
 * Update the active pre-buffer queue window (`currentSrc` + next 1 upcoming track).
 * Aborts obsolete fetches, revokes stale blobs (unless deferred within budget), and downloads Track +1.
 */
export const setQueueWindow = ({
  currentSrc,
  upcomingSrcs,
  deferEvict,
  onTrackBuffered,
  onTrackFailed,
}: QueueWindowParams): void => {
  if (onTrackBuffered !== undefined) {
    onTrackBufferedCb = onTrackBuffered;
  }
  if (onTrackFailed !== undefined) {
    onTrackFailedCb = onTrackFailed;
  }

  const nextPinned = getCanonicalSrc(currentSrc);
  const dedupedUpcoming: string[] = [];
  for (const raw of upcomingSrcs || []) {
    const canon = getCanonicalSrc(raw);
    if (!canon || !isFetchableAudioUrl(canon)) continue;
    if (dedupedUpcoming.includes(canon)) continue;
    dedupedUpcoming.push(canon);
    if (dedupedUpcoming.length >= maxUpcomingTracks) break;
  }

  const sameWindow =
    pinnedRemoteSrc === nextPinned &&
    upcomingQueue.length === dedupedUpcoming.length &&
    upcomingQueue.every((src, i) => src === dedupedUpcoming[i]);

  pinnedRemoteSrc = nextPinned;
  upcomingQueue = dedupedUpcoming;

  if (!sameWindow) {
    windowGeneration += 1;

    // Abort in-flight fetch if it is no longer needed OR a higher-priority slot is uncached.
    if (inFlight) {
      const newSlot = upcomingQueue.indexOf(inFlight.remoteSrc);
      const higherPriorityMissing =
        newSlot > 0 && upcomingQueue.slice(0, newSlot).some((s) => !entries.has(s) && isFetchableAudioUrl(s));
      if (newSlot === -1 || higherPriorityMissing) {
        abortInFlight(newSlot === -1 ? 'queue-change' : 'higher-priority');
      } else {
        inFlight.slotIndex = newSlot;
        inFlight.generation = windowGeneration;
      }
    }
  }

  const shouldDeferEvict = Boolean(deferEvict) && getTotalBytes() <= activeBudgetBytes();
  if (!shouldDeferEvict) {
    evictOutsideWindow('queue-change');
  }

  if (upcomingQueue.length > 0) {
    void pumpPrefetchQueue();
  }
};

/**
 * Yield background pre-buffering to the active remote audio stream.
 * While yielded, any in-flight fetch is immediately aborted (without applying failure backoff)
 * and no new pre-fetches start until released (active stream buffered, local source, or paused).
 */
export const setPrebufferYielded = (
  yielded: boolean,
  reason: string = 'priority',
  opts?: { immediate?: boolean; now?: number }
): void => {
  const next = Boolean(yielded);
  if (next) {
    cancelPendingYieldRelease();
  }
  if (yieldedForActiveStream === next) return;
  const now = opts?.now ?? Date.now();
  // Yielding TO the active stream is always immediate: background pre-buffering must never keep
  // competing for bandwidth during the hold window. Only releasing the yield is held back,
  // except on pause or once the explicit post-switch quiet settle timer completes.
  const bypassHold =
    Boolean(opts?.immediate) || next || (!next && (reason === 'pause' || reason === 'post-switch-settle'));
  const elapsed = lastYieldChangeAt > 0 ? now - lastYieldChangeAt : Infinity;
  if (!bypassHold && elapsed < PREBUFFER_YIELD_MIN_HOLD_MS) {
    if (!next && pendingYieldReleaseTimer == null && typeof window !== 'undefined') {
      const remainingMs = Math.max(0, PREBUFFER_YIELD_MIN_HOLD_MS - elapsed);
      pendingYieldReleaseTimer = window.setTimeout(() => {
        pendingYieldReleaseTimer = null;
        if (!yieldedForActiveStream) return;
        yieldedForActiveStream = false;
        lastYieldChangeAt = Date.now();
        dlog(`PREBUF yield off reason=${reason}:deferred`);
        if (upcomingQueue.length > 0) {
          void pumpPrefetchQueue();
        }
      }, remainingMs);
    }
    return;
  }
  cancelPendingYieldRelease();
  yieldedForActiveStream = next;
  lastYieldChangeAt = now;
  if (next) {
    if (inFlight) {
      abortInFlight(`yield:${reason}`);
    }
    dlog(`PREBUF yield on reason=${reason}`);
  } else {
    dlog(`PREBUF yield off reason=${reason}`);
    if (upcomingQueue.length > 0) {
      void pumpPrefetchQueue();
    }
  }
};

/** Return true while background pre-buffering is yielded to the active remote audio stream. */
export const isPrebufferYielded = (): boolean => yieldedForActiveStream;

/** Kick the sequential pre-buffer loop (e.g. when returning online after a dead zone). */
export const resumePrebufferPump = (): void => {
  failedAt.clear();
  if (!yieldedForActiveStream && upcomingQueue.length > 0) {
    void pumpPrefetchQueue();
  }
};

/** Return the cached entry for a remote URL (or its corresponding blob URL), if pre-buffered. */
export const getPrebufferEntry = (src: string | null | undefined): PrebufferEntry | null => {
  const canonical = getCanonicalSrc(src);
  if (!canonical) return null;
  return entries.get(canonical) ?? null;
};

/** Return true if the track is already cached locally in memory. */
export const hasPrebufferedTrack = (src: string | null | undefined): boolean => getPrebufferEntry(src) !== null;

/** Return the local blob URL if pre-buffered, otherwise the original src. */
export const getPlayableSrc = (src: string): string => {
  const entry = getPrebufferEntry(src);
  return entry ? entry.blobUrl : src;
};

/** Map a prebuffer blob URL back to its canonical remote URL (or normalize a remote URL). */
export const getCanonicalSrc = (src: string | null | undefined): string | null => {
  if (!src || typeof src !== 'string') return null;
  const mapped = blobUrlToRemote.get(src);
  if (mapped) return mapped;
  const normalized = normalizeUrl(src);
  if (!normalized) return null;
  return blobUrlToRemote.get(normalized) ?? normalized;
};

/** Return true if the given URL is a live blob URL owned by the pre-buffer cache. */
export const isPrebufferedBlobUrl = (src: string | null | undefined): boolean => {
  if (!src || typeof src !== 'string') return false;
  return blobUrlToRemote.has(src);
};

/** Abort all in-flight prefetches and revoke every cached blob URL (Stop, Logout, Server/Library switch). */
export const clearPrebuffer = (reason: string = 'clear'): void => {
  windowGeneration += 1;
  abortInFlight(reason);
  cancelPendingYieldRelease();
  yieldedForActiveStream = false;
  lastYieldChangeAt = 0;
  pinnedRemoteSrc = null;
  upcomingQueue = [];
  failedAt.clear();

  let count = 0;
  let freedBytes = 0;
  for (const key of Array.from(entries.keys())) {
    freedBytes += revokeAndDelete(key);
    count += 1;
  }
  if (count > 0) {
    dlog(`PREBUF clear count=${count} freed=${fmtMB(freedBytes)}MB reason=${reason}`);
  }
};

/** Snapshot current pre-buffer state for diagnostics and tests. */
export const getPrebufferStats = (): PrebufferStats => ({
  maxUpcomingTracks,
  budgetBytes: activeBudgetBytes(),
  totalBytes: getTotalBytes(),
  cachedCount: entries.size,
  cachedRemoteSrcs: Array.from(entries.keys()),
  pinnedSrc: pinnedRemoteSrc,
  inFlightSrc: inFlight?.remoteSrc ?? null,
  yielded: yieldedForActiveStream,
  revokedCount,
});

/** Full reset for unit tests. */
export const resetPrebufferForTest = (): void => {
  clearPrebuffer('test-reset');
  normalizedUrlCache.clear();
  pumpRunning = false;
  pumpPending = false;
  maxUpcomingTracks = DEFAULT_PREBUFFER_TRACKS;
  budgetBytesOverride = null;
  onTrackBufferedCb = null;
  onTrackFailedCb = null;
  revokedCount = 0;
};
