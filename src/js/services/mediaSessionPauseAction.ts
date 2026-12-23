/**
 * Ignore a second Media Session pause/stop sooner than this: it is the duplicate event of the
 * same tap (router + native fire within a few ms of each other). A deliberate second tap after
 * it is a normal resume.
 */
export const mediaSessionDuplicatePauseMs = 200;

/**
 * After the Stop button (exit signal), ignore a Media Session event this soon after the pause
 * as an echo of the stop itself, even when the timed exit lock is 0 minutes.
 */
export const mediaSessionExitDuplicateGuardMs = 700;

export type MediaSessionPauseDecision =
  | 'ignore-play-intent'
  | 'ignore-duplicate'
  | 'ignore-in-app-pause'
  | 'ignore-exit-lock'
  | 'pause'
  | 'resume'
  | 'resume-from-exit';

export type MediaSessionPauseActionInput = {
  sincePlayIntentMs: number;
  playIntentGuardMs: number;
  isManualPause: boolean;
  isMediaSessionManualPause: boolean;
  isLifecyclePause?: boolean;
  isPlaybackAudible?: boolean;
  msSinceLastMediaSessionPause: number;
  duplicatePauseMs?: number;
  exitDuplicateGuardMs?: number;
  isHardStopped?: boolean;
  exitLockRemainingMs?: number;
  msSincePause?: number;
  allowResumeAfterExitLock?: boolean;
};

/**
 * Decide what a Media Session `pause` or `stop` should do.
 * The first tap always pauses at once. A later pause/stop only acts if the current manual
 * pause came from the Tesla bar, not from the in-app pause button: it resumes, except for a
 * duplicate event of the same tap (under `duplicatePauseMs`). There is no double-tap stop;
 * only the Stop button hard-stops.
 *
 * After an exit-signal hard stop, all taps are suppressed during the timed exit lock; once
 * it expires, a single tap resumes when `allowResumeAfterExitLock` is enabled.
 */
export const resolveMediaSessionPauseAction = ({
  sincePlayIntentMs,
  playIntentGuardMs,
  isManualPause,
  isMediaSessionManualPause,
  isLifecyclePause = false,
  isPlaybackAudible = false,
  msSinceLastMediaSessionPause,
  duplicatePauseMs = mediaSessionDuplicatePauseMs,
  exitDuplicateGuardMs = mediaSessionExitDuplicateGuardMs,
  isHardStopped = false,
  exitLockRemainingMs = 0,
  msSincePause = Infinity,
  allowResumeAfterExitLock = false,
}: MediaSessionPauseActionInput): MediaSessionPauseDecision => {
  if (sincePlayIntentMs < playIntentGuardMs) return 'ignore-play-intent';
  if (isPlaybackAudible) return 'pause';
  if (isManualPause && isHardStopped) {
    if (exitLockRemainingMs > 0) return 'ignore-exit-lock';
    if (allowResumeAfterExitLock) {
      // Even with a 0-minute exit timer, ignore an echo event of the stop itself.
      if (msSincePause < exitDuplicateGuardMs) return 'ignore-duplicate';
      return 'resume-from-exit';
    }
    return 'ignore-in-app-pause';
  }
  if (isManualPause && isMediaSessionManualPause) {
    if (msSinceLastMediaSessionPause < duplicatePauseMs) return 'ignore-duplicate';
    return 'resume';
  }
  if (isManualPause && isLifecyclePause) {
    if (msSincePause < exitDuplicateGuardMs) return 'ignore-duplicate';
    return 'resume';
  }
  if (isManualPause) return 'ignore-in-app-pause';
  return 'pause';
};

let pausedFromMediaSession = false;
let lastMediaSessionPauseAt = 0;

export const isMediaSessionManualPause = (): boolean => pausedFromMediaSession;

export const msSinceLastMediaSessionPause = (): number =>
  lastMediaSessionPauseAt ? Date.now() - lastMediaSessionPauseAt : Infinity;

export const noteMediaSessionPause = (now = Date.now()): void => {
  pausedFromMediaSession = true;
  lastMediaSessionPauseAt = now;
};

export const clearMediaSessionPauseOrigin = (): void => {
  pausedFromMediaSession = false;
  lastMediaSessionPauseAt = 0;
};
