// Tests generated using AI

import {
  MEDIA_SESSION_POSITION_THROTTLE_MS,
  resetMediaSessionPositionState,
  setMediaSessionPlaybackState,
  setMediaSessionPositionState,
} from './mediaSessionState';

describe('mediaSessionState', () => {
  afterEach(() => {
    resetMediaSessionPositionState();
  });

  test('writes playbackState only when state actually changes', () => {
    let writes = 0;
    let current: MediaSessionPlaybackState = 'none';
    const original = Object.getOwnPropertyDescriptor(navigator, 'mediaSession');

    Object.defineProperty(navigator, 'mediaSession', {
      configurable: true,
      value: {
        get playbackState() {
          return current;
        },
        set playbackState(v: MediaSessionPlaybackState) {
          writes += 1;
          current = v;
        },
      },
    });

    try {
      expect(setMediaSessionPlaybackState('playing')).toBe(true);
      expect(writes).toBe(1);
      expect(setMediaSessionPlaybackState('playing')).toBe(false);
      expect(writes).toBe(1);
      expect(setMediaSessionPlaybackState('paused')).toBe(true);
      expect(writes).toBe(2);
      expect(setMediaSessionPlaybackState('paused')).toBe(false);
      expect(writes).toBe(2);
    } finally {
      if (original) {
        Object.defineProperty(navigator, 'mediaSession', original);
      }
    }
  });

  test('throttles steady-state playing setPositionState updates while allowing seeks, drift, track and state changes', () => {
    const setPositionState = vi.fn();
    const original = Object.getOwnPropertyDescriptor(navigator, 'mediaSession');

    Object.defineProperty(navigator, 'mediaSession', {
      configurable: true,
      value: {
        playbackState: 'playing',
        setPositionState,
      },
    });

    try {
      const t0 = 10_000;
      // First write goes through immediately
      expect(setMediaSessionPositionState('playing', 10, 200, { now: t0 })).toBe(true);
      expect(setPositionState).toHaveBeenCalledTimes(1);

      // Rapid 100ms-spaced hidden ticks during smooth playback are suppressed
      for (let i = 1; i <= 10; i++) {
        expect(setMediaSessionPositionState('playing', 10 + i * 0.1, 200, { now: t0 + i * 100 })).toBe(false);
      }
      expect(setPositionState).toHaveBeenCalledTimes(1);

      // After 3s throttle window elapses, next sync writes through
      expect(setMediaSessionPositionState('playing', 13, 200, { now: t0 + MEDIA_SESSION_POSITION_THROTTLE_MS })).toBe(
        true
      );
      expect(setPositionState).toHaveBeenCalledTimes(2);

      // Explicit seek (force: true) writes immediately even 50ms later
      expect(
        setMediaSessionPositionState('playing', 90, 200, {
          force: true,
          now: t0 + MEDIA_SESSION_POSITION_THROTTLE_MS + 50,
        })
      ).toBe(true);
      expect(setPositionState).toHaveBeenCalledTimes(3);

      // Sudden position drift (> 1.5s, e.g. stall recovery) writes immediately without force
      expect(
        setMediaSessionPositionState('playing', 85, 200, {
          now: t0 + MEDIA_SESSION_POSITION_THROTTLE_MS + 250,
        })
      ).toBe(true);
      expect(setPositionState).toHaveBeenCalledTimes(4);

      // Track change (duration change > 0.5s) writes immediately
      expect(
        setMediaSessionPositionState('playing', 0, 245, {
          now: t0 + MEDIA_SESSION_POSITION_THROTTLE_MS + 350,
        })
      ).toBe(true);
      expect(setPositionState).toHaveBeenCalledTimes(5);

      // Pause transition writes immediately; repeated identical paused ticks are suppressed
      expect(
        setMediaSessionPositionState('paused', 12, 245, {
          now: t0 + MEDIA_SESSION_POSITION_THROTTLE_MS + 450,
        })
      ).toBe(true);
      expect(setPositionState).toHaveBeenCalledTimes(6);

      expect(
        setMediaSessionPositionState('paused', 12.1, 245, {
          now: t0 + MEDIA_SESSION_POSITION_THROTTLE_MS + 10_000,
        })
      ).toBe(false);
      expect(setPositionState).toHaveBeenCalledTimes(6);

      // Seeking while paused (>= 0.25s change) still updates immediately
      expect(
        setMediaSessionPositionState('paused', 45, 245, {
          now: t0 + MEDIA_SESSION_POSITION_THROTTLE_MS + 10_500,
        })
      ).toBe(true);
      expect(setPositionState).toHaveBeenCalledTimes(7);
    } finally {
      if (original) {
        Object.defineProperty(navigator, 'mediaSession', original);
      }
    }
  });
});
