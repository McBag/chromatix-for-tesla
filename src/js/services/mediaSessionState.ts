import { dlog } from 'js/debug/audioDebug';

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
