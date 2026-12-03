/** Ignore a second Media Session pause from the same tap (router + native, or a double event). */
export const mediaSessionPauseToggleDebounceMs = 600;

/**
 * With the double-tap hard stop on, a second pause/stop sooner than this is still the same
 * tap (router + native fire within a few ms of each other).
 */
export const mediaSessionDuplicatePauseMs = 200;

/** A second Tesla-bar tap within this window after the first one hard-stops the stream. */
export const mediaSessionDoubleTapStopMs = 700;

export type MediaSessionPauseDecision =
  'ignore-play-intent' | 'ignore-duplicate' | 'ignore-in-app-pause' | 'pause' | 'resume' | 'hard-stop';

export type MediaSessionPauseActionInput = {
  sincePlayIntentMs: number;
  playIntentGuardMs: number;
  isManualPause: boolean;
  isMediaSessionManualPause: boolean;
  msSinceLastMediaSessionPause: number;
  toggleDebounceMs?: number;
  hardStopOnDoubleTap?: boolean;
  duplicatePauseMs?: number;
  doubleTapStopMs?: number;
};

/**
 * Decide what a Media Session `pause` or `stop` should do.
 * The first tap always pauses at once. A later pause/stop only acts if the current manual
 * pause came from the Tesla bar, not from the in-app pause button. With `hardStopOnDoubleTap`,
 * a second tap inside the double-tap window hard-stops and a later one resumes; without it,
 * the old debounce applies so one tap cannot pause and immediately resume.
 */
export const resolveMediaSessionPauseAction = ({
  sincePlayIntentMs,
  playIntentGuardMs,
  isManualPause,
  isMediaSessionManualPause,
  msSinceLastMediaSessionPause,
  toggleDebounceMs = mediaSessionPauseToggleDebounceMs,
  hardStopOnDoubleTap = false,
  duplicatePauseMs = mediaSessionDuplicatePauseMs,
  doubleTapStopMs = mediaSessionDoubleTapStopMs,
}: MediaSessionPauseActionInput): MediaSessionPauseDecision => {
  if (sincePlayIntentMs < playIntentGuardMs) return 'ignore-play-intent';
  if (isManualPause && isMediaSessionManualPause) {
    if (hardStopOnDoubleTap) {
      if (msSinceLastMediaSessionPause < duplicatePauseMs) return 'ignore-duplicate';
      if (msSinceLastMediaSessionPause < doubleTapStopMs) return 'hard-stop';
      return 'resume';
    }
    if (msSinceLastMediaSessionPause < toggleDebounceMs) return 'ignore-duplicate';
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
