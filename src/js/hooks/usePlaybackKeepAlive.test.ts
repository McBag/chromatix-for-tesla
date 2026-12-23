// Tests generated using AI

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import type { PauseSource } from 'js/services/pauseLock';

const { storeState, fakeAudio, fakePlayer, audioCtxListeners, pauseListeners, dlogMock, dispatchMock, playerXMock } =
  vi.hoisted(() => {
    const audioCtxListeners = new Set<() => void>();
    const pauseListeners = new Set<(source: PauseSource) => void>();
    const storeState = {
      playerModel: {
        playerPlaying: true,
      },
      sessionModel: {
        _manualPause: false,
        optionPauseWhenHiddenOrClosed: true as boolean | undefined,
        playingTrackIndex: 0,
        playingTrackKeys: [0],
        playingTrackList: [{ duration: 180000, albumId: 'album-1' }],
        playingTrackCount: 1,
        playingAlbumId: 'album-1',
        autoPlayPreviousAlbumOnAlbumEnd: false,
        _adjacentAlbumPrefetched: true,
      },
    };

    const fakeAudio = {
      paused: false,
      currentTime: 42.5,
      pause: vi.fn(() => {
        fakeAudio.paused = true;
      }),
    };

    const fakePlayer = {
      manualPause: false,
      hardStopped: false,
      pauseSource: null as PauseSource | null,
      audible: true,
      progressMs: 42500,
      sincePauseMs: 500,
    };

    const dlogMock = vi.fn();

    const dispatchMock = {
      playerModel: {
        playerPause: vi.fn((source: PauseSource = 'user') => {
          storeState.playerModel.playerPlaying = false;
          storeState.sessionModel._manualPause = true;
          fakePlayer.manualPause = true;
          fakePlayer.pauseSource = source;
          fakePlayer.audible = false;
          fakeAudio.paused = true;
        }),
        playerResume: vi.fn((_reason?: string) => {
          storeState.playerModel.playerPlaying = true;
          storeState.sessionModel._manualPause = false;
          fakePlayer.manualPause = false;
          fakePlayer.hardStopped = false;
          fakePlayer.pauseSource = null;
          fakePlayer.audible = true;
          fakeAudio.paused = false;
        }),
        updateNextTrack: vi.fn(),
        prefetchAdjacentAlbum: vi.fn(),
      },
    };

    const playerXMock = {
      getSeekGeneration: vi.fn(() => 0),
      getPlaybackProgressMs: vi.fn(() => fakePlayer.progressMs),
      getCurrentDuration: vi.fn(() => 180),
      getCurrentPlayerElement: vi.fn(() => fakeAudio as unknown as HTMLAudioElement),
      getPauseSource: vi.fn(() => fakePlayer.pauseSource),
      isManualPause: vi.fn(() => fakePlayer.manualPause),
      isHardStopped: vi.fn(() => fakePlayer.hardStopped),
      isActivePlaybackAudible: vi.fn(() => fakePlayer.audible),
      isNetworkStallActive: vi.fn(() => false),
      isStallRecoveryActive: vi.fn(() => false),
      runBackgroundPlaybackTick: vi.fn(),
      ensureAudioKeepAlive: vi.fn(),
      handleBecameHidden: vi.fn(),
      nudgeActivePlayback: vi.fn(),
      ensureHiddenLoadRecovery: vi.fn(),
      maybeWarmStartNext: vi.fn(),
      requestTrackAdvance: vi.fn(),
      msSinceUserPause: vi.fn(() => fakePlayer.sincePauseMs),
      noteWindowBlurOrHide: vi.fn(),
      resumeAudioContexts: vi.fn(() => Promise.resolve()),
      subscribeAudioContextRunning: vi.fn((cb: () => void) => {
        audioCtxListeners.add(cb);
        return () => {
          audioCtxListeners.delete(cb);
        };
      }),
      subscribePause: vi.fn((cb: (source: PauseSource) => void) => {
        pauseListeners.add(cb);
        return () => {
          pauseListeners.delete(cb);
        };
      }),
      logSuppressedPhantomPlay: vi.fn(),
    };

    return {
      storeState,
      fakeAudio,
      fakePlayer,
      audioCtxListeners,
      pauseListeners,
      dlogMock,
      dispatchMock,
      playerXMock,
    };
  });

vi.mock('react-redux', () => ({
  useDispatch: () => dispatchMock,
  useSelector: (selector: (state: typeof storeState) => unknown) => selector(storeState),
}));

vi.mock('js/debug/audioDebug', () => ({
  dlog: (...args: unknown[]) => dlogMock(...args),
}));

vi.mock('js/services/player', () => playerXMock);

import usePlaybackKeepAlive, {
  lifecycleBlurPauseDebounceMs,
  lifecycleHidePauseDebounceMs,
} from './usePlaybackKeepAlive';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const setDocumentVisibility = (state: 'visible' | 'hidden') => {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: state,
  });
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    value: state === 'hidden',
  });
};

const HookHost = () => {
  usePlaybackKeepAlive();
  return null;
};

describe('Testing "usePlaybackKeepAlive" lifecycle pause and resume', () => {
  let root: Root;
  let container: HTMLDivElement;
  let mediaSessionState: { playbackState: string };

  const renderHost = () => {
    act(() => {
      root.render(createElement(HookHost));
    });
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();

    storeState.playerModel.playerPlaying = true;
    storeState.sessionModel._manualPause = false;
    storeState.sessionModel.optionPauseWhenHiddenOrClosed = true;
    fakePlayer.manualPause = false;
    fakePlayer.hardStopped = false;
    fakePlayer.pauseSource = null;
    fakePlayer.audible = true;
    fakePlayer.progressMs = 42500;
    fakeAudio.paused = false;
    fakeAudio.currentTime = 42.5;

    setDocumentVisibility('visible');

    mediaSessionState = { playbackState: 'playing' };
    Object.defineProperty(navigator, 'mediaSession', {
      configurable: true,
      value: mediaSessionState,
    });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    renderHost();
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    setDocumentVisibility('visible');
    vi.useRealTimers();
  });

  test('pauses after debounce on visibilitychange(hidden) without keep-alive nudges when enabled', () => {
    setDocumentVisibility('hidden');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    // Not paused yet before debounce completes, and no keep-alive nudges fired.
    expect(dispatchMock.playerModel.playerPause).not.toHaveBeenCalled();
    expect(playerXMock.ensureAudioKeepAlive).not.toHaveBeenCalled();
    expect(playerXMock.handleBecameHidden).not.toHaveBeenCalled();
    expect(playerXMock.nudgeActivePlayback).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(lifecycleHidePauseDebounceMs);
    });

    expect(dispatchMock.playerModel.playerPause).toHaveBeenCalledTimes(1);
    expect(dispatchMock.playerModel.playerPause).toHaveBeenCalledWith('lifecycle');
    expect(playerXMock.ensureAudioKeepAlive).not.toHaveBeenCalled();
    expect(playerXMock.handleBecameHidden).not.toHaveBeenCalled();
    expect(playerXMock.nudgeActivePlayback).not.toHaveBeenCalled();
    expect(dlogMock).toHaveBeenCalledWith(expect.stringContaining('LIFECYCLE visibilitychange visibility=hidden'));
    expect(dlogMock).toHaveBeenCalledWith(expect.stringContaining('pausedByLifecycle=1'));
  });

  test('does not pause if visibility returns to visible within debounce window', () => {
    setDocumentVisibility('hidden');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    act(() => {
      vi.advanceTimersByTime(lifecycleHidePauseDebounceMs - 50);
    });
    expect(dispatchMock.playerModel.playerPause).not.toHaveBeenCalled();

    setDocumentVisibility('visible');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    act(() => {
      vi.advanceTimersByTime(lifecycleHidePauseDebounceMs * 2);
    });

    expect(dispatchMock.playerModel.playerPause).not.toHaveBeenCalled();
    expect(dispatchMock.playerModel.playerResume).not.toHaveBeenCalled();
  });

  test('auto-resumes on visibilitychange(visible) and pageshow after lifecycle pause', () => {
    setDocumentVisibility('hidden');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(lifecycleHidePauseDebounceMs);
    });
    renderHost();
    expect(dispatchMock.playerModel.playerPause).toHaveBeenCalledWith('lifecycle');

    setDocumentVisibility('visible');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    renderHost();

    expect(dispatchMock.playerModel.playerResume).toHaveBeenCalledTimes(1);
    expect(dispatchMock.playerModel.playerResume).toHaveBeenCalledWith('lifecycle-resume');

    // Now pause via pagehide and resume via pageshow
    const pageHideEvent = new Event('pagehide') as PageTransitionEvent;
    Object.defineProperty(pageHideEvent, 'persisted', { value: true });
    act(() => {
      window.dispatchEvent(pageHideEvent);
    });
    renderHost();

    const pageShowEvent = new Event('pageshow') as PageTransitionEvent;
    Object.defineProperty(pageShowEvent, 'persisted', { value: true });
    act(() => {
      window.dispatchEvent(pageShowEvent);
    });

    expect(dispatchMock.playerModel.playerResume).toHaveBeenCalledTimes(2);
    expect(dispatchMock.playerModel.playerResume).toHaveBeenLastCalledWith('lifecycle-resume');
  });

  test('never auto-resumes a manual pause across hidden -> visible or pageshow', () => {
    storeState.playerModel.playerPlaying = false;
    storeState.sessionModel._manualPause = true;
    fakePlayer.manualPause = true;
    fakePlayer.pauseSource = 'user';
    fakePlayer.audible = false;
    fakeAudio.paused = true;
    renderHost();

    setDocumentVisibility('hidden');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(lifecycleHidePauseDebounceMs * 2);
    });

    expect(dispatchMock.playerModel.playerPause).not.toHaveBeenCalled();

    setDocumentVisibility('visible');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('pageshow'));
    });

    expect(dispatchMock.playerModel.playerResume).not.toHaveBeenCalled();
  });

  test('does not auto-resume if user pressed Stop or manually paused while hidden', () => {
    setDocumentVisibility('hidden');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(lifecycleHidePauseDebounceMs);
    });
    renderHost();

    // User triggers hard stop while hidden
    fakePlayer.hardStopped = true;
    fakePlayer.pauseSource = 'exit';

    setDocumentVisibility('visible');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });

    expect(dispatchMock.playerModel.playerResume).not.toHaveBeenCalled();
  });

  test('pauses immediately and synchronously on pagehide (persisted false & true) and freeze', () => {
    // 1. pagehide with persisted: false
    const hideNonPersisted = new Event('pagehide') as PageTransitionEvent;
    Object.defineProperty(hideNonPersisted, 'persisted', { value: false });
    act(() => {
      window.dispatchEvent(hideNonPersisted);
    });

    expect(fakeAudio.pause).toHaveBeenCalledTimes(1);
    expect(mediaSessionState.playbackState).toBe('paused');
    expect(dispatchMock.playerModel.playerPause).toHaveBeenCalledTimes(1);
    expect(dispatchMock.playerModel.playerPause).toHaveBeenCalledWith('lifecycle');
    expect(dlogMock).toHaveBeenCalledWith(expect.stringContaining('LIFECYCLE pagehide'));
    expect(dlogMock).toHaveBeenCalledWith(expect.stringContaining('persisted=0'));

    // Resume via pageshow
    renderHost();
    act(() => {
      window.dispatchEvent(new Event('pageshow'));
    });
    renderHost();
    mediaSessionState.playbackState = 'playing';

    // 2. pagehide with persisted: true
    const hidePersisted = new Event('pagehide') as PageTransitionEvent;
    Object.defineProperty(hidePersisted, 'persisted', { value: true });
    act(() => {
      window.dispatchEvent(hidePersisted);
    });

    expect(fakeAudio.pause).toHaveBeenCalledTimes(2);
    expect(mediaSessionState.playbackState).toBe('paused');
    expect(dispatchMock.playerModel.playerPause).toHaveBeenCalledTimes(2);
    expect(dlogMock).toHaveBeenCalledWith(expect.stringContaining('persisted=1'));

    // Resume via pageshow
    renderHost();
    act(() => {
      window.dispatchEvent(new Event('pageshow'));
    });
    renderHost();
    mediaSessionState.playbackState = 'playing';

    // 3. freeze -> immediate synchronous pause, resume -> auto-resume
    act(() => {
      document.dispatchEvent(new Event('freeze'));
    });

    expect(fakeAudio.pause).toHaveBeenCalledTimes(3);
    expect(mediaSessionState.playbackState).toBe('paused');
    expect(dispatchMock.playerModel.playerPause).toHaveBeenCalledTimes(3);
    expect(dlogMock).toHaveBeenCalledWith(expect.stringContaining('LIFECYCLE freeze'));

    renderHost();
    act(() => {
      document.dispatchEvent(new Event('resume'));
    });
    expect(dispatchMock.playerModel.playerResume).toHaveBeenLastCalledWith('lifecycle-resume');
  });

  test('preserves background keep-alive behavior when optionPauseWhenHiddenOrClosed is disabled', () => {
    storeState.sessionModel.optionPauseWhenHiddenOrClosed = false;
    renderHost();

    setDocumentVisibility('hidden');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(lifecycleHidePauseDebounceMs * 2);
    });

    expect(dispatchMock.playerModel.playerPause).not.toHaveBeenCalled();
    expect(playerXMock.ensureAudioKeepAlive).toHaveBeenCalled();
    expect(playerXMock.handleBecameHidden).toHaveBeenCalled();
    expect(playerXMock.nudgeActivePlayback).toHaveBeenCalled();

    // pagehide and freeze also keep background keep-alive instead of pausing
    act(() => {
      window.dispatchEvent(new Event('pagehide'));
      document.dispatchEvent(new Event('freeze'));
    });
    expect(dispatchMock.playerModel.playerPause).not.toHaveBeenCalled();
    expect(fakeAudio.pause).not.toHaveBeenCalled();
  });

  test('pauses on window blur after debounce and auto-resumes on window focus (voice overlay)', () => {
    act(() => {
      window.dispatchEvent(new Event('blur'));
    });

    expect(dispatchMock.playerModel.playerPause).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(lifecycleBlurPauseDebounceMs);
    });
    renderHost();

    expect(dispatchMock.playerModel.playerPause).toHaveBeenCalledTimes(1);
    expect(dispatchMock.playerModel.playerPause).toHaveBeenCalledWith('lifecycle');
    expect(dlogMock).toHaveBeenCalledWith(expect.stringContaining('LIFECYCLE blur'));

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    renderHost();

    expect(dispatchMock.playerModel.playerResume).toHaveBeenCalledTimes(1);
    expect(dispatchMock.playerModel.playerResume).toHaveBeenCalledWith('lifecycle-resume');
    expect(dlogMock).toHaveBeenCalledWith(expect.stringContaining('LIFECYCLE focus'));
  });

  test('does not pause on a brief blur -> focus flash shorter than the debounce window', () => {
    act(() => {
      window.dispatchEvent(new Event('blur'));
      vi.advanceTimersByTime(lifecycleBlurPauseDebounceMs - 40);
    });
    expect(dispatchMock.playerModel.playerPause).not.toHaveBeenCalled();

    act(() => {
      window.dispatchEvent(new Event('focus'));
      vi.advanceTimersByTime(lifecycleBlurPauseDebounceMs * 2);
    });

    expect(dispatchMock.playerModel.playerPause).not.toHaveBeenCalled();
    expect(dispatchMock.playerModel.playerResume).not.toHaveBeenCalled();
  });

  test('never auto-resumes a manual pause across window blur -> focus', () => {
    storeState.playerModel.playerPlaying = false;
    storeState.sessionModel._manualPause = true;
    fakePlayer.manualPause = true;
    fakePlayer.pauseSource = 'user';
    fakePlayer.audible = false;
    fakeAudio.paused = true;
    renderHost();

    act(() => {
      window.dispatchEvent(new Event('blur'));
      vi.advanceTimersByTime(lifecycleBlurPauseDebounceMs * 2);
      window.dispatchEvent(new Event('focus'));
    });

    expect(dispatchMock.playerModel.playerPause).not.toHaveBeenCalled();
    expect(dispatchMock.playerModel.playerResume).not.toHaveBeenCalled();
  });

  test('does not pause on window blur when optionPauseWhenHiddenOrClosed is disabled', () => {
    storeState.sessionModel.optionPauseWhenHiddenOrClosed = false;
    renderHost();

    act(() => {
      window.dispatchEvent(new Event('blur'));
      vi.advanceTimersByTime(lifecycleBlurPauseDebounceMs * 2);
    });

    expect(dispatchMock.playerModel.playerPause).not.toHaveBeenCalled();
  });

  test('auto-resumes an interruption pause on focus with retry schedule and aborts once audible', () => {
    // Simulate AudioContext interruption winning the race against the 200ms blur timer
    storeState.playerModel.playerPlaying = false;
    storeState.sessionModel._manualPause = true;
    fakePlayer.manualPause = true;
    fakePlayer.pauseSource = 'interruption';
    fakePlayer.audible = false;
    fakePlayer.sincePauseMs = 1500;
    fakeAudio.paused = true;

    // First resume attempt does not yet become audible; second retry (300ms) succeeds
    let resumeAttempts = 0;
    dispatchMock.playerModel.playerResume.mockImplementation((_reason?: string) => {
      resumeAttempts += 1;
      if (resumeAttempts >= 2) {
        storeState.playerModel.playerPlaying = true;
        storeState.sessionModel._manualPause = false;
        fakePlayer.manualPause = false;
        fakePlayer.pauseSource = null;
        fakePlayer.audible = true;
        fakeAudio.paused = false;
      }
    });

    renderHost();

    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(resumeAttempts).toBe(1);
    expect(playerXMock.resumeAudioContexts).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(resumeAttempts).toBe(2);

    // Subsequent scheduled retries (800, 1500, 3000ms) must abort because playback is now audible
    act(() => {
      vi.advanceTimersByTime(3500);
    });
    expect(resumeAttempts).toBe(2);
  });

  test('auto-resumes an interruption pause when AudioContext transitions back to running', () => {
    storeState.playerModel.playerPlaying = false;
    storeState.sessionModel._manualPause = true;
    fakePlayer.manualPause = true;
    fakePlayer.pauseSource = 'interruption';
    fakePlayer.audible = false;
    fakePlayer.sincePauseMs = 800;
    fakeAudio.paused = true;

    renderHost();

    act(() => {
      audioCtxListeners.forEach((cb) => cb());
    });

    expect(dispatchMock.playerModel.playerResume).toHaveBeenCalledWith('interruption-resume');
  });

  test('does not auto-resume an expired interruption (>2 min) or a manual/external pause on focus', () => {
    storeState.playerModel.playerPlaying = false;
    storeState.sessionModel._manualPause = true;
    fakePlayer.manualPause = true;
    fakePlayer.pauseSource = 'interruption';
    fakePlayer.audible = false;
    fakePlayer.sincePauseMs = 3 * 60 * 1000;
    fakeAudio.paused = true;

    renderHost();

    act(() => {
      window.dispatchEvent(new Event('focus'));
      vi.advanceTimersByTime(4000);
    });
    expect(dispatchMock.playerModel.playerResume).not.toHaveBeenCalled();

    // External (e.g. pure voice pause without blur) must also stay paused
    fakePlayer.pauseSource = 'external';
    fakePlayer.sincePauseMs = 500;
    act(() => {
      window.dispatchEvent(new Event('focus'));
      vi.advanceTimersByTime(4000);
    });
    expect(dispatchMock.playerModel.playerResume).not.toHaveBeenCalled();
  });

  test('upgrades interruption pause to lifecycle on hide/lock and blocks AudioContext running resume while hidden', () => {
    // Playing -> Grok (interruption) -> car locks / tab hides -> AudioContext wakes to running
    storeState.playerModel.playerPlaying = false;
    storeState.sessionModel._manualPause = true;
    fakePlayer.manualPause = true;
    fakePlayer.pauseSource = 'interruption';
    fakePlayer.audible = false;
    fakePlayer.sincePauseMs = 800;
    fakeAudio.paused = true;

    renderHost();

    // Car locks / browser hides
    setDocumentVisibility('hidden');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    renderHost();

    expect(dispatchMock.playerModel.playerPause).toHaveBeenCalledWith('lifecycle');
    expect(fakePlayer.pauseSource).toBe('lifecycle');

    // Keep-alive or OS wakes AudioContext to running while still hidden -> MUST stay paused
    act(() => {
      audioCtxListeners.forEach((cb) => cb());
      vi.advanceTimersByTime(4000);
    });
    expect(dispatchMock.playerModel.playerResume).not.toHaveBeenCalled();
  });

  test('blocks AudioContext running auto-resume while document is hidden even if source is still interruption', () => {
    storeState.playerModel.playerPlaying = false;
    storeState.sessionModel._manualPause = true;
    fakePlayer.manualPause = true;
    fakePlayer.pauseSource = 'interruption';
    fakePlayer.audible = false;
    fakePlayer.sincePauseMs = 500;
    fakeAudio.paused = true;

    setDocumentVisibility('hidden');
    renderHost();

    act(() => {
      audioCtxListeners.forEach((cb) => cb());
      vi.advanceTimersByTime(4000);
    });
    expect(dispatchMock.playerModel.playerResume).not.toHaveBeenCalled();
  });

  test('manual pause -> Grok blur + AudioContext running -> stays paused', () => {
    storeState.playerModel.playerPlaying = false;
    storeState.sessionModel._manualPause = true;
    fakePlayer.manualPause = true;
    fakePlayer.pauseSource = 'media-session';
    fakePlayer.audible = false;
    fakePlayer.sincePauseMs = 1000;
    fakeAudio.paused = true;

    renderHost();

    act(() => {
      window.dispatchEvent(new Event('blur'));
      vi.advanceTimersByTime(lifecycleBlurPauseDebounceMs * 2);
      audioCtxListeners.forEach((cb) => cb());
      window.dispatchEvent(new Event('focus'));
      vi.advanceTimersByTime(4000);
    });

    expect(dispatchMock.playerModel.playerResume).not.toHaveBeenCalled();
  });

  test('manual pause synchronously cancels pending interruption resume retries', () => {
    storeState.playerModel.playerPlaying = false;
    storeState.sessionModel._manualPause = true;
    fakePlayer.manualPause = true;
    fakePlayer.pauseSource = 'interruption';
    fakePlayer.audible = false;
    fakePlayer.sincePauseMs = 500;
    fakeAudio.paused = true;

    let attempts = 0;
    dispatchMock.playerModel.playerResume.mockImplementation(() => {
      attempts += 1;
    });

    renderHost();

    // Focus triggers attempt 1 (0ms) and schedules retries at 300/800/1500/3000ms
    act(() => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(attempts).toBe(1);

    // User pauses before 300ms retry fires
    fakePlayer.pauseSource = 'user';
    act(() => {
      pauseListeners.forEach((cb) => cb('user'));
      vi.advanceTimersByTime(4000);
    });
    expect(attempts).toBe(1);
  });
});
