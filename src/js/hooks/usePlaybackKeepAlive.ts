import { useCallback, useEffect, useRef } from 'react';
import { useDispatch, useSelector } from 'react-redux';

import { dlog } from 'js/debug/audioDebug';
import { mediaSessionPausePolicy } from 'js/services/mediaSessionPausePolicy';
import { setMediaSessionPlaybackState } from 'js/services/mediaSessionState';
import * as playerX from 'js/services/player';
import { resolveTrustedDurationMs } from 'js/utils/trustedDuration';

const hiddenPollMs = 100;
const visiblePollMs = 500;
// Main-thread fallback while hidden — Tesla throttles intervals hard; keep a slow pulse.
const hiddenMainFallbackMs = 500;
const wallClockEndEpsilonMs = 100;
// Brief debounce on visibilitychange(hidden) so a momentary focus flash does not interrupt playback.
export const lifecycleHidePauseDebounceMs = 250;
// Brief debounce on window blur (e.g. voice assistant overlay stealing focus while page stays visible).
export const lifecycleBlurPauseDebounceMs = 200;
// Maximum age of an audio-focus / voice-assistant interruption eligible for auto-resume.
export const interruptionAutoResumeMaxAgeMs = 2 * 60 * 1000;
// Retry schedule after focus/visibility/AudioContext returns so a trailing voice assistant release is caught.
export const interruptionResumeRetryDelaysMs = [0, 300, 800, 1500, 3000];
// Long recovery window after track change / minimize — Tesla re-kills streams late.
const hiddenRecoveryBurstMs = [0, 100, 250, 500, 1000, 2000, 4000, 8000, 15000, 30000, 45000, 60000, 90000, 120000];

const isDocumentHidden = (): boolean => document.hidden || document.visibilityState === 'hidden';

/**
 * Background timer that is less throttled than main-thread setInterval when the
 * tab is minimized (critical for Tesla browser multi-song auto-next).
 * Uses both setInterval and a self-rescheduling setTimeout chain — some WebViews
 * suspend one path while leaving the other runnable.
 */
const createKeepAliveWorker = (): Worker | null => {
  if (typeof Worker === 'undefined') return null;

  try {
    const workerSource = `
      var intervalId = null;
      var timeoutId = null;
      var tickMs = 100;
      function clearAll() {
        if (intervalId !== null) { clearInterval(intervalId); intervalId = null; }
        if (timeoutId !== null) { clearTimeout(timeoutId); timeoutId = null; }
      }
      function chainTick() {
        self.postMessage({ type: 'tick' });
        timeoutId = setTimeout(chainTick, tickMs);
      }
      self.onmessage = function (event) {
        var data = event.data || {};
        if (data.type === 'start') {
          clearAll();
          tickMs = typeof data.ms === 'number' ? data.ms : 100;
          intervalId = setInterval(function () {
            self.postMessage({ type: 'tick' });
          }, tickMs);
          // Parallel timeout chain — survives some WebView interval freezes.
          timeoutId = setTimeout(chainTick, tickMs);
        } else if (data.type === 'stop') {
          clearAll();
        }
      };
    `;
    const blob = new Blob([workerSource], { type: 'application/javascript' });
    return new Worker(URL.createObjectURL(blob));
  } catch {
    return null;
  }
};

const usePlaybackKeepAlive = (): null => {
  const dispatch = useDispatch();
  const trackStartRef = useRef<number | null>(null);
  const lastTrackKeyRef = useRef<number | null>(null);
  const trackChangedAtRef = useRef(0);
  const workerRef = useRef<Worker | null>(null);
  const pollIdRef = useRef<number | null>(null);

  const playerPlaying = useSelector(({ playerModel }: any) => playerModel.playerPlaying);
  const manualPause = useSelector(({ sessionModel }: any) => sessionModel._manualPause);
  const optionPauseWhenHiddenOrClosed = useSelector(
    ({ sessionModel }: any) => sessionModel.optionPauseWhenHiddenOrClosed !== false
  );
  const playingTrackIndex = useSelector(({ sessionModel }: any) => sessionModel.playingTrackIndex);
  const playingTrackKeys = useSelector(({ sessionModel }: any) => sessionModel.playingTrackKeys);
  const playingTrackList = useSelector(({ sessionModel }: any) => sessionModel.playingTrackList);
  const playingTrackCount = useSelector(({ sessionModel }: any) => sessionModel.playingTrackCount);
  const playingAlbumId = useSelector(({ sessionModel }: any) => sessionModel.playingAlbumId);
  const autoPlayPreviousAlbumOnAlbumEnd = useSelector(
    ({ sessionModel }: any) => sessionModel.autoPlayPreviousAlbumOnAlbumEnd
  );
  const adjacentAlbumPrefetched = useSelector(({ sessionModel }: any) => sessionModel._adjacentAlbumPrefetched);
  const lastPrefetchKickRef = useRef(0);
  const chainTimeoutRef = useRef<number | null>(null);
  const lastTickAtRef = useRef(0);
  const seekGenerationRef = useRef(playerX.getSeekGeneration());
  const playerPlayingRef = useRef(playerPlaying);
  const manualPauseRef = useRef(manualPause);
  const optionPauseWhenHiddenOrClosedRef = useRef(optionPauseWhenHiddenOrClosed);
  const pausedByLifecycleRef = useRef(false);
  const hidePauseTimerRef = useRef<number | null>(null);
  const blurPauseTimerRef = useRef<number | null>(null);
  const interruptionRetryTimersRef = useRef<number[]>([]);
  const hiddenRecoveryTimersRef = useRef<number[]>([]);
  const windowBlurredRef = useRef(false);

  playerPlayingRef.current = playerPlaying;
  manualPauseRef.current = manualPause;
  optionPauseWhenHiddenOrClosedRef.current = optionPauseWhenHiddenOrClosed;

  const clearHidePauseTimer = useCallback(() => {
    if (hidePauseTimerRef.current != null) {
      window.clearTimeout(hidePauseTimerRef.current);
      hidePauseTimerRef.current = null;
    }
  }, []);

  const clearBlurPauseTimer = useCallback(() => {
    if (blurPauseTimerRef.current != null) {
      window.clearTimeout(blurPauseTimerRef.current);
      blurPauseTimerRef.current = null;
    }
  }, []);

  const clearInterruptionRetryTimers = useCallback(() => {
    if (interruptionRetryTimersRef.current.length > 0) {
      interruptionRetryTimersRef.current.forEach((id) => window.clearTimeout(id));
      interruptionRetryTimersRef.current = [];
    }
  }, []);

  const clearHiddenRecoveryTimers = useCallback(() => {
    if (hiddenRecoveryTimersRef.current.length > 0) {
      hiddenRecoveryTimersRef.current.forEach((id) => window.clearTimeout(id));
      hiddenRecoveryTimersRef.current = [];
    }
  }, []);

  const clearPendingPauseTimers = useCallback(() => {
    clearHidePauseTimer();
    clearBlurPauseTimer();
    clearInterruptionRetryTimers();
    clearHiddenRecoveryTimers();
  }, [clearBlurPauseTimer, clearHidePauseTimer, clearHiddenRecoveryTimers, clearInterruptionRetryTimers]);

  useEffect(() => {
    if (!optionPauseWhenHiddenOrClosed) {
      clearPendingPauseTimers();
    }
  }, [clearPendingPauseTimers, optionPauseWhenHiddenOrClosed]);

  useEffect(() => {
    if (manualPause) {
      clearInterruptionRetryTimers();
      clearHiddenRecoveryTimers();
    }
  }, [clearHiddenRecoveryTimers, clearInterruptionRetryTimers, manualPause]);

  useEffect(() => () => clearPendingPauseTimers(), [clearPendingPauseTimers]);

  const wasPausedRef = useRef(true);

  // Pause time must not count as played time. Otherwise resume near the end of
  // a song (or after a long pause) trips wall-clock auto-next immediately.
  useEffect(() => {
    const isPaused = Boolean(manualPause || !playerPlaying);
    if (wasPausedRef.current && !isPaused) {
      const playedMs = playerX.getPlaybackProgressMs();
      if (playedMs > 0) {
        trackStartRef.current = Date.now() - playedMs;
      }
    }
    wasPausedRef.current = isPaused;
  }, [manualPause, playerPlaying]);

  useEffect(() => {
    const trackKey = playingTrackKeys?.[playingTrackIndex];
    if (trackKey !== lastTrackKeyRef.current) {
      lastTrackKeyRef.current = trackKey ?? null;
      trackStartRef.current = null; // defer wall-clock seed until we have actual playback progress (prevents premature advance after buffering delay on track switch)
      trackChangedAtRef.current = Date.now();

      if (
        isDocumentHidden() &&
        !optionPauseWhenHiddenOrClosedRef.current &&
        playerPlaying &&
        !manualPause &&
        !playerX.isManualPause()
      ) {
        playerX.ensureAudioKeepAlive();
        playerX.handleBecameHidden();
        clearHiddenRecoveryTimers();
        hiddenRecoveryBurstMs.forEach((delayMs) => {
          const id = window.setTimeout(() => {
            hiddenRecoveryTimersRef.current = hiddenRecoveryTimersRef.current.filter((t) => t !== id);
            if (
              optionPauseWhenHiddenOrClosedRef.current ||
              manualPauseRef.current ||
              playerX.isManualPause() ||
              !playerPlayingRef.current
            ) {
              return;
            }
            playerX.ensureAudioKeepAlive();
            playerX.nudgeActivePlayback();
            if (!playerX.isActivePlaybackAudible()) {
              playerX.ensureHiddenLoadRecovery();
            }
          }, delayMs);
          hiddenRecoveryTimersRef.current.push(id);
        });
      }

      // Kick adjacent-album prefetch on every track change while autoplay is on
      // (covers Tesla where setTimeout from load handlers was throttled away).
      if (playerPlaying && !manualPause) {
        dispatch.playerModel.updateNextTrack();
      }
      if (playerPlaying && !manualPause && autoPlayPreviousAlbumOnAlbumEnd && !adjacentAlbumPrefetched) {
        window.setTimeout(() => dispatch.playerModel.prefetchAdjacentAlbum(), 0);
      }
    }
  }, [
    adjacentAlbumPrefetched,
    autoPlayPreviousAlbumOnAlbumEnd,
    clearHiddenRecoveryTimers,
    dispatch,
    manualPause,
    playerPlaying,
    playingTrackIndex,
    playingTrackKeys,
  ]);

  useEffect(() => {
    const isPausedNow = () => Boolean(manualPauseRef.current || playerX.isManualPause());

    const logLifecycle = (eventName: string, opts?: { persisted?: boolean; action?: string }) => {
      const el = playerX.getCurrentPlayerElement?.();
      const audioPaused = el ? (el.paused ? 1 : 0) : playerPlayingRef.current ? 0 : 1;
      const rawTime = el && Number.isFinite(el.currentTime) ? el.currentTime : playerX.getPlaybackProgressMs() / 1000;
      const currentTime = Number.isFinite(rawTime) ? rawTime.toFixed(1) : '?';
      const persistedPart = typeof opts?.persisted === 'boolean' ? ` persisted=${opts.persisted ? 1 : 0}` : '';
      const actionPart = opts?.action ? ` action=${opts.action}` : '';
      dlog(
        `LIFECYCLE ${eventName} visibility=${document.visibilityState}${persistedPart} pausedByLifecycle=${pausedByLifecycleRef.current ? 1 : 0} pauseOnHide=${optionPauseWhenHiddenOrClosedRef.current ? 1 : 0} paused=${audioPaused} currentTime=${currentTime}${actionPart}`
      );
    };

    const pauseForLifecycle = (eventName: string, opts: { immediate: boolean; persisted?: boolean }) => {
      clearPendingPauseTimers();
      if (!optionPauseWhenHiddenOrClosedRef.current) return;
      const currentSource = playerX.getPauseSource?.();
      const isHideOrLockEvent =
        eventName === 'visibilitychange' || eventName === 'pagehide' || eventName === 'freeze' || isDocumentHidden();
      if (currentSource === 'interruption' && !playerX.isHardStopped?.() && isHideOrLockEvent) {
        pausedByLifecycleRef.current = true;
        if (opts.immediate) {
          const el = playerX.getCurrentPlayerElement?.();
          if (el && !el.paused) {
            try {
              el.pause();
            } catch {
              // ignore
            }
          }
          setMediaSessionPlaybackState('paused');
        }
        dispatch.playerModel.playerPause('lifecycle');
        logLifecycle(eventName, {
          persisted: opts.persisted,
          action: 'upgrade-interruption-to-lifecycle',
        });
        return;
      }
      if (!playerPlayingRef.current || isPausedNow()) {
        logLifecycle(eventName, { persisted: opts.persisted, action: 'skip-already-paused' });
        return;
      }

      pausedByLifecycleRef.current = true;
      if (opts.immediate) {
        const el = playerX.getCurrentPlayerElement?.();
        if (el && !el.paused) {
          try {
            el.pause();
          } catch {
            // ignore
          }
        }
        setMediaSessionPlaybackState('paused');
      }
      dispatch.playerModel.playerPause('lifecycle');
      logLifecycle(eventName, {
        persisted: opts.persisted,
        action: opts.immediate ? 'pause-immediate' : 'pause-debounced',
      });
    };

    const resumeFromInterruptionIfNeeded = (eventName: string, opts?: { persisted?: boolean }): boolean => {
      if (!mediaSessionPausePolicy.autoResumeAfterInterruption) return false;
      if (isDocumentHidden()) {
        clearInterruptionRetryTimers();
        logLifecycle(eventName, { persisted: opts?.persisted, action: 'skip-interruption-hidden' });
        return false;
      }
      const pauseSource = playerX.getPauseSource?.();
      const hardStopped = Boolean(playerX.isHardStopped?.());
      if (hardStopped || pauseSource !== 'interruption') return false;

      const sincePause = playerX.msSinceUserPause?.() ?? Infinity;
      if (sincePause > interruptionAutoResumeMaxAgeMs) {
        logLifecycle(eventName, { persisted: opts?.persisted, action: 'skip-interruption-expired' });
        return false;
      }

      clearPendingPauseTimers();
      pausedByLifecycleRef.current = false;

      const attemptResume = (attempt: number) => {
        if (isDocumentHidden()) {
          clearInterruptionRetryTimers();
          logLifecycle(eventName, { persisted: opts?.persisted, action: 'abort-resume-hidden' });
          return;
        }
        if (playerX.isHardStopped?.()) {
          clearInterruptionRetryTimers();
          return;
        }
        const currentSource = playerX.getPauseSource?.();
        if (
          currentSource === 'user' ||
          currentSource === 'media-session' ||
          currentSource === 'exit' ||
          currentSource === 'external' ||
          currentSource === 'lifecycle'
        ) {
          clearInterruptionRetryTimers();
          logLifecycle(eventName, { persisted: opts?.persisted, action: `skip-resume-source-${currentSource}` });
          return;
        }
        if (!playerX.isManualPause() && playerX.isActivePlaybackAudible?.()) {
          clearInterruptionRetryTimers();
          return;
        }
        logLifecycle(eventName, {
          persisted: opts?.persisted,
          action: `resume-interruption attempt=${attempt}`,
        });
        void Promise.resolve(playerX.resumeAudioContexts?.()).catch(() => null);
        dispatch.playerModel.playerResume('interruption-resume');
      };

      interruptionResumeRetryDelaysMs.forEach((delayMs, idx) => {
        const attempt = idx + 1;
        if (delayMs === 0) {
          attemptResume(attempt);
          return;
        }
        const id = window.setTimeout(() => {
          interruptionRetryTimersRef.current = interruptionRetryTimersRef.current.filter((t) => t !== id);
          attemptResume(attempt);
        }, delayMs);
        interruptionRetryTimersRef.current.push(id);
      });

      return true;
    };

    const resumeFromLifecycleIfNeeded = (eventName: string, opts?: { persisted?: boolean }): boolean => {
      if (resumeFromInterruptionIfNeeded(eventName, opts)) {
        return true;
      }

      clearPendingPauseTimers();
      if (!pausedByLifecycleRef.current) return false;

      const pauseSource = playerX.getPauseSource?.();
      const hardStopped = Boolean(playerX.isHardStopped?.());
      if (hardStopped || (pauseSource != null && pauseSource !== 'lifecycle')) {
        pausedByLifecycleRef.current = false;
        logLifecycle(eventName, {
          persisted: opts?.persisted,
          action: `skip-resume-source-${hardStopped ? 'hard-stop' : pauseSource}`,
        });
        return true;
      }

      pausedByLifecycleRef.current = false;
      if (!playerPlayingRef.current) {
        logLifecycle(eventName, { persisted: opts?.persisted, action: 'resume' });
        dispatch.playerModel.playerResume('lifecycle-resume');
      } else {
        logLifecycle(eventName, { persisted: opts?.persisted, action: 'already-playing' });
      }
      return true;
    };

    const runTick = () => {
      if (
        !playerPlayingRef.current ||
        isPausedNow() ||
        hidePauseTimerRef.current != null ||
        blurPauseTimerRef.current != null
      )
        return;
      if (isDocumentHidden() && optionPauseWhenHiddenOrClosedRef.current) return;

      // Deduplicate ticks when worker + main interval fire close together.
      const now = Date.now();
      if (now - lastTickAtRef.current < 40) return;
      lastTickAtRef.current = now;

      playerX.runBackgroundPlaybackTick();
      playerX.ensureAudioKeepAlive();
      playerX.maybeWarmStartNext();

      const trackKey = playingTrackKeys?.[playingTrackIndex];
      const currentTrack = trackKey != null ? playingTrackList?.[trackKey] : null;
      const elementDurationMs = playerX.getCurrentDuration() * 1000;
      const metadataDurationMs = currentTrack?.duration || 0;
      // Prefer live duration when it looks complete; fall back to metadata when
      // the element duration collapsed after pause / a dropped connection.
      const durationMs = resolveTrustedDurationMs(elementDurationMs, metadataDurationMs);

      // Seed wall-clock start from real playback progress (deferred so buffering
      // at track start does not cut the song short). Pure wall-clock without a
      // progress near-end check used to skip mid-track after long stalls.
      const playedMs = playerX.getPlaybackProgressMs();
      const sinceTrackChange = Date.now() - trackChangedAtRef.current;
      // A seek moves the song position without wall-clock time passing: re-seed, or a
      // backward seek after a mid-song resume ends the song early via wall-clock.
      const seekGeneration = playerX.getSeekGeneration();
      if (seekGeneration !== seekGenerationRef.current) {
        seekGenerationRef.current = seekGeneration;
        trackStartRef.current = playedMs > 0 ? Date.now() - playedMs : null;
      }
      if (!trackStartRef.current) {
        // Ignore stale progress from the previous track during the cold-load gap.
        if (!(sinceTrackChange < 2500 && playedMs > 1000)) {
          trackStartRef.current = Date.now() - playedMs;
        }
      }
      const trackStart = trackStartRef.current;

      // Advance only when we are actually near the end of the track.
      // Never fire in the first 2.5s after a swap (stale currentTime / duration
      // from the previous element used to skip song 4).
      if (durationMs > 0 && sinceTrackChange >= 2500 && playedMs >= 2000) {
        const nearEndByProgress = playedMs >= durationMs - wallClockEndEpsilonMs;
        // Only use wall-clock as a last resort in the final 2s — a stall at 85%
        // is a network freeze, not the end of the song.
        const wallPastEnd =
          Boolean(trackStart) &&
          Date.now() - (trackStart as number) >= durationMs + 2000 &&
          playedMs >= durationMs - 2000;
        if (nearEndByProgress || wallPastEnd) {
          playerX.requestTrackAdvance();
        }
      }

      // Near end of last album track(s): keep kicking prefetch so Tesla background
      // network has the next album queued before silence would kill media focus.
      if (autoPlayPreviousAlbumOnAlbumEnd && !adjacentAlbumPrefetched) {
        const nearQueueEnd =
          playingTrackCount != null &&
          playingTrackIndex != null &&
          playingTrackIndex >= Math.max(0, playingTrackCount - 3);
        const albumId = playingAlbumId || currentTrack?.albumId;
        let remainingInAlbum = 0;
        if (albumId != null && playingTrackKeys && playingTrackIndex != null) {
          for (let i = playingTrackIndex; i < playingTrackKeys.length; i++) {
            const t = playingTrackList?.[playingTrackKeys[i]];
            if (t?.albumId != null && String(t.albumId) === String(albumId)) remainingInAlbum++;
            else if (i > playingTrackIndex) break;
          }
        }
        const nearAlbumEnd = remainingInAlbum > 0 && remainingInAlbum <= 3;
        const nearTrackEnd = durationMs > 0 && playedMs > 0 && durationMs - playedMs < 45000;
        if (nearQueueEnd || nearAlbumEnd || (nearTrackEnd && remainingInAlbum === 1)) {
          if (now - lastPrefetchKickRef.current > 4000) {
            lastPrefetchKickRef.current = now;
            dispatch.playerModel.prefetchAdjacentAlbum();
          }
        }
      }

      if (!playerX.isActivePlaybackAudible() && !playerX.isNetworkStallActive() && !playerX.isStallRecoveryActive()) {
        if (isDocumentHidden()) {
          playerX.ensureHiddenLoadRecovery();
        }
        playerX.nudgeActivePlayback();
      }
    };

    const clearMainPoll = () => {
      if (pollIdRef.current != null) {
        window.clearInterval(pollIdRef.current);
        pollIdRef.current = null;
      }
    };

    const clearChainTimeout = () => {
      if (chainTimeoutRef.current != null) {
        window.clearTimeout(chainTimeoutRef.current);
        chainTimeoutRef.current = null;
      }
    };

    const stopWorker = () => {
      if (workerRef.current) {
        try {
          workerRef.current.postMessage({ type: 'stop' });
        } catch {
          // ignore
        }
      }
    };

    /** Main-thread cascading timeout — some Tesla builds throttle setInterval harder. */
    const scheduleChain = (ms: number) => {
      clearChainTimeout();
      const tick = () => {
        runTick();
        chainTimeoutRef.current = window.setTimeout(tick, ms);
      };
      chainTimeoutRef.current = window.setTimeout(tick, ms);
    };

    const schedulePoll = () => {
      clearMainPoll();
      clearChainTimeout();
      stopWorker();

      if (isDocumentHidden() && optionPauseWhenHiddenOrClosedRef.current) {
        return;
      }

      const ms = isDocumentHidden() ? hiddenPollMs : visiblePollMs;

      // Prefer worker timer when hidden — less throttled than main thread.
      if (isDocumentHidden()) {
        if (!workerRef.current) {
          workerRef.current = createKeepAliveWorker();
          if (workerRef.current) {
            workerRef.current.onmessage = () => runTick();
          }
        }
        if (workerRef.current) {
          try {
            workerRef.current.postMessage({ type: 'start', ms });
            // Faster main-thread fallback + cascading timeout if worker is suspended.
            pollIdRef.current = window.setInterval(runTick, hiddenMainFallbackMs);
            scheduleChain(hiddenMainFallbackMs);
            return;
          } catch {
            // fall through to main-thread interval
          }
        }
        // No worker: dual main-thread paths.
        pollIdRef.current = window.setInterval(runTick, ms);
        scheduleChain(ms);
        return;
      }

      pollIdRef.current = window.setInterval(runTick, ms);
    };

    const handleVisibilityChange = () => {
      if (isDocumentHidden()) {
        playerX.noteWindowBlurOrHide?.();
        if (optionPauseWhenHiddenOrClosedRef.current) {
          const isInterruptionPause = playerX.getPauseSource?.() === 'interruption' && !playerX.isHardStopped?.();
          if (isInterruptionPause) {
            pauseForLifecycle('visibilitychange', { immediate: false });
          } else if (!isPausedNow() && playerPlayingRef.current) {
            clearHidePauseTimer();
            logLifecycle('visibilitychange', { action: 'debounce-pause' });
            hidePauseTimerRef.current = window.setTimeout(() => {
              hidePauseTimerRef.current = null;
              if (!isDocumentHidden() || !optionPauseWhenHiddenOrClosedRef.current) return;
              pauseForLifecycle('visibilitychange', { immediate: false });
            }, lifecycleHidePauseDebounceMs);
          } else {
            logLifecycle('visibilitychange', { action: 'hidden-while-paused' });
          }
        } else {
          logLifecycle('visibilitychange', { action: 'keep-alive-hidden' });
          runTick();
          if (!isPausedNow() && playerPlayingRef.current) {
            playerX.ensureAudioKeepAlive();
            playerX.handleBecameHidden();
            playerX.nudgeActivePlayback();
            clearHiddenRecoveryTimers();
            hiddenRecoveryBurstMs.forEach((delayMs) => {
              const id = window.setTimeout(() => {
                hiddenRecoveryTimersRef.current = hiddenRecoveryTimersRef.current.filter((t) => t !== id);
                if (optionPauseWhenHiddenOrClosedRef.current || isPausedNow() || !playerPlayingRef.current) return;
                playerX.ensureAudioKeepAlive();
                playerX.nudgeActivePlayback();
                if (!playerX.isActivePlaybackAudible()) {
                  playerX.ensureHiddenLoadRecovery();
                }
              }, delayMs);
              hiddenRecoveryTimersRef.current.push(id);
            });
          }
        }
      } else {
        clearHidePauseTimer();
        if (resumeFromLifecycleIfNeeded('visibilitychange')) {
          // resumed (or skipped due to manual pause override)
        } else if (isPausedNow()) {
          logLifecycle('visibilitychange', { action: 'stay-paused' });
          if (playerPlayingRef.current) {
            playerX.logSuppressedPhantomPlay('visibilitychange', 'state=visible');
          }
        } else if (playerPlayingRef.current && !playerX.isActivePlaybackAudible()) {
          logLifecycle('visibilitychange', { action: 'recover-audible' });
          dispatch.playerModel.playerResume();
        } else if (playerPlayingRef.current) {
          logLifecycle('visibilitychange', { action: 'visible-playing' });
          playerX.nudgeActivePlayback();
          playerX.ensureAudioKeepAlive();
        } else {
          logLifecycle('visibilitychange', { action: 'visible-idle' });
        }
      }
      schedulePoll();
    };

    const handlePageShow = (event?: PageTransitionEvent) => {
      clearHidePauseTimer();
      if (resumeFromLifecycleIfNeeded('pageshow', { persisted: event?.persisted })) {
        schedulePoll();
        return;
      }
      logLifecycle('pageshow', { persisted: event?.persisted });
      if (isPausedNow()) {
        if (playerPlayingRef.current) {
          playerX.logSuppressedPhantomPlay('pageshow');
        }
        return;
      }
      if (playerPlayingRef.current && !playerX.isActivePlaybackAudible()) {
        dispatch.playerModel.playerResume();
      }
    };

    const handleResume = () => {
      clearHidePauseTimer();
      if (resumeFromLifecycleIfNeeded('resume')) {
        schedulePoll();
        return;
      }
      logLifecycle('resume');
    };

    const handlePageHide = (event?: PageTransitionEvent) => {
      if (optionPauseWhenHiddenOrClosedRef.current) {
        pauseForLifecycle('pagehide', { immediate: true, persisted: event?.persisted });
        schedulePoll();
        return;
      }
      logLifecycle('pagehide', { persisted: event?.persisted, action: 'keep-alive-pagehide' });
      if (isDocumentHidden()) {
        runTick();
        if (!isPausedNow() && playerPlayingRef.current) {
          playerX.ensureAudioKeepAlive();
          playerX.handleBecameHidden();
        }
      }
    };

    const handleFreeze = () => {
      if (optionPauseWhenHiddenOrClosedRef.current) {
        pauseForLifecycle('freeze', { immediate: true });
        schedulePoll();
        return;
      }
      logLifecycle('freeze', { action: 'keep-alive-freeze' });
      if (isDocumentHidden()) {
        runTick();
        if (!isPausedNow() && playerPlayingRef.current) {
          playerX.ensureAudioKeepAlive();
          playerX.handleBecameHidden();
        }
      }
    };

    const handleBlur = () => {
      windowBlurredRef.current = true;
      playerX.noteWindowBlurOrHide?.();
      if (optionPauseWhenHiddenOrClosedRef.current) {
        if (!isPausedNow() && playerPlayingRef.current) {
          clearBlurPauseTimer();
          logLifecycle('blur', { action: 'debounce-pause' });
          blurPauseTimerRef.current = window.setTimeout(() => {
            blurPauseTimerRef.current = null;
            if (!windowBlurredRef.current || !optionPauseWhenHiddenOrClosedRef.current) return;
            pauseForLifecycle('blur', { immediate: false });
          }, lifecycleBlurPauseDebounceMs);
        } else {
          logLifecycle('blur', { action: 'blur-while-paused' });
        }
      } else {
        logLifecycle('blur', { action: 'keep-alive-blur' });
      }
    };

    // Keep MediaSession play/pause handlers from dropping us while hidden,
    // and auto-resume when returning from a lifecycle/blur pause.
    const handleFocus = () => {
      windowBlurredRef.current = false;
      clearBlurPauseTimer();
      if (!isDocumentHidden() && resumeFromLifecycleIfNeeded('focus')) {
        schedulePoll();
        return;
      }
      if (isPausedNow()) {
        logLifecycle('focus', { action: 'stay-paused' });
        if (playerPlayingRef.current) {
          playerX.logSuppressedPhantomPlay('focus');
        }
        return;
      }
      logLifecycle('focus', { action: playerPlayingRef.current ? 'focus-playing' : 'focus-idle' });
      if (playerPlayingRef.current) {
        playerX.ensureAudioKeepAlive();
        playerX.nudgeActivePlayback();
      }
    };

    schedulePoll();
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('pageshow', handlePageShow);
    window.addEventListener('blur', handleBlur);
    window.addEventListener('focus', handleFocus);
    document.addEventListener('freeze', handleFreeze);
    document.addEventListener('resume', handleResume);
    window.addEventListener('pagehide', handlePageHide);
    const unsubscribeAudioCtxRunning = playerX.subscribeAudioContextRunning?.(() => {
      if (isDocumentHidden()) return;
      if (resumeFromInterruptionIfNeeded('audio-context-running')) {
        schedulePoll();
      }
    });
    const unsubscribePause = playerX.subscribePause?.(() => {
      clearInterruptionRetryTimers();
      clearHiddenRecoveryTimers();
    });

    return () => {
      unsubscribeAudioCtxRunning?.();
      unsubscribePause?.();
      clearInterruptionRetryTimers();
      clearHiddenRecoveryTimers();
      clearMainPoll();
      clearChainTimeout();
      stopWorker();
      if (workerRef.current) {
        try {
          workerRef.current.terminate();
        } catch {
          // ignore
        }
        workerRef.current = null;
      }
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('pageshow', handlePageShow);
      window.removeEventListener('blur', handleBlur);
      window.removeEventListener('focus', handleFocus);
      document.removeEventListener('freeze', handleFreeze);
      document.removeEventListener('resume', handleResume);
      window.removeEventListener('pagehide', handlePageHide);
    };
  }, [
    adjacentAlbumPrefetched,
    autoPlayPreviousAlbumOnAlbumEnd,
    clearBlurPauseTimer,
    clearHiddenRecoveryTimers,
    clearInterruptionRetryTimers,
    clearHidePauseTimer,
    clearPendingPauseTimers,
    dispatch,
    manualPause,
    playerPlaying,
    playingAlbumId,
    playingTrackCount,
    playingTrackIndex,
    playingTrackKeys,
    playingTrackList,
  ]);

  useEffect(() => {
    if (!playerPlaying || manualPause || !('wakeLock' in navigator)) {
      return undefined;
    }

    let wakeLock: {
      release: () => Promise<void>;
      addEventListener: (type: string, listener: () => void) => void;
    } | null = null;
    let cancelled = false;

    const acquireWakeLock = async () => {
      try {
        if (cancelled || wakeLock || !navigator.wakeLock) return;
        wakeLock = await navigator.wakeLock.request('screen');
        wakeLock.addEventListener('release', () => {
          wakeLock = null;
        });
      } catch {
        // Wake lock may be unavailable in some Tesla browser builds.
      }
    };

    const releaseWakeLock = async () => {
      try {
        await wakeLock?.release();
      } catch {
        // ignore
      }
      wakeLock = null;
    };

    acquireWakeLock();

    const handleVisibility = () => {
      if (document.visibilityState === 'visible' && playerPlaying && !manualPause) {
        acquireWakeLock();
      }
    };

    document.addEventListener('visibilitychange', handleVisibility);

    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', handleVisibility);
      releaseWakeLock();
    };
  }, [manualPause, playerPlaying]);

  return null;
};

export default usePlaybackKeepAlive;
