// ======================================================================
// IMPORTS
// ======================================================================

import { dlog } from 'js/debug/audioDebug';

// ======================================================================
// TYPES
// ======================================================================

type StallEngine = 'native' | 'dash';
type StallReason = 'buffering' | 'silent' | 'seeking' | 'startup';

export type WatchdogSample = {
  engine: StallEngine;
  hasSource: boolean;
  isUserPaused: boolean;
  isHardStopped: boolean;
  isAtTrackEnd: boolean;
  isNetworkStallActive: boolean;
  isOffline: boolean;
  paused: boolean;
  ended: boolean;
  seeking: boolean;
  readyState: number;
  currentTimeSec: number;
  savedPositionSec: number;
  hidden: boolean;
  now?: number;
};

type WatchdogAction =
  | { type: 'none' }
  | { type: 'handoff-offline'; positionSec: number; reason: StallReason; stalledMs: number }
  | { type: 'soft'; attempt: number; positionSec: number; reason: StallReason; stalledMs: number }
  | { type: 'reload'; attempt: number; positionSec: number; reason: StallReason; stalledMs: number }
  | { type: 'give-up'; attempts: number; positionSec: number; reason: StallReason; stalledMs: number };

type WatchdogStateSnapshot = {
  recovering: boolean;
  engine: StallEngine | null;
  stallReason: StallReason | null;
  stalledSince: number;
  stalledAtSec: number;
  attempts: number;
  lastProgressAt: number;
  lastSampleTimeSec: number;
  hasProgressed: boolean;
  nextAttemptAt: number;
};

// ======================================================================
// OPTIONS
// ======================================================================

/** Buffer-dry / waiting stall threshold when the tab is visible. */
export const bufferingStallMsVisible = 6_000;
/** Buffer-dry / waiting stall threshold when the tab is hidden (coarser Tesla timers). */
export const bufferingStallMsHidden = 8_000;
/** Silent hang (no waiting/stalled event, readyState >= 3, currentTime frozen) while visible. */
export const silentStallMsVisible = 8_000;
/** Silent hang threshold while hidden. */
export const silentStallMsHidden = 10_000;
/** Hang before any progress moved after load/resume while visible. */
export const startupStallMsVisible = 10_000;
/** Hang before any progress moved after load/resume while hidden. */
export const startupStallMsHidden = 12_000;
/** Stuck while `element.seeking === true`. */
export const seekingStallMs = 10_000;
/** Cooldown backoff after each recovery attempt (attempt 1..5). */
export const watchdogBackoffMs = [4_000, 8_000, 15_000, 25_000, 30_000];
/** Maximum consecutive recovery attempts before pausing cleanly (circuit breaker). */
export const maxWatchdogRecoveries = 5;

const bufferingEventWindowMs = 15_000;
const minProgressDeltaSec = 0.15;
const recoveryConfirmDeltaSec = 0.5;
const unseekableRecoveryConfirmDeltaSec = 2.0;
const HAVE_CURRENT_DATA = 2;

// ======================================================================
// STATE
// ======================================================================

type InternalState = {
  engine: StallEngine | null;
  lastSampleTimeSec: number;
  lastProgressAt: number | null;
  hasProgressed: boolean;
  lastBufferingEventAt: number;
  recovering: boolean;
  stalledSince: number;
  stalledAtSec: number;
  stallReason: StallReason | null;
  attempts: number;
  lastAttemptAt: number;
  nextAttemptAt: number;
  recoveryProgressBaseSec: number | null;
  backwardCandidateSec: number | null;
  backwardCandidateLastSec: number | null;
};

const state: InternalState = {
  engine: null,
  lastSampleTimeSec: 0,
  lastProgressAt: null,
  hasProgressed: false,
  lastBufferingEventAt: 0,
  recovering: false,
  stalledSince: 0,
  stalledAtSec: 0,
  stallReason: null,
  attempts: 0,
  lastAttemptAt: 0,
  nextAttemptAt: 0,
  recoveryProgressBaseSec: null,
  backwardCandidateSec: null,
  backwardCandidateLastSec: null,
};

// ======================================================================
// HELPERS
// ======================================================================

const clearRecoveryState = (): void => {
  state.recovering = false;
  state.stalledSince = 0;
  state.stalledAtSec = 0;
  state.stallReason = null;
  state.attempts = 0;
  state.lastAttemptAt = 0;
  state.nextAttemptAt = 0;
  state.recoveryProgressBaseSec = null;
  state.backwardCandidateSec = null;
  state.backwardCandidateLastSec = null;
};

const backoffForAttempt = (attempt: number): number =>
  watchdogBackoffMs[Math.min(Math.max(0, attempt - 1), watchdogBackoffMs.length - 1)];

const confirmRecovered = (ct: number, now: number, engine: StallEngine | null): void => {
  const attempts = state.attempts;
  const stalledSec = state.stalledSince > 0 ? Math.max(0, Math.round((now - state.stalledSince) / 1000)) : 0;
  const label = engine ?? state.engine ?? 'native';
  dlog(`STALL recovered engine=${label} after=${attempts} pos=${ct.toFixed(1)}s stalled=${stalledSec}s`);
  clearRecoveryState();
  state.lastSampleTimeSec = ct;
  state.lastProgressAt = now;
  state.hasProgressed = true;
};

const recordSample = (ct: number, now: number, engine?: StallEngine): boolean => {
  if (engine) state.engine = engine;
  if (!Number.isFinite(ct) || ct < 0) return false;

  if (state.lastProgressAt == null) {
    state.lastSampleTimeSec = ct;
    state.lastProgressAt = now;
    return false;
  }

  if (state.recovering) {
    // Near or past the stalled position: require >= 0.5 s of genuine forward progress.
    if (ct >= state.stalledAtSec - 1.5) {
      state.backwardCandidateSec = null;
      state.backwardCandidateLastSec = null;
      const base = state.recoveryProgressBaseSec ?? state.stalledAtSec;
      if (ct < base) {
        state.recoveryProgressBaseSec = ct;
      } else if (ct >= base + recoveryConfirmDeltaSec) {
        confirmRecovered(ct, now, engine ?? state.engine);
        return true;
      } else if (state.recoveryProgressBaseSec == null) {
        state.recoveryProgressBaseSec = base;
      }
      return false;
    }

    // Far behind the stalled position (e.g. an unseekable stream that restarted from 0):
    // ignore a reset-to-0 blip, only confirm if playback genuinely advances for >= 2 s.
    if (
      state.backwardCandidateSec == null ||
      state.backwardCandidateLastSec == null ||
      ct < state.backwardCandidateLastSec
    ) {
      state.backwardCandidateSec = ct;
      state.backwardCandidateLastSec = ct;
      return false;
    }
    if (ct > state.backwardCandidateLastSec) {
      state.backwardCandidateLastSec = ct;
      if (ct >= state.backwardCandidateSec + unseekableRecoveryConfirmDeltaSec) {
        confirmRecovered(ct, now, engine ?? state.engine);
        return true;
      }
    }
    return false;
  }

  // Normal playback: forward movement resets the stall clock.
  if (ct >= state.lastSampleTimeSec + minProgressDeltaSec) {
    state.lastSampleTimeSec = ct;
    state.lastProgressAt = now;
    state.hasProgressed = true;
    state.backwardCandidateSec = null;
    state.backwardCandidateLastSec = null;
    return true;
  }

  // Backward jump (e.g. collapsed buffer reset to 0 or un-notified loop wrap):
  // never treat a single jump to 0 as progress, only accept it once it advances >= 0.5 s.
  if (ct < state.lastSampleTimeSec - 1.0) {
    if (
      state.backwardCandidateSec == null ||
      state.backwardCandidateLastSec == null ||
      ct < state.backwardCandidateLastSec
    ) {
      state.backwardCandidateSec = ct;
      state.backwardCandidateLastSec = ct;
      return false;
    }
    if (ct > state.backwardCandidateLastSec) {
      state.backwardCandidateLastSec = ct;
      if (ct >= state.backwardCandidateSec + recoveryConfirmDeltaSec) {
        state.lastSampleTimeSec = ct;
        state.lastProgressAt = now;
        state.hasProgressed = true;
        state.backwardCandidateSec = null;
        state.backwardCandidateLastSec = null;
        return true;
      }
    }
  }

  return false;
};

const classifyStall = (sample: WatchdogSample, now: number): { reason: StallReason; thresholdMs: number } => {
  if (sample.seeking) {
    return { reason: 'seeking', thresholdMs: seekingStallMs };
  }
  if (!state.hasProgressed) {
    return {
      reason: 'startup',
      thresholdMs: sample.hidden ? startupStallMsHidden : startupStallMsVisible,
    };
  }
  const recentBuffering = state.lastBufferingEventAt > 0 && now - state.lastBufferingEventAt < bufferingEventWindowMs;
  if (sample.readyState <= HAVE_CURRENT_DATA || recentBuffering) {
    return {
      reason: 'buffering',
      thresholdMs: sample.hidden ? bufferingStallMsHidden : bufferingStallMsVisible,
    };
  }
  return {
    reason: 'silent',
    thresholdMs: sample.hidden ? silentStallMsHidden : silentStallMsVisible,
  };
};

// ======================================================================
// PUBLIC API
// ======================================================================

/** True while the stall watchdog is actively trying to recover a hung track. */
export const isWatchdogRecovering = (): boolean => state.recovering;

/**
 * True when `currentTime` has not advanced for at least `staleMs`. Used by
 * `networkStall`'s `isAudible` check so a frozen `readyState >= 3` element cannot
 * falsely declare playback audible.
 */
export const isWatchdogProgressFrozen = (now: number = Date.now(), staleMs: number = 1_500): boolean => {
  if (state.lastProgressAt == null) return false;
  return now - state.lastProgressAt >= staleMs;
};

/** Return a read-only snapshot of the watchdog state (diagnostics & tests). */
export const getWatchdogState = (): Readonly<WatchdogStateSnapshot> => ({
  recovering: state.recovering,
  engine: state.engine,
  stallReason: state.stallReason,
  stalledSince: state.stalledSince,
  stalledAtSec: state.stalledAtSec,
  attempts: state.attempts,
  lastProgressAt: state.lastProgressAt ?? 0,
  lastSampleTimeSec: state.lastSampleTimeSec,
  hasProgressed: state.hasProgressed,
  nextAttemptAt: state.nextAttemptAt,
});

/**
 * Notify the watchdog that playback started or reloaded.
 * On a recovery reload (`isRecoveryReload: true`), the active attempt count and
 * stall timestamp are preserved so repeated failed reloads still escalate and hit
 * the circuit breaker instead of looping forever.
 */
export const noteWatchdogPlaybackStart = (
  positionSec: number = 0,
  opts?: { isRecoveryReload?: boolean; now?: number }
): void => {
  const now = opts?.now ?? Date.now();
  const pos = Number.isFinite(positionSec) && positionSec > 0 ? positionSec : 0;

  if (opts?.isRecoveryReload) {
    state.lastSampleTimeSec = pos;
    state.recoveryProgressBaseSec = state.stalledAtSec;
    state.backwardCandidateSec = null;
    state.backwardCandidateLastSec = null;
    return;
  }

  clearRecoveryState();
  state.lastSampleTimeSec = pos;
  state.lastProgressAt = now;
  state.hasProgressed = false;
  state.lastBufferingEventAt = 0;
};

/** Notify the watchdog of an intentional seek so it does not look like a stall. */
export const noteWatchdogSeek = (targetSec: number, now: number = Date.now()): void => {
  const pos = Number.isFinite(targetSec) && targetSec > 0 ? targetSec : 0;
  if (state.recovering) {
    dlog(`STALL recovery reset (user-seek pos=${pos.toFixed(1)}s)`);
    clearRecoveryState();
  }
  state.lastSampleTimeSec = pos;
  state.lastProgressAt = now;
  state.lastBufferingEventAt = 0;
};

/**
 * Record a `waiting` or `stalled` media event without resetting the progress clock,
 * so repeated events during nudges cannot starve the hang watchdog.
 */
export const noteWatchdogBufferingEvent = (
  _eventType: 'waiting' | 'stalled',
  positionSec: number = 0,
  now: number = Date.now()
): void => {
  state.lastBufferingEventAt = now;
  if (state.lastProgressAt == null) {
    state.lastSampleTimeSec = Number.isFinite(positionSec) && positionSec > 0 ? positionSec : 0;
    state.lastProgressAt = now;
  }
};

/** Record a live `currentTime` sample (e.g. from `timeupdate`). */
export const noteWatchdogProgressSample = (
  currentTimeSec: number,
  engine?: StallEngine,
  now: number = Date.now()
): void => {
  recordSample(currentTimeSec, now, engine);
};

/** Disarm and clear all watchdog state (manual pause, Stop, unload, external pause). */
export const resetWatchdog = (reason?: string, now: number = Date.now()): void => {
  if (state.recovering && reason) {
    const stalledSec = state.stalledSince > 0 ? Math.max(0, Math.round((now - state.stalledSince) / 1000)) : 0;
    dlog(`STALL recovery cancelled (${reason}) after=${state.attempts} stalled=${stalledSec}s`);
  }
  clearRecoveryState();
  state.lastSampleTimeSec = 0;
  state.lastProgressAt = null;
  state.hasProgressed = false;
  state.lastBufferingEventAt = 0;
};

/**
 * Evaluate current playback health and decide whether to do nothing, hand off to
 * offline `networkStall`, nudge softly, force-reload the stream at the saved
 * position, or give up cleanly after the circuit-breaker limit.
 *
 * Never acts when the user, Stop, or an external pause holds playback paused.
 */
export const evaluateWatchdog = (sample: WatchdogSample): WatchdogAction => {
  const now = sample.now ?? Date.now();

  // Absolute invariant: never interfere with a manual, Stop, or external pause.
  if (sample.isUserPaused || sample.isHardStopped || !sample.hasSource || sample.isAtTrackEnd) {
    if (state.recovering) {
      const cancelReason = sample.isHardStopped
        ? 'hard-stop'
        : sample.isUserPaused
          ? 'user-paused'
          : sample.isAtTrackEnd
            ? 'track-end'
            : 'no-source';
      resetWatchdog(cancelReason, now);
    }
    return { type: 'none' };
  }

  const ct = Number.isFinite(sample.currentTimeSec) && sample.currentTimeSec >= 0 ? sample.currentTimeSec : 0;
  const savedPos =
    Number.isFinite(sample.savedPositionSec) && sample.savedPositionSec > 0 ? sample.savedPositionSec : ct;

  // Always track real currentTime movement (also keeps isWatchdogProgressFrozen accurate
  // while networkStall is active).
  const progressed = recordSample(ct, now, sample.engine);
  if (progressed) {
    return { type: 'none' };
  }

  // While networkStall already owns backoff retries, do not double-trigger.
  if (sample.isNetworkStallActive) {
    return { type: 'none' };
  }

  const { reason, thresholdMs } = classifyStall(sample, now);

  if (state.recovering) {
    if (now < state.nextAttemptAt) {
      return { type: 'none' };
    }

    const pos = state.stalledAtSec > 0 ? state.stalledAtSec : savedPos;
    const stalledMs = Math.max(0, now - state.stalledSince);
    const activeReason = state.stallReason ?? reason;

    if (sample.isOffline) {
      dlog(
        `STALL offline engine=${sample.engine} reason=${activeReason} pos=${pos.toFixed(1)}s stalled=${(stalledMs / 1000).toFixed(1)}s -> networkStall`
      );
      clearRecoveryState();
      return { type: 'handoff-offline', positionSec: pos, reason: activeReason, stalledMs };
    }

    if (state.attempts >= maxWatchdogRecoveries) {
      const totalAttempts = state.attempts;
      dlog(
        `STALL give-up engine=${sample.engine} after=${totalAttempts} pos=${pos.toFixed(1)}s stalled=${Math.round(stalledMs / 1000)}s -> paused, Play resumes`
      );
      clearRecoveryState();
      return { type: 'give-up', attempts: totalAttempts, positionSec: pos, reason: activeReason, stalledMs };
    }

    state.attempts += 1;
    state.lastAttemptAt = now;
    const cooldown = backoffForAttempt(state.attempts);
    state.nextAttemptAt = now + cooldown;
    state.recoveryProgressBaseSec = state.stalledAtSec;
    state.backwardCandidateSec = null;
    state.backwardCandidateLastSec = null;
    dlog(
      `STALL retry #${state.attempts}/${maxWatchdogRecoveries} engine=${sample.engine} action=reload reason=${activeReason} pos=${pos.toFixed(1)}s rs=${sample.readyState} paused=${sample.paused ? 1 : 0} hidden=${sample.hidden ? 1 : 0} stalled=${(stalledMs / 1000).toFixed(1)}s nextIn=${cooldown}ms`
    );
    return { type: 'reload', attempt: state.attempts, positionSec: pos, reason: activeReason, stalledMs };
  }

  const stuckMs = state.lastProgressAt != null ? Math.max(0, now - state.lastProgressAt) : 0;
  if (stuckMs < thresholdMs) {
    return { type: 'none' };
  }

  if (sample.isOffline) {
    dlog(
      `STALL offline engine=${sample.engine} reason=${reason} pos=${savedPos.toFixed(1)}s stalled=${(stuckMs / 1000).toFixed(1)}s -> networkStall`
    );
    return { type: 'handoff-offline', positionSec: savedPos, reason, stalledMs: stuckMs };
  }

  state.recovering = true;
  state.stalledSince = state.lastProgressAt ?? now;
  state.stalledAtSec = savedPos;
  state.stallReason = reason;
  state.attempts = 1;
  state.lastAttemptAt = now;
  const cooldown = backoffForAttempt(1);
  state.nextAttemptAt = now + cooldown;
  state.recoveryProgressBaseSec = savedPos;
  state.backwardCandidateSec = null;
  state.backwardCandidateLastSec = null;

  // If the element has no loaded metadata at all or falsely ended, skip straight to reload.
  const firstAction: 'soft' | 'reload' = sample.ended || sample.readyState === 0 ? 'reload' : 'soft';
  dlog(
    `STALL detected engine=${sample.engine} reason=${reason} pos=${savedPos.toFixed(1)}s rs=${sample.readyState} paused=${sample.paused ? 1 : 0} hidden=${sample.hidden ? 1 : 0} stalled=${(stuckMs / 1000).toFixed(1)}s -> recovery #1/${maxWatchdogRecoveries} (${firstAction}) nextIn=${cooldown}ms`
  );
  return { type: firstAction, attempt: 1, positionSec: savedPos, reason, stalledMs: stuckMs };
};
