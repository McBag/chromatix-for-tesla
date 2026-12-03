// Tests generated using AI

import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import {
  clearMediaSessionPauseOrigin,
  mediaSessionDoubleTapStopMs,
  mediaSessionDuplicatePauseMs,
} from 'js/services/mediaSessionPauseAction';
import { defaultMediaSessionPausePolicy, mediaSessionPausePolicy } from 'js/services/mediaSessionPausePolicy';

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
  playIntentAt: 0,
}));

vi.mock('js/services/player', () => ({
  msSincePlayIntent: () => (fake.playIntentAt ? Date.now() - fake.playIntentAt : Infinity),
  isManualPause: () => fake.manualPause,
  isHardStopped: () => fake.hardStopped,
  isPlaybackExpected: () => !fake.manualPause,
  isActivePlaybackAudible: () => !fake.manualPause,
  clearManualPauseFlag: () => {
    fake.manualPause = false;
    fake.hardStopped = false;
  },
  ensureAudioKeepAlive: vi.fn(),
  nudgeActivePlayback: vi.fn(),
  handleBecameHidden: vi.fn(),
  getPlaybackProgressMs: () => 0,
  getCurrentDuration: () => 0,
  setProgress: vi.fn(),
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('Testing "useMediaControls" Tesla-bar square taps', () => {
  let actionHandlers: Record<string, (() => void) | null>;
  let root: Root;
  let container: HTMLDivElement;
  const handlers = {
    play: vi.fn(() => {
      fake.manualPause = false;
      fake.hardStopped = false;
      fake.playIntentAt = Date.now();
    }),
    pause: vi.fn(() => {
      fake.manualPause = true;
    }),
    stop: vi.fn(() => {
      fake.manualPause = true;
      fake.hardStopped = true;
      clearMediaSessionPauseOrigin();
    }),
    prev: vi.fn(),
    next: vi.fn(),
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
    Object.assign(fake, { manualPause: false, hardStopped: false, playIntentAt: 0 });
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

  test('a single tap pauses immediately, without waiting for the double-tap window', () => {
    tap();
    expect(handlers.pause).toHaveBeenCalledTimes(1);
    expect(handlers.stop).not.toHaveBeenCalled();
    expect(handlers.play).not.toHaveBeenCalled();
  });

  test('the duplicate event from the same tap is ignored', () => {
    tap();
    wait(mediaSessionDuplicatePauseMs - 150);
    tap();
    expect(handlers.pause).toHaveBeenCalledTimes(1);
    expect(handlers.stop).not.toHaveBeenCalled();
    expect(handlers.play).not.toHaveBeenCalled();
  });

  test('a second single tap outside the double-tap window resumes', () => {
    tap();
    wait(mediaSessionDoubleTapStopMs + 500);
    tap();
    expect(handlers.pause).toHaveBeenCalledTimes(1);
    expect(handlers.play).toHaveBeenCalledTimes(1);
    expect(handlers.stop).not.toHaveBeenCalled();
    expect(fake.manualPause).toBe(false);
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
    expect(handlers.stop).not.toHaveBeenCalled();
  });

  test('a quick double tap hard-stops and never resumes in between', () => {
    tap();
    wait(350);
    tap();
    expect(handlers.pause).toHaveBeenCalledTimes(1);
    expect(handlers.stop).toHaveBeenCalledTimes(1);
    expect(handlers.play).not.toHaveBeenCalled();
    expect(fake.hardStopped).toBe(true);
  });

  test('a late duplicate after the hard stop does not resume or stop again', () => {
    tap();
    wait(350);
    tap();
    wait(100);
    tap();
    wait(2000);
    tap();
    expect(handlers.stop).toHaveBeenCalledTimes(1);
    expect(handlers.play).not.toHaveBeenCalled();
  });

  test('Play after a hard stop starts playback, then the square pauses again', () => {
    tap();
    wait(350);
    tap();
    expect(handlers.stop).toHaveBeenCalledTimes(1);

    wait(3000);
    actionHandlers.play?.();
    expect(handlers.play).toHaveBeenCalledTimes(1);
    expect(fake.manualPause).toBe(false);
    expect(fake.hardStopped).toBe(false);

    wait(2500);
    tap();
    expect(handlers.pause).toHaveBeenCalledTimes(2);
    wait(1500);
    tap();
    expect(handlers.play).toHaveBeenCalledTimes(2);
  });

  test('with the hard stop switched off, a quick second tap is only debounced', () => {
    mediaSessionPausePolicy.hardStopOnMediaSessionDoubleTap = false;
    tap();
    wait(350);
    tap();
    expect(handlers.stop).not.toHaveBeenCalled();
    expect(handlers.play).not.toHaveBeenCalled();
    wait(1000);
    tap();
    expect(handlers.play).toHaveBeenCalledTimes(1);
  });
});
