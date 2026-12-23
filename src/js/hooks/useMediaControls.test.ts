// Tests generated using AI

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import { clearMediaSessionPauseOrigin, mediaSessionDuplicatePauseMs } from 'js/services/mediaSessionPauseAction';
import { defaultMediaSessionPausePolicy, mediaSessionPausePolicy } from 'js/services/mediaSessionPausePolicy';
import type { PauseSource } from 'js/services/pauseLock';

import useMediaControls from './useMediaControls';

vi.mock('react-redux', () => ({
  useSelector: (selector: (state: unknown) => unknown) => selector({ sessionModel: { keyboardMediaKeys: true } }),
}));

vi.mock('js/debug/audioDebug', () => ({ dlog: vi.fn() }));

// Fake player: the hook only reads these flags; the handlers below change them the way the
// store effects (playerPause / playerResume / playerStop) do in the app.
const fake = vi.hoisted(() => ({
  manualPause: false,
  hardStopped: false,
  pauseSource: null as PauseSource | null,
  pausedAt: 0,
  exitLockUntil: 0,
  playIntentAt: 0,
  suppressed: [] as string[],
}));

vi.mock('js/services/player', () => ({
  msSincePlayIntent: () => (fake.playIntentAt ? Date.now() - fake.playIntentAt : Infinity),
  isManualPause: () => fake.manualPause,
  isHardStopped: () => fake.hardStopped,
  getPauseSource: () => fake.pauseSource,
  msSinceUserPause: () => (fake.manualPause && fake.pausedAt ? Date.now() - fake.pausedAt : Infinity),
  exitLockRemainingMs: () =>
    mediaSessionPausePolicy.pauseLockEnabled && fake.manualPause && fake.pauseSource === 'exit'
      ? Math.max(0, fake.exitLockUntil - Date.now())
      : 0,
  logSuppressedPhantomPlay: (trigger: string) => {
    fake.suppressed.push(trigger);
  },
  isPlaybackExpected: () => !fake.manualPause,
  isActivePlaybackAudible: () => !fake.manualPause,
  wasPlaybackRecentlyActive: () => !fake.manualPause,
  clearManualPauseFlag: () => {
    fake.manualPause = false;
    fake.hardStopped = false;
    fake.pauseSource = null;
    fake.pausedAt = 0;
    fake.exitLockUntil = 0;
  },
  ensureAudioKeepAlive: vi.fn(),
  nudgeActivePlayback: vi.fn(),
  handleBecameHidden: vi.fn(),
  getPlaybackProgressMs: () => 0,
  getCurrentDuration: () => 0,
  setProgress: vi.fn(),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('Testing "useMediaControls" Tesla-bar square taps and pause lock', () => {
  let actionHandlers: Record<string, (() => void) | null>;
  let root: Root;
  let container: HTMLDivElement;
  const handlers = {
    play: vi.fn(() => {
      fake.manualPause = false;
      fake.hardStopped = false;
      fake.pauseSource = null;
      fake.pausedAt = 0;
      fake.exitLockUntil = 0;
      fake.playIntentAt = Date.now();
    }),
    pause: vi.fn((source: PauseSource = 'user') => {
      fake.manualPause = true;
      fake.pauseSource = source;
      fake.pausedAt = Date.now();
      fake.exitLockUntil = 0;
    }),
    prev: vi.fn(),
    next: vi.fn(),
  };

  // The ControlBar Stop button (`playerStop`) is not a Media Session handler.
  const stopButton = {
    press: vi.fn(() => {
      fake.manualPause = true;
      fake.hardStopped = true;
      fake.pauseSource = 'exit';
      fake.pausedAt = Date.now();
      fake.exitLockUntil = mediaSessionPausePolicy.pauseLockEnabled
        ? Date.now() + mediaSessionPausePolicy.exitPauseLockMinutes * 60_000
        : 0;
      clearMediaSessionPauseOrigin();
    }),
  };

  // Tesla fires the same Media Session action for the centre square.
  const tap = (): void => actionHandlers.pause?.();
  const wait = (ms: number): void => {
    vi.advanceTimersByTime(ms);
  };

  const Harness = (): null => useMediaControls(handlers);

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-03T10:00:00Z'));
    Object.assign(fake, {
      manualPause: false,
      hardStopped: false,
      pauseSource: null,
      pausedAt: 0,
      exitLockUntil: 0,
      playIntentAt: 0,
      suppressed: [],
    });
    Object.assign(mediaSessionPausePolicy, defaultMediaSessionPausePolicy);
    clearMediaSessionPauseOrigin();
    vi.clearAllMocks();
    actionHandlers = {};
    Object.defineProperty(navigator, 'mediaSession', {
      configurable: true,
      value: {
        playbackState: 'playing',
        setActionHandler: (action: string, handler: (() => void) | null) => {
          actionHandlers[action] = handler;
        },
      },
    });
    container = document.createElement('div');
    root = createRoot(container);
    act(() => {
      root.render(createElement(Harness));
    });
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
  });

  test('a single tap pauses immediately', () => {
    tap();
    expect(handlers.pause).toHaveBeenCalledTimes(1);
    expect(handlers.pause).toHaveBeenCalledWith('media-session');
    expect(stopButton.press).not.toHaveBeenCalled();
    expect(handlers.play).not.toHaveBeenCalled();
  });

  test('the duplicate event from the same tap is ignored', () => {
    tap();
    wait(mediaSessionDuplicatePauseMs - 150);
    tap();
    expect(handlers.pause).toHaveBeenCalledTimes(1);
    expect(handlers.play).not.toHaveBeenCalled();
  });

  test('a deliberate second tap resumes and never hard-stops, even when quick', () => {
    tap();
    wait(mediaSessionDuplicatePauseMs + 150);
    tap();
    expect(handlers.pause).toHaveBeenCalledTimes(1);
    expect(handlers.play).toHaveBeenCalledTimes(1);
    expect(stopButton.press).not.toHaveBeenCalled();
    expect(fake.manualPause).toBe(false);
    expect(fake.hardStopped).toBe(false);
  });

  test('pause and resume keep toggling across several single taps', () => {
    tap();
    wait(1500);
    tap();
    wait(2500);
    tap();
    wait(1500);
    tap();
    expect(handlers.pause).toHaveBeenCalledTimes(2);
    expect(handlers.play).toHaveBeenCalledTimes(2);
    expect(stopButton.press).not.toHaveBeenCalled();
  });

  test('the Stop button hard-stops (exit-signal) from the paused state and from playback', () => {
    tap();
    wait(1000);
    stopButton.press();
    expect(fake.hardStopped).toBe(true);
    expect(fake.pauseSource).toBe('exit');
    expect(handlers.play).not.toHaveBeenCalled();
  });

  test('phantom Media Session play and track-skip events are suppressed while paused', () => {
    // Manual in-app pause
    handlers.pause('user');
    wait(15_000);

    actionHandlers.play?.();
    actionHandlers.nexttrack?.();
    actionHandlers.previoustrack?.();

    expect(handlers.play).not.toHaveBeenCalled();
    expect(handlers.next).not.toHaveBeenCalled();
    expect(handlers.prev).not.toHaveBeenCalled();
    expect(fake.manualPause).toBe(true);
    expect(fake.suppressed).toEqual(['ms-play', 'ms-nexttrack', 'ms-previoustrack']);
  });

  test('phantom Media Session play after Grok/external pause is suppressed', () => {
    handlers.pause('external');
    wait(30_000);

    actionHandlers.play?.();
    tap();

    expect(handlers.play).not.toHaveBeenCalled();
    expect(fake.manualPause).toBe(true);
    expect(fake.suppressed).toContain('ms-play');
  });

  test('during the 2-minute exit lock, both ms-play and ms-pause are suppressed; after expiry a single tap resumes', () => {
    stopButton.press();
    expect(stopButton.press).toHaveBeenCalledTimes(1);

    // 100 ms, 30 s, 119 s after exit signal -> all suppressed
    wait(100);
    tap();
    wait(30_000);
    actionHandlers.play?.();
    tap();
    wait(89_000);
    actionHandlers.play?.();
    expect(handlers.play).not.toHaveBeenCalled();
    expect(fake.hardStopped).toBe(true);

    // After 2-minute lock expires -> single tap on square (pause or play) resumes immediately
    wait(2_000);
    tap();
    expect(handlers.play).toHaveBeenCalledTimes(1);
    expect(fake.manualPause).toBe(false);
    expect(fake.hardStopped).toBe(false);

    // Next tap pauses again as normal
    wait(2500);
    tap();
    expect(handlers.pause).toHaveBeenCalledTimes(1);
  });

  test('after exit lock expires, Media Session play also resumes on single tap unless strict mode is active', () => {
    stopButton.press();
    expect(stopButton.press).toHaveBeenCalledTimes(1);

    // Wait past the 2-minute exit lock
    wait(125_000);
    actionHandlers.play?.();
    expect(handlers.play).toHaveBeenCalledTimes(1);
    expect(fake.manualPause).toBe(false);
    expect(fake.hardStopped).toBe(false);
  });

  test('in strict mode (?pauseLock=strict), Media Session play and pause remain suppressed even after exit lock expires', () => {
    mediaSessionPausePolicy.allowMediaSessionResumeAfterExitLock = false;
    stopButton.press();

    wait(180_000);
    actionHandlers.play?.();
    tap();

    expect(handlers.play).not.toHaveBeenCalled();
    expect(fake.hardStopped).toBe(true);
  });

  test('with ?pauseLock=0, Media Session play resumes immediately even while paused', () => {
    mediaSessionPausePolicy.pauseLockEnabled = false;
    stopButton.press();
    wait(3000);

    actionHandlers.play?.();
    expect(handlers.play).toHaveBeenCalledTimes(1);
    expect(fake.manualPause).toBe(false);
  });

  test('a deliberate in-page Play after Stop ends the exit lock early; the next bar tap pauses again', () => {
    stopButton.press();
    wait(30_000);
    tap();
    expect(handlers.play).not.toHaveBeenCalled();

    handlers.play();
    expect(fake.hardStopped).toBe(false);
    expect(fake.pauseSource).toBeNull();
    expect(fake.exitLockUntil).toBe(0);

    wait(3000);
    tap();
    expect(handlers.pause).toHaveBeenCalledWith('media-session');
  });

  test('Tesla-bar seek works while playing and during a normal pause, never after Stop or Grok', async () => {
    const playerX = await import('js/services/player');
    const seek = (action: string, details: Record<string, number>): void =>
      (actionHandlers[action] as unknown as ((d: Record<string, number>) => void) | null)?.(details);

    seek('seekto', { seekTime: 42 });
    expect(playerX.setProgress).toHaveBeenLastCalledWith(42000);

    handlers.pause('user');
    seek('seekforward', { seekOffset: 10 });
    expect(playerX.setProgress).toHaveBeenCalledTimes(2);

    handlers.pause('external');
    seek('seekto', { seekTime: 90 });
    seek('seekbackward', { seekOffset: 10 });
    stopButton.press();
    seek('seekto', { seekTime: 90 });
    expect(playerX.setProgress).toHaveBeenCalledTimes(2);
    expect(fake.suppressed).toEqual(['ms-seekto', 'ms-seekbackward', 'ms-seekto']);
  });

  test('after a lifecycle pause (blur/hide), a deliberate Tesla-bar tap resumes playback after the duplicate guard', () => {
    handlers.pause('lifecycle');

    // Immediate echo within 700ms is ignored
    wait(200);
    tap();
    expect(handlers.play).not.toHaveBeenCalled();

    // Deliberate tap after duplicate guard resumes cleanly
    wait(1000);
    tap();
    expect(handlers.play).toHaveBeenCalledTimes(1);
    expect(fake.manualPause).toBe(false);
  });

  test('hidden pause tap pauses immediately after brief 300ms hide debounce without nudges or hidden-burst', async () => {
    const playerX = await import('js/services/player');
    vi.mocked(playerX.nudgeActivePlayback).mockClear();
    vi.mocked(playerX.handleBecameHidden).mockClear();

    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    try {
      document.dispatchEvent(new Event('visibilitychange'));

      // Tap inside brief 300ms minimize debounce is treated as system minimize auto-pause
      wait(150);
      tap();
      expect(handlers.pause).not.toHaveBeenCalled();

      // Next tap at 350ms after hide (only 200ms after previous tap) must NOT have reset the timer
      vi.mocked(playerX.nudgeActivePlayback).mockClear();
      vi.mocked(playerX.handleBecameHidden).mockClear();
      wait(200);
      tap();
      expect(handlers.pause).toHaveBeenCalledTimes(1);
      expect(handlers.pause).toHaveBeenCalledWith('media-session');
      expect(playerX.nudgeActivePlayback).not.toHaveBeenCalled();
      expect(playerX.handleBecameHidden).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    }
  });
});
