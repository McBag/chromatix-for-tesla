import { dlog } from 'js/debug/audioDebug';

/** Minimum interval between steady-state `setPositionState` IPC writes while playing. */
export const MEDIA_SESSION_POSITION_THROTTLE_MS = 3_000;
/** Position drift threshold (seconds) that triggers an immediate resync despite throttling. */
const MEDIA_SESSION_POSITION_DRIFT_SEC = 1.5;
/** Duration change threshold (seconds) indicating a track change or resolved duration. */
const MEDIA_SESSION_DURATION_EPSILON_SEC = 0.5;
/** Paused position change threshold (seconds) that triggers an immediate paused seek update. */
const MEDIA_SESSION_PAUSED_POSITION_EPSILON_SEC = 0.25;

interface LastPositionWrite {
  playbackState: MediaSessionPlaybackState;
  duration: number;
  position: number;
  writtenAtMs: number;
}

let lastPositionWrite: LastPositionWrite | null = null;

/**
 * Deduplicated helper for updating `navigator.mediaSession.playbackState`.
 * Writes only when the target state differs from the current Media Session state,
 * avoiding redundant Chromium IPC / audio-focus churn on playstate transitions.
 */
export const setMediaSessionPlaybackState = (nextState: MediaSessionPlaybackState): boolean => {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return false;
  try {
    if (navigator.mediaSession.playbackState === nextState) return false;
    navigator.mediaSession.playbackState = nextState;
    if (nextState === 'playing') {
      dlog('MS playing');
    }
    return true;
  } catch {
    return false;
  }
};

/**
 * Throttled & deduplicated wrapper around `navigator.mediaSession.setPositionState`.
 * Chromium interpolates playback position locally from `playbackRate`, so hammering
 * `setPositionState` 10-14x/sec while hidden only floods Mojo IPC. Writes immediately on
 * state/track changes, explicit seeks (`force: true`), or drift > 1.5s, and at most once
 * every 3s during steady playback (skipping identical paused re-writes).
 */
export const setMediaSessionPositionState = (
  playbackState: MediaSessionPlaybackState,
  positionSec: number,
  durationSec: number,
  opts?: { force?: boolean; now?: number }
): boolean => {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator)) return false;
  if (typeof navigator.mediaSession.setPositionState !== 'function') return false;
  if (!Number.isFinite(durationSec) || durationSec <= 0) return false;

  const clampedPosition = Math.min(Math.max(Number.isFinite(positionSec) ? positionSec : 0, 0), durationSec);
  const now = opts?.now ?? Date.now();
  const force = Boolean(opts?.force);

  if (!force && lastPositionWrite) {
    const sameState = lastPositionWrite.playbackState === playbackState;
    const sameDuration = Math.abs(lastPositionWrite.duration - durationSec) <= MEDIA_SESSION_DURATION_EPSILON_SEC;
    if (sameState && sameDuration) {
      if (playbackState === 'paused') {
        if (Math.abs(clampedPosition - lastPositionWrite.position) < MEDIA_SESSION_PAUSED_POSITION_EPSILON_SEC) {
          return false;
        }
      } else {
        const elapsedMs = Math.max(0, now - lastPositionWrite.writtenAtMs);
        const expectedPosition = Math.min(durationSec, lastPositionWrite.position + elapsedMs / 1000);
        const driftSec = Math.abs(clampedPosition - expectedPosition);
        if (elapsedMs < MEDIA_SESSION_POSITION_THROTTLE_MS && driftSec < MEDIA_SESSION_POSITION_DRIFT_SEC) {
          return false;
        }
      }
    }
  }

  try {
    navigator.mediaSession.setPositionState({
      duration: durationSec,
      position: clampedPosition,
      playbackRate: 1,
    });
    lastPositionWrite = {
      playbackState,
      duration: durationSec,
      position: clampedPosition,
      writtenAtMs: now,
    };
    return true;
  } catch {
    // setPositionState may reject invalid states on some Chromium builds
    return false;
  }
};

/** Clear cached Media Session position state (on unload / hardStop / unit tests). */
export const resetMediaSessionPositionState = (): void => {
  lastPositionWrite = null;
};
