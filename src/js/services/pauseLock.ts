// ======================================================================
// IMPORTS
// ======================================================================

import { dlog } from 'js/debug/audioDebug';
import { mediaSessionExitDuplicateGuardMs } from './mediaSessionPauseAction';
import { mediaSessionPausePolicy } from './mediaSessionPausePolicy';

// ======================================================================
// TYPES
// ======================================================================

/** Origin of the active pause lock. */
export type PauseSource = 'user' | 'media-session' | 'external' | 'exit' | 'init' | 'lifecycle' | 'interruption';

/** Snapshot of the persistent pause-lock state. */
export type PauseLockSnapshot = {
  userPaused: boolean;
  source: PauseSource | null;
  pausedAt: number;
  exitLockUntil: number;
};

/** Outcome for an incoming Media Session `play` action while paused. */
export type MediaSessionPlayDecision = 'allow' | 'allow-exit-tap-resume' | 'suppress-pause-lock' | 'suppress-exit-lock';

export type MediaSessionPlayDecisionInput = {
  pauseLockEnabled: boolean;
  isUserPaused: boolean;
  pauseSource: PauseSource | null;
  isHardStopped: boolean;
  sincePauseMs: number;
  exitLockRemainingMs: number;
  allowResumeAfterExitLock: boolean;
  duplicateGuardMs?: number;
};

// ======================================================================
// STATE
// ======================================================================

const STORAGE_KEY = 'chromatix_pause_lock_v1';
const VALID_SOURCES = new Set<PauseSource>([
  'user',
  'media-session',
  'external',
  'exit',
  'init',
  'lifecycle',
  'interruption',
]);

const state: PauseLockSnapshot = {
  userPaused: false,
  source: null,
  pausedAt: 0,
  exitLockUntil: 0,
};

let exitLockExpiryTimer: number | null = null;

// ======================================================================
// PERSISTENCE
// ======================================================================

const cancelExitLockTimer = (): void => {
  if (exitLockExpiryTimer != null) {
    window.clearTimeout(exitLockExpiryTimer);
    exitLockExpiryTimer = null;
  }
};

const persistState = (): void => {
  if (typeof window === 'undefined') return;
  try {
    if (!state.userPaused) {
      localStorage.removeItem(STORAGE_KEY);
      return;
    }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore storage quota / privacy errors
  }
};

const scheduleExitLockExpiryLog = (now: number): void => {
  cancelExitLockTimer();
  if (typeof window === 'undefined') return;
  if (!state.userPaused || state.source !== 'exit' || state.exitLockUntil <= now) return;
  const delayMs = Math.max(0, state.exitLockUntil - now);
  exitLockExpiryTimer = window.setTimeout(() => {
    exitLockExpiryTimer = null;
    if (!state.userPaused || state.source !== 'exit') return;
    const elapsedMs = state.pausedAt ? Math.max(0, Date.now() - state.pausedAt) : delayMs;
    const nextHint = mediaSessionPausePolicy.allowMediaSessionResumeAfterExitLock
      ? 'single tap can now resume'
      : 'strict mode: in-page Play only';
    dlog(`PAUSE-LOCK expired after ${elapsedMs}ms (exit-signal remains paused; ${nextHint})`);
  }, delayMs);
};

// ======================================================================
// PUBLIC API
// ======================================================================

/** Restore persisted pause-lock state from `localStorage` (called during player init). */
export const hydratePauseLock = (now: number = Date.now()): PauseLockSnapshot => {
  cancelExitLockTimer();
  if (typeof window !== 'undefined') {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<PauseLockSnapshot>;
        if (parsed.userPaused === true) {
          const source =
            typeof parsed.source === 'string' && VALID_SOURCES.has(parsed.source as PauseSource)
              ? (parsed.source as PauseSource)
              : 'user';
          const pausedAt =
            typeof parsed.pausedAt === 'number' && Number.isFinite(parsed.pausedAt) && parsed.pausedAt > 0
              ? parsed.pausedAt
              : now;
          const exitLockUntil =
            source === 'exit' &&
            typeof parsed.exitLockUntil === 'number' &&
            Number.isFinite(parsed.exitLockUntil) &&
            parsed.exitLockUntil > 0
              ? parsed.exitLockUntil
              : 0;
          state.userPaused = true;
          state.source = source;
          state.pausedAt = pausedAt;
          state.exitLockUntil = exitLockUntil;
          scheduleExitLockExpiryLog(now);
          const rem = exitLockRemainingMs(now);
          dlog(
            `PAUSE-LOCK hydrated source=${source} sincePause=${Math.max(0, now - pausedAt)}ms${rem > 0 ? ` exitLockRemaining=${rem}ms` : ''}`
          );
          return getPauseLockState();
        }
      }
    } catch {
      // ignore corrupted storage
    }
  }
  return getPauseLockState();
};

/** Return a copy of the current pause-lock snapshot. */
export const getPauseLockState = (): PauseLockSnapshot => ({ ...state });

/** True while playback is locked in a paused state until an explicit user play. */
export const isUserPaused = (): boolean => state.userPaused;

/** Return what triggered the active pause lock, or `null` when playing. */
export const getPauseSource = (): PauseSource | null => state.source;

/** Milliseconds elapsed since playback was paused, or `Infinity` if not paused. */
export const msSinceUserPause = (now: number = Date.now()): number =>
  state.userPaused && state.pausedAt > 0 ? Math.max(0, now - state.pausedAt) : Infinity;

/** Remaining milliseconds in the timed exit-signal lock, or `0` when inactive/expired. */
export const exitLockRemainingMs = (now: number = Date.now()): number => {
  if (!mediaSessionPausePolicy.pauseLockEnabled) return 0;
  if (!state.userPaused || state.source !== 'exit' || state.exitLockUntil <= 0) return 0;
  return Math.max(0, state.exitLockUntil - now);
};

/** True while the timed exit-signal lock after the Stop button is active. */
export const isExitLockActive = (now: number = Date.now()): boolean => exitLockRemainingMs(now) > 0;

/**
 * Engage the pause lock for a user, Tesla-bar, external (Grok/OS), exit-signal, or
 * initial paused-load pause. Upgrading an existing pause to `'exit'` arms the timed
 * exit lock; an `'init'` pause never downgrades an already-active pause source.
 */
export const engagePauseLock = (
  source: PauseSource,
  opts?: { now?: number; exitLockMs?: number }
): PauseLockSnapshot => {
  const now = opts?.now ?? Date.now();

  // Never downgrade an existing user/media-session/external/exit pause to 'init', 'lifecycle', or 'interruption'.
  if (
    (source === 'init' || source === 'lifecycle' || source === 'interruption') &&
    state.userPaused &&
    state.source &&
    state.source !== 'init' &&
    state.source !== 'lifecycle' &&
    state.source !== 'interruption'
  ) {
    return getPauseLockState();
  }
  // Never downgrade an active 'lifecycle' pause to 'init' or 'interruption'.
  if ((source === 'init' || source === 'interruption') && state.userPaused && state.source === 'lifecycle') {
    return getPauseLockState();
  }
  // Never downgrade an active 'interruption' pause to 'init' (upgrading to 'lifecycle' is allowed).
  if (source === 'init' && state.userPaused && state.source === 'interruption') {
    return getPauseLockState();
  }
  // Never downgrade an active exit-signal pause to a weaker pause source.
  if (state.userPaused && state.source === 'exit' && source !== 'exit') {
    return getPauseLockState();
  }

  state.userPaused = true;
  state.source = source;
  state.pausedAt = now;

  if (source === 'exit') {
    const configuredMs = mediaSessionPausePolicy.pauseLockEnabled
      ? Math.max(0, mediaSessionPausePolicy.exitPauseLockMinutes) * 60_000
      : 0;
    const lockMs = opts?.exitLockMs != null ? Math.max(0, opts.exitLockMs) : configuredMs;
    state.exitLockUntil = lockMs > 0 ? now + lockMs : 0;
    scheduleExitLockExpiryLog(now);
    if (lockMs > 0) {
      dlog(`PAUSE-LOCK started source=exit duration=${lockMs}ms (${mediaSessionPausePolicy.exitPauseLockMinutes}min)`);
    }
  } else {
    cancelExitLockTimer();
    state.exitLockUntil = 0;
  }

  persistState();
  return getPauseLockState();
};

/** Clear the pause lock on an explicit user play or track selection. */
export const clearPauseLock = (reason: string = 'user-play', now: number = Date.now()): void => {
  const wasExitLockActive = isExitLockActive(now);
  const remaining = wasExitLockActive ? exitLockRemainingMs(now) : 0;
  const sincePause = msSinceUserPause(now);

  cancelExitLockTimer();
  state.userPaused = false;
  state.source = null;
  state.pausedAt = 0;
  state.exitLockUntil = 0;
  persistState();

  if (wasExitLockActive) {
    dlog(`PAUSE-LOCK cleared early by ${reason} (remaining=${remaining}ms sincePause=${sincePause}ms)`);
  }
};

/** Reset in-memory pause-lock state without touching `localStorage` (used by unit tests). */
export const resetPauseLockMemory = (): void => {
  cancelExitLockTimer();
  state.userPaused = false;
  state.source = null;
  state.pausedAt = 0;
  state.exitLockUntil = 0;
};

/** Log a suppressed phantom-play event to the `?debug=1` overlay and remote log. */
export const logSuppressedPhantomPlay = (trigger: string, extra?: string, now: number = Date.now()): void => {
  const sincePause = msSinceUserPause(now);
  const sinceText = Number.isFinite(sincePause) ? `${sincePause}ms` : 'n/a';
  const remaining = exitLockRemainingMs(now);
  const exitText = remaining > 0 ? ` exitLockRemaining=${remaining}ms` : '';
  const extraText = extra ? ` ${extra}` : '';
  dlog(
    `PHANTOM PLAY suppressed source=${trigger} pauseSource=${state.source ?? 'none'} sincePause=${sinceText}${exitText}${extraText}`
  );
};

/**
 * Decide whether an incoming Media Session `play` action should resume playback or be
 * suppressed as a phantom play.
 *
 * Conservative heuristic:
 * - While paused normally (`user`, `media-session`, `external`, `init`), unsolicited
 *   Media Session `play` is suppressed (Tesla sends `pause` for its centre square, whereas
 *   vehicle exit / Bluetooth / Grok-end sends `play`).
 * - After an exit signal (`exit` / hard-stop), everything is suppressed for the timed
 *   exit lock (`exitPauseLockMinutes`, default 2 min). Once that window expires, a single
 *   tap (`play` or `pause`) resumes unless `?pauseLock=strict` is set.
 */
export const resolveMediaSessionPlayAction = ({
  pauseLockEnabled,
  isUserPaused: paused,
  pauseSource,
  isHardStopped,
  sincePauseMs,
  exitLockRemainingMs: remainingMs,
  allowResumeAfterExitLock,
  duplicateGuardMs = mediaSessionExitDuplicateGuardMs,
}: MediaSessionPlayDecisionInput): MediaSessionPlayDecision => {
  if (!pauseLockEnabled || !paused) return 'allow';

  if (isHardStopped || pauseSource === 'exit') {
    if (remainingMs > 0 || sincePauseMs < duplicateGuardMs) {
      return 'suppress-exit-lock';
    }
    return allowResumeAfterExitLock ? 'allow-exit-tap-resume' : 'suppress-pause-lock';
  }

  if (pauseSource === 'interruption') {
    return 'allow';
  }

  return 'suppress-pause-lock';
};

/**
 * Media Session seek while paused: a seek never starts playback, so it is allowed during
 * normal pauses (`user`, `media-session`, `init` after a paused reload). It stays blocked
 * after Stop (`exit` / hard stop) and external (Grok/OS) pauses, where phantom bar events occur.
 */
export const isSeekBlockedByPauseLock = ({
  pauseLockEnabled,
  isUserPaused: paused,
  pauseSource,
  isHardStopped,
}: {
  pauseLockEnabled: boolean;
  isUserPaused: boolean;
  pauseSource: PauseSource | null;
  isHardStopped: boolean;
}): boolean => {
  if (!pauseLockEnabled || !paused) return false;
  return isHardStopped || pauseSource === 'exit' || pauseSource === 'external';
};
