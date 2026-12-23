import { useEffect, useRef, useState } from 'react';
import { useSelector } from 'react-redux';

import { dlog } from 'js/debug/audioDebug';
import * as playerX from 'js/services/player';
import {
  clearMediaSessionPauseOrigin,
  isMediaSessionManualPause,
  mediaSessionDuplicatePauseMs,
  msSinceLastMediaSessionPause,
  noteMediaSessionPause,
  resolveMediaSessionPauseAction,
} from 'js/services/mediaSessionPauseAction';
import {
  describeMediaSessionPausePolicy,
  mediaSessionPausePolicy,
  subscribeMediaSessionPausePolicy,
} from 'js/services/mediaSessionPausePolicy';
import { setMediaSessionPlaybackState } from 'js/services/mediaSessionState';
import { isSeekBlockedByPauseLock, resolveMediaSessionPlayAction, type PauseSource } from 'js/services/pauseLock';

interface MediaControlHandlers {
  play: () => void;
  pause: (source?: PauseSource) => void;
  prev: () => void;
  next: () => void;
}

interface SeekDetails {
  seekOffset?: number;
  seekTime?: number;
}

const hiddenPauseGraceMs = 4000;
// After an interruption by another source, the Tesla answers every new start of
// our audio with a media-session pause within ~30 ms, although it never pauses
// the element itself. A pause that close to an explicit play is not the user.
const playIntentPauseGuardMs = 2000;

/**
 * Media Session owner for play, pause, skip, and in-track seek.
 * Hardware media keys are included. A pause in the first moments after the
 * page hides is treated as the Tesla browser minimising; a later pause while
 * audio is actually playing is a steering-wheel pause.
 */
const useMediaControls = (handlers: MediaControlHandlers): null => {
  const keyboardMediaKeys = useSelector(
    ({ sessionModel }: { sessionModel: { keyboardMediaKeys: boolean } }) => sessionModel.keyboardMediaKeys
  );
  const handlersRef = useRef(handlers);
  handlersRef.current = handlers;
  const hiddenAtRef = useRef(0);
  const lastSystemPauseAtRef = useRef(0);
  const [policyTick, setPolicyTick] = useState(0);

  useEffect(() => subscribeMediaSessionPausePolicy(() => setPolicyTick((tick) => tick + 1)), []);

  useEffect(() => {
    if (!('mediaSession' in navigator)) {
      return undefined;
    }

    const noop = (): void => {};

    const seekBy = (direction: -1 | 1, offsetSec?: number): void => {
      const skipMs = (offsetSec && offsetSec > 0 ? offsetSec : 10) * 1000;
      const position = playerX.getPlaybackProgressMs();
      const duration = playerX.getCurrentDuration() * 1000;
      const next = position + direction * skipMs;
      const clamped = duration > 0 ? Math.min(Math.max(0, next), Math.max(0, duration - 250)) : Math.max(0, next);
      playerX.setProgress(clamped);
    };

    // Seeking never starts playback, so it stays allowed during a normal pause
    // (UI / Tesla bar / paused reload). Only Stop and external (Grok/OS) pauses
    // keep blocking it, because those are where phantom bar events show up.
    const seekBlocked = (action: string): boolean => {
      const blocked = isSeekBlockedByPauseLock({
        pauseLockEnabled: mediaSessionPausePolicy.pauseLockEnabled,
        isUserPaused: playerX.isManualPause(),
        pauseSource: playerX.getPauseSource(),
        isHardStopped: playerX.isHardStopped(),
      });
      if (blocked) playerX.logSuppressedPhantomPlay(action);
      return blocked;
    };

    if (!keyboardMediaKeys) {
      dlog('MS handlers noop (keyboardMediaKeys=0)');
      navigator.mediaSession.setActionHandler('play', noop);
      navigator.mediaSession.setActionHandler('pause', noop);
      navigator.mediaSession.setActionHandler('seekbackward', noop);
      navigator.mediaSession.setActionHandler('seekforward', noop);
      try {
        navigator.mediaSession.setActionHandler('seekto', noop);
      } catch {
        // older Chromium builds without "seekto"
      }
      navigator.mediaSession.setActionHandler('previoustrack', noop);
      navigator.mediaSession.setActionHandler('nexttrack', noop);
    } else {
      navigator.mediaSession.setActionHandler('play', () => {
        const decision = resolveMediaSessionPlayAction({
          pauseLockEnabled: mediaSessionPausePolicy.pauseLockEnabled,
          isUserPaused: playerX.isManualPause(),
          pauseSource: playerX.getPauseSource(),
          isHardStopped: playerX.isHardStopped(),
          sincePauseMs: playerX.msSinceUserPause(),
          exitLockRemainingMs: playerX.exitLockRemainingMs(),
          allowResumeAfterExitLock: mediaSessionPausePolicy.allowMediaSessionResumeAfterExitLock,
        });

        if (decision === 'suppress-exit-lock' || decision === 'suppress-pause-lock') {
          playerX.logSuppressedPhantomPlay(
            'ms-play',
            `reason=${decision === 'suppress-exit-lock' ? 'exit-lock' : 'pause-lock'} hidden=${typeof document !== 'undefined' && document.hidden ? 1 : 0}`
          );
          setMediaSessionPlaybackState('paused');
          return;
        }

        if (decision === 'allow-exit-tap-resume') {
          dlog(
            `RESUMED-BY-TAP source=ms-play after exit-signal (sincePause=${playerX.msSinceUserPause()}ms) ${describeMediaSessionPausePolicy()}`
          );
        } else {
          dlog(
            `MS play accepted -> resume manualPause=${playerX.isManualPause() ? 1 : 0} ${describeMediaSessionPausePolicy()}`
          );
        }
        playerX.clearManualPauseFlag(decision === 'allow-exit-tap-resume' ? 'resumed-by-tap' : 'ms-play');
        playerX.ensureAudioKeepAlive();
        handlersRef.current.play();
        playerX.nudgeActivePlayback();
      });

      const resumeFromMediaSession = (source: 'pause' | 'stop', fromExit: boolean): void => {
        if (fromExit) {
          dlog(`RESUMED-BY-TAP source=ms-${source} after exit-signal (sincePause=${playerX.msSinceUserPause()}ms)`);
        } else {
          dlog(`RESUMED-BY-TAP source=ms-${source} (MS ${source} while manual-paused -> resume)`);
        }
        clearMediaSessionPauseOrigin();
        playerX.clearManualPauseFlag('resumed-by-tap');
        playerX.ensureAudioKeepAlive();
        handlersRef.current.play();
        playerX.nudgeActivePlayback();
      };

      const handleMediaSessionPauseOrStop = (source: 'pause' | 'stop'): void => {
        const sincePlay = playerX.msSincePlayIntent();
        if (sincePlay < playIntentPauseGuardMs) {
          dlog(`MS ${source} IGNORED (${sincePlay} ms after play)`);
          setMediaSessionPlaybackState('playing');
          return;
        }
        if (typeof document !== 'undefined' && document.hidden && !playerX.isManualPause()) {
          if (!playerX.isPlaybackExpected()) return;
          const now = Date.now();
          const sinceHide = hiddenAtRef.current ? now - hiddenAtRef.current : hiddenPauseGraceMs;
          const sinceSystem = now - lastSystemPauseAtRef.current;
          const settled = sinceHide >= hiddenPauseGraceMs && sinceSystem >= hiddenPauseGraceMs;
          if (settled && playerX.isActivePlaybackAudible()) {
            noteMediaSessionPause();
            dlog(`MS ${source} accepted (hidden, settled) -> playerPause (hold session)`);
            handlersRef.current.pause('media-session');
            return;
          }
          lastSystemPauseAtRef.current = now;
          setMediaSessionPlaybackState('playing');
          playerX.nudgeActivePlayback();
          playerX.ensureAudioKeepAlive();
          playerX.handleBecameHidden();
          return;
        }

        const sinceLastPause = msSinceLastMediaSessionPause();
        const decision = resolveMediaSessionPauseAction({
          sincePlayIntentMs: sincePlay,
          playIntentGuardMs: playIntentPauseGuardMs,
          isManualPause: playerX.isManualPause(),
          isMediaSessionManualPause: isMediaSessionManualPause(),
          isLifecyclePause: playerX.getPauseSource() === 'lifecycle' || playerX.getPauseSource() === 'interruption',
          msSinceLastMediaSessionPause: sinceLastPause,
          isHardStopped: playerX.isHardStopped() || playerX.getPauseSource() === 'exit',
          exitLockRemainingMs: playerX.exitLockRemainingMs(),
          msSincePause: playerX.msSinceUserPause(),
          allowResumeAfterExitLock:
            mediaSessionPausePolicy.pauseLockEnabled && mediaSessionPausePolicy.allowMediaSessionResumeAfterExitLock,
        });

        if (decision === 'resume') {
          resumeFromMediaSession(source, false);
          return;
        }
        if (decision === 'resume-from-exit') {
          resumeFromMediaSession(source, true);
          return;
        }
        if (decision === 'ignore-exit-lock') {
          playerX.logSuppressedPhantomPlay(`ms-${source}`, 'reason=exit-lock');
          return;
        }
        if (decision === 'ignore-duplicate') {
          dlog(`MS ${source} IGNORED (duplicate within ${mediaSessionDuplicatePauseMs} ms, ${sinceLastPause} ms)`);
          return;
        }
        if (decision === 'ignore-in-app-pause') {
          dlog(
            playerX.isHardStopped()
              ? `MS ${source} IGNORED (hard-stopped, start again with Play)`
              : `MS ${source} IGNORED (${playerX.getPauseSource() ?? 'in-app'} pause, not Tesla-bar toggle)`
          );
          return;
        }

        noteMediaSessionPause();
        dlog(`MS ${source} accepted -> playerPause (hold session)`);
        handlersRef.current.pause('media-session');
      };

      navigator.mediaSession.setActionHandler('pause', () => {
        handleMediaSessionPauseOrStop('pause');
      });

      navigator.mediaSession.setActionHandler('seekbackward', (details: SeekDetails | null) => {
        if (seekBlocked('ms-seekbackward')) return;
        seekBy(-1, details?.seekOffset);
      });
      navigator.mediaSession.setActionHandler('seekforward', (details: SeekDetails | null) => {
        if (seekBlocked('ms-seekforward')) return;
        seekBy(1, details?.seekOffset);
      });
      try {
        navigator.mediaSession.setActionHandler('seekto', (details: SeekDetails | null) => {
          if (seekBlocked('ms-seekto')) return;
          const seekTimeSec = details?.seekTime;
          if (typeof seekTimeSec !== 'number' || !Number.isFinite(seekTimeSec)) return;
          const duration = playerX.getCurrentDuration() * 1000;
          const target = Math.max(0, seekTimeSec * 1000);
          playerX.setProgress(duration > 0 ? Math.min(target, Math.max(0, duration - 250)) : target);
        });
      } catch {
        // older Chromium builds without "seekto"
      }
      navigator.mediaSession.setActionHandler('previoustrack', () => {
        if (mediaSessionPausePolicy.pauseLockEnabled && playerX.isManualPause()) {
          playerX.logSuppressedPhantomPlay('ms-previoustrack');
          return;
        }
        handlersRef.current.prev();
      });
      navigator.mediaSession.setActionHandler('nexttrack', () => {
        if (mediaSessionPausePolicy.pauseLockEnabled && playerX.isManualPause()) {
          playerX.logSuppressedPhantomPlay('ms-nexttrack');
          return;
        }
        handlersRef.current.next();
      });

      if (mediaSessionPausePolicy.registerMediaSessionStopAsPause) {
        dlog('MS stop handler registered (maps to pause)');
        navigator.mediaSession.setActionHandler('stop', () => {
          handleMediaSessionPauseOrStop('stop');
        });
      } else {
        navigator.mediaSession.setActionHandler('stop', null);
      }

      dlog(
        `MS handlers ready keys=1 play=1 pause=1 stop=${mediaSessionPausePolicy.registerMediaSessionStopAsPause ? 1 : 0} ${describeMediaSessionPausePolicy()}`
      );
    }

    const handleVisibility = (): void => {
      if (document.hidden) {
        hiddenAtRef.current = Date.now();
        lastSystemPauseAtRef.current = Date.now();
      }
    };
    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      document.removeEventListener('visibilitychange', handleVisibility);
      if ('mediaSession' in navigator) {
        navigator.mediaSession.setActionHandler('play', null);
        navigator.mediaSession.setActionHandler('pause', null);
        navigator.mediaSession.setActionHandler('seekbackward', null);
        navigator.mediaSession.setActionHandler('seekforward', null);
        try {
          navigator.mediaSession.setActionHandler('seekto', null);
        } catch {
          // older Chromium builds without "seekto"
        }
        navigator.mediaSession.setActionHandler('previoustrack', null);
        navigator.mediaSession.setActionHandler('nexttrack', null);
        navigator.mediaSession.setActionHandler('stop', null);
      }
    };
  }, [keyboardMediaKeys, policyTick]);

  return null;
};

export default useMediaControls;
