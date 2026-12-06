// ======================================================================
// IMPORTS
// ======================================================================

import { dlog } from 'js/debug/audioDebug';

// ======================================================================
// TYPES
// ======================================================================

/**
 * Why playback is waiting for the network. A network stall is never a pause lock:
 * once the connection is back, playback resumes at the same position unless the
 * user paused, stopped, or Grok paused in the meantime.
 */
export type NetworkStallReason =
  'offline' | 'media-error-network' | 'load-failed-unreachable' | 'dash-error' | 'pause-while-buffering' | 'stalled';

export type NetworkStallHandlers = {
  /** True while the user (UI, Tesla bar, Grok, Stop) holds playback paused. */
  isUserPaused: () => boolean;
  /** True when audio is actually flowing again. */
  isAudible: () => boolean;
  /** Reload the current track at the current position and play. */
  retry: (attempt: number) => void;
  /** Give up after the timeout: keep the position and pause normally. */
  giveUp: () => void;
};

export type NetworkPauseInput = {
  offline: boolean;
  stallActive: boolean;
  mediaErrorCode: number | null;
  networkState: number;
  readyState: number;
  msSinceWaiting: number;
};

// ======================================================================
// OPTIONS
// ======================================================================

/** Retry delays after a stall begins (the last value repeats). */
export const networkStallBackoffMs = [2000, 4000, 8000, 15000, 30000];
/** Longest dead zone (e.g. border crossing) that still resumes on its own. */
export const networkStallMaxMs = 10 * 60_000;
/** A `waiting`/`stalled` this recent plus an empty buffer marks a following pause as network-induced. */
export const networkPauseWaitingWindowMs = 15_000;
/** An external pause this close before a network failure was caused by the failure. */
export const externalPauseReclassifyWindowMs = 5_000;

const MEDIA_ERR_NETWORK = 2;
const NETWORK_NO_SOURCE = 3;
const HAVE_CURRENT_DATA = 2;

// ======================================================================
// STATE
// ======================================================================

type StallState = {
  active: boolean;
  reason: NetworkStallReason | null;
  since: number;
  attempts: number;
  positionSec: number;
};

const state: StallState = { active: false, reason: null, since: 0, attempts: 0, positionSec: 0 };
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let handlers: NetworkStallHandlers | null = null;

// ======================================================================
// HELPERS
// ======================================================================

/** `navigator.onLine === false`. Tesla may report `true` without LTE, so this is only a hint. */
export const isBrowserOffline = (): boolean => typeof navigator !== 'undefined' && navigator.onLine === false;

/** Delay before retry number `attempt` (0-based). */
export const networkRetryDelayMs = (attempt: number): number =>
  networkStallBackoffMs[Math.min(Math.max(0, attempt), networkStallBackoffMs.length - 1)];

/**
 * True when an `<audio>` pause that the app did not request was caused by the network
 * (dead zone, buffer ran dry, fetch failed) rather than by Grok, a call, or audio focus.
 */
export const isNetworkInducedPause = ({
  offline,
  stallActive,
  mediaErrorCode,
  networkState,
  readyState,
  msSinceWaiting,
}: NetworkPauseInput): boolean =>
  offline ||
  stallActive ||
  mediaErrorCode === MEDIA_ERR_NETWORK ||
  networkState === NETWORK_NO_SOURCE ||
  (msSinceWaiting < networkPauseWaitingWindowMs && readyState <= HAVE_CURRENT_DATA);

const clearRetryTimer = (): void => {
  if (retryTimer != null) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
};

const scheduleRetry = (delayMs: number): void => {
  clearRetryTimer();
  retryTimer = setTimeout(runRetry, delayMs);
};

const elapsedMs = (now: number = Date.now()): number => (state.active ? Math.max(0, now - state.since) : 0);

function runRetry(): void {
  retryTimer = null;
  if (!state.active || !handlers) return;

  if (handlers.isUserPaused()) {
    cancelNetworkStall('user-paused');
    return;
  }
  if (handlers.isAudible()) {
    endNetworkStall('audible');
    return;
  }
  if (elapsedMs() >= networkStallMaxMs) {
    dlog(`NET give-up after ${Math.round(elapsedMs() / 1000)}s attempts=${state.attempts} -> paused, Play resumes`);
    resetState();
    handlers.giveUp();
    return;
  }

  const delay = networkRetryDelayMs(state.attempts);
  if (isBrowserOffline()) {
    state.attempts += 1;
    dlog(`NET waiting offline (${Math.round(elapsedMs() / 1000)}s) next check in ${delay}ms`);
    scheduleRetry(delay);
    return;
  }

  state.attempts += 1;
  dlog(
    `NET retry #${state.attempts} after ${Math.round(elapsedMs() / 1000)}s -> reload at position, next in ${delay}ms`
  );
  try {
    handlers.retry(state.attempts);
  } catch {
    // keep retrying on the backoff
  }
  scheduleRetry(delay);
}

const resetState = (): void => {
  clearRetryTimer();
  state.active = false;
  state.reason = null;
  state.since = 0;
  state.attempts = 0;
  state.positionSec = 0;
};

// ======================================================================
// PUBLIC API
// ======================================================================

/** Wire the stall controller to the player router (called once from `player.ts`). */
export const configureNetworkStall = (next: NetworkStallHandlers | null): void => {
  handlers = next;
};

export const isNetworkStallActive = (): boolean => state.active;

export const getNetworkStallState = (): Readonly<StallState> => ({ ...state });

/**
 * Enter (or stay in) network-stall mode. Playback stays "playing" for the UI and
 * Tesla bar; retries run on a backoff until audio flows again or the timeout hits.
 */
export const beginNetworkStall = (
  reason: NetworkStallReason,
  positionSec: number = 0,
  now: number = Date.now()
): void => {
  if (state.active) {
    if (positionSec > 0) state.positionSec = positionSec;
    return;
  }
  state.active = true;
  state.reason = reason;
  state.since = now;
  state.attempts = 0;
  state.positionSec = positionSec;
  dlog(`NET stall begin reason=${reason} pos=${positionSec.toFixed(1)}s online=${isBrowserOffline() ? 0 : 1}`);
  scheduleRetry(networkRetryDelayMs(0));
};

/** Connection is back (`online` event): retry right away instead of waiting for the backoff. */
export const retryNetworkStallNow = (trigger: string): void => {
  if (!state.active) return;
  dlog(`NET ${trigger} -> retry now (stalled ${Math.round(elapsedMs() / 1000)}s)`);
  state.attempts = 0;
  clearRetryTimer();
  runRetry();
};

/** Audio is flowing again. */
export const endNetworkStall = (trigger: string): void => {
  if (!state.active) return;
  dlog(
    `NET resumed by ${trigger} after ${Math.round(elapsedMs() / 1000)}s attempts=${state.attempts} pos=${state.positionSec.toFixed(1)}s`
  );
  resetState();
};

/** User pause / Stop / track error: stop auto-resuming. */
export const cancelNetworkStall = (reason: string): void => {
  if (!state.active) return;
  dlog(`NET stall cancelled (${reason}) after ${Math.round(elapsedMs() / 1000)}s - no auto-resume`);
  resetState();
};

/** Reset module state (unit tests). */
export const resetNetworkStallMemory = (): void => {
  resetState();
  handlers = null;
};

// ======================================================================
// ERROR CLASSIFICATION
// ======================================================================

/**
 * How the store should react to a playback error:
 * - `network`: dead zone — stall mode, resume at the same position (no skip, no toast).
 * - `transient`: retry the same track at the same position (bounded).
 * - `probe-transient` / `probe-fatal`: check the host first; unreachable means `network`,
 *   reachable means `transient` (DASH segment/manifest errors) or `fatal` (skip a broken file).
 */
export type PlaybackErrorAction = 'network' | 'transient' | 'probe-transient' | 'probe-fatal';

export const classifyPlaybackError = ({
  mediaErrorCode,
  isDashEvent,
  offline,
  stallActive,
}: {
  mediaErrorCode: number | null;
  isDashEvent: boolean;
  offline: boolean;
  stallActive: boolean;
}): PlaybackErrorAction => {
  if (offline || stallActive || mediaErrorCode === MEDIA_ERR_NETWORK) return 'network';
  if (mediaErrorCode === 3 /* MEDIA_ERR_DECODE */) return 'transient';
  if (isDashEvent && mediaErrorCode == null) return 'probe-transient';
  return 'probe-fatal';
};
