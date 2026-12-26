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
      isGaplessActive: vi.fn(() => false),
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

import usePlaybackKeepAlive from './usePlaybackKeepAlive';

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

describe('Testing "usePlaybackKeepAlive" background keep-alive and interruption resume', () => {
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

  test('does not pause on visibilitychange(hidden) and keeps background keep-alive running', () => {
    setDocumentVisibility('hidden');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      vi.advanceTimersByTime(1000);
    });

    expect(dispatchMock.playerModel.playerPause).not.toHaveBeenCalled();
    expect(fakeAudio.pause).not.toHaveBeenCalled();
    expect(playerXMock.handleBecameHidden).toHaveBeenCalled();
    expect(playerXMock.ensureAudioKeepAlive).toHaveBeenCalled();
    expect(playerXMock.nudgeActivePlayback).toHaveBeenCalled();
  });

  test('does not pause on window blur, pagehide, or freeze', () => {
    act(() => {
      window.dispatchEvent(new Event('blur'));
      window.dispatchEvent(new Event('pagehide'));
      document.dispatchEvent(new Event('freeze'));
      vi.advanceTimersByTime(1000);
    });

    expect(dispatchMock.playerModel.playerPause).not.toHaveBeenCalled();
    expect(fakeAudio.pause).not.toHaveBeenCalled();
    expect(playerXMock.noteWindowBlurOrHide).toHaveBeenCalled();
  });

  test('never auto-resumes a manual pause across hidden -> visible, pageshow, or blur -> focus', () => {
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
      window.dispatchEvent(new Event('blur'));
      vi.advanceTimersByTime(1000);
    });

    setDocumentVisibility('visible');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('pageshow'));
      window.dispatchEvent(new Event('focus'));
      vi.advanceTimersByTime(4000);
    });

    expect(dispatchMock.playerModel.playerResume).not.toHaveBeenCalled();
    expect(dispatchMock.playerModel.playerPause).not.toHaveBeenCalled();
  });

  test('auto-resumes an interruption pause on focus with retry schedule and aborts once audible', () => {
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

  test('auto-resumes an interruption pause when AudioContext transitions back to running while visible', () => {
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

  test('manual pause -> blur + AudioContext running -> stays paused', () => {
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
      vi.advanceTimersByTime(500);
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

  test('does not fire premature near-end requestTrackAdvance while gapless is active or <audio> is still playing naturally', () => {
    // 1) Active playing <audio> 50ms before EOF -> must NOT cut off the final 50ms
    playerXMock.isGaplessActive.mockReturnValue(false);
    fakeAudio.paused = false;
    fakePlayer.progressMs = 179_950;

    act(() => {
      vi.advanceTimersByTime(3500);
    });

    expect(playerXMock.runBackgroundPlaybackTick).toHaveBeenCalled();
    expect(playerXMock.requestTrackAdvance).not.toHaveBeenCalled();

    // 2) Active gapless handoff also suppresses premature advance
    playerXMock.isGaplessActive.mockReturnValue(true);
    fakeAudio.paused = true;
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(playerXMock.requestTrackAdvance).not.toHaveBeenCalled();

    // 3) Paused/stuck <audio> at EOF when gapless is NOT active DOES trigger advance safety net
    playerXMock.isGaplessActive.mockReturnValue(false);
    fakeAudio.paused = true;
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(playerXMock.requestTrackAdvance).toHaveBeenCalled();
  });

  test('releases wake lock sentinel immediately if unmount happens while wakeLock.request is pending', async () => {
    const releaseSpy = vi.fn(async () => undefined);
    let resolveWakeLock!: (sentinel: { release: () => Promise<void>; addEventListener: () => void }) => void;
    Object.defineProperty(navigator, 'wakeLock', {
      configurable: true,
      value: {
        request: vi.fn(
          () =>
            new Promise((resolve) => {
              resolveWakeLock = resolve;
            })
        ),
      },
    });

    // Trigger fresh wakeLock effect by toggling playerPlaying off then on
    storeState.playerModel.playerPlaying = false;
    renderHost();
    storeState.playerModel.playerPlaying = true;
    renderHost();

    // Unmount while wakeLock.request() is still pending
    act(() => {
      root.unmount();
    });

    resolveWakeLock({ release: releaseSpy, addEventListener: vi.fn() });
    await Promise.resolve();
    await Promise.resolve();

    expect(releaseSpy).toHaveBeenCalledTimes(1);
    delete (navigator as unknown as { wakeLock?: unknown }).wakeLock;
    // Recreate root for afterEach cleanup
    root = createRoot(container);
  });
});
