import { setMediaSessionPlaybackState } from './mediaSessionState';

describe('mediaSessionState', () => {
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
});
