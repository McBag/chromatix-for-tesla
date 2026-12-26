// Tests generated using AI

/**
 * Player Service Test Suite
 *
 * Validates the single audio element player.
 * Each test reimports the module fresh so module-level state is fully zeroed.
 *
 * Mock audio elements are captured at createElement time so tests can inspect
 * their state (src, currentTime, volume, paused) directly.
 */

import { MockHTMLAudioElement } from '../../../__mocks__/HTMLAudioElement';

// ======================================================================
// HELPERS
// ======================================================================

/**
 * Reimports player.native with fresh module state.
 * Must be called inside beforeEach after vi.resetModules().
 */
async function freshPlayer() {
  const mod = await import('./player.native');
  return mod;
}

type Player = Awaited<ReturnType<typeof freshPlayer>>;

// Captured mock elements — reset alongside the module.
let createdElements: MockHTMLAudioElement[] = [];

// ======================================================================
// GLOBAL SETUP
// ======================================================================

const originalCreateElement = document.createElement.bind(document);

global.document.createElement = (tagName: string) => {
  if (tagName.toLowerCase() === 'audio') {
    const el = new MockHTMLAudioElement();
    createdElements.push(el);
    return el as any;
  }
  return originalCreateElement(tagName);
};

global.requestAnimationFrame = vi.fn((cb) => setTimeout(cb, 0)) as unknown as typeof requestAnimationFrame;

// ======================================================================
// TESTS
// ======================================================================

describe('Player Service', () => {
  let player: Player;

  const mockCallbacks = {
    onLoadStart: vi.fn(),
    onCanPlay: vi.fn(),
    onEnded: vi.fn(),
    onError: vi.fn(),
  };

  const defaultInit = () =>
    player.init({
      volumeLevel: 75,
      volumeMuted: false,
      ...mockCallbacks,
    });

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.resetModules();
    localStorage.removeItem('chromatix_pause_lock_v1');
    localStorage.removeItem('chromatix:gapless-adaptive-lead-v1');
    createdElements = [];
    player = await freshPlayer();
  });

  // Convenience accessor — after init(), the single player element is at index 0.
  const elementA = () => createdElements[0];

  // ======================================================================
  // INITIALISATION
  // ======================================================================

  describe('Initialisation', () => {
    test('creates one audio element on init', () => {
      defaultInit();
      expect(createdElements).toHaveLength(1);
    });

    test('sets volume correctly on init (unmuted)', () => {
      player.init({ volumeLevel: 60, volumeMuted: false, ...mockCallbacks });
      expect(elementA().volume).toBe(0.6);
    });

    test('sets volume to 0 on init when muted', () => {
      player.init({ volumeLevel: 80, volumeMuted: true, ...mockCallbacks });
      expect(elementA().volume).toBe(0);
    });

    test('does not create new elements on a second init call', () => {
      defaultInit();
      defaultInit();
      expect(createdElements).toHaveLength(1);
    });

    test('registers loadstart, canplay, ended, and error listeners', () => {
      defaultInit();
      // Tesla player advances via setTrackEndedCallback, not init onEnded.
      player.setTrackEndedCallback(mockCallbacks.onEnded);

      (elementA() as any).mockTriggerEvent('loadstart');
      expect(mockCallbacks.onLoadStart).toHaveBeenCalledTimes(1);

      (elementA() as any).mockTriggerEvent('canplay');
      expect(mockCallbacks.onCanPlay).toHaveBeenCalledTimes(1);

      (elementA() as any).mockTriggerEvent('ended');
      expect(mockCallbacks.onEnded).toHaveBeenCalledTimes(1);

      (elementA() as any).mockTriggerError({});
      expect(mockCallbacks.onError).toHaveBeenCalledTimes(1);
    });

    test('returns 0 for progress before init', () => {
      expect(player.getCurrentProgress()).toBe(0);
    });
  });

  // ======================================================================
  // TRACK LOADING
  // ======================================================================

  describe('Track Loading', () => {
    beforeEach(() => defaultInit());

    test('sets src on the active element', () => {
      player.loadTrack('http://example.com/track1.mp3');
      expect(elementA().src).toBe('http://example.com/track1.mp3');
    });

    test('starts playback by default', async () => {
      player.loadTrack('http://example.com/track1.mp3');
      // play() is async in the mock; give the micro-task queue a tick
      await Promise.resolve();
      expect(elementA().paused).toBe(false);
    });

    test('does not play when play=false', async () => {
      player.loadTrack('http://example.com/track1.mp3', 0, false);
      await Promise.resolve();
      expect(elementA().paused).toBe(true);
    });

    test('seeks to the correct position when progress is provided', () => {
      player.loadTrack('http://example.com/track1.mp3', 30000);
      // 30 000 ms → 30 s
      expect(elementA().currentTime).toBe(30);
    });

    test('does not seek when progress is 0', () => {
      player.loadTrack('http://example.com/track1.mp3', 0);
      expect(elementA().currentTime).toBe(0);
    });
  });

  // ======================================================================
  // UNLOAD
  // ======================================================================

  describe('Unload', () => {
    test('clears src on the player element', () => {
      defaultInit();
      player.loadTrack('http://example.com/track1.mp3');
      player.unload();
      expect(elementA().src).toBe('');
    });

    test('pauses the player element', async () => {
      defaultInit();
      player.loadTrack('http://example.com/track1.mp3');
      await Promise.resolve();
      player.unload();
      expect(elementA().paused).toBe(true);
    });

    test('can be called before init without throwing', () => {
      expect(() => player.unload()).not.toThrow();
    });

    test('is a no-op before loadTrack() — does not clear src or pause', () => {
      // needsReinit=true until the first loadTrack(); unload() skips idle players.
      defaultInit();
      player.unload();
      // Element was never given a src, so it should remain at its initial state.
      expect(elementA().src).toBe('');
      expect(elementA().paused).toBe(true);
    });

    test('can be called multiple times without throwing', () => {
      defaultInit();
      player.loadTrack('http://example.com/track1.mp3');
      player.unload();
      expect(() => player.unload()).not.toThrow();
    });
  });

  // ======================================================================
  // PLAYBACK CONTROLS
  // ======================================================================

  describe('Playback Controls', () => {
    beforeEach(() => {
      defaultInit();
      player.loadTrack('http://example.com/track1.mp3');
    });

    test('pause() pauses the active element', async () => {
      await Promise.resolve();
      expect(elementA().paused).toBe(false);
      player.pause();
      expect(elementA().paused).toBe(true);
    });

    test('resume() unpauses the active element', async () => {
      await Promise.resolve();
      player.pause();
      expect(elementA().paused).toBe(true);
      player.resume();
      await Promise.resolve();
      expect(elementA().paused).toBe(false);
    });

    test('restart() resets currentTime to 0 and starts playing', async () => {
      player.setProgress(60000); // seek to 60 s
      expect(elementA().currentTime).toBe(60);
      player.restart();
      expect(elementA().currentTime).toBe(0);
      await Promise.resolve();
      expect(elementA().paused).toBe(false);
    });

    test('setProgress() converts ms to seconds on the active element', () => {
      player.setProgress(45000);
      expect(elementA().currentTime).toBe(45);
    });

    test('setProgress(0) seeks to start', () => {
      player.setProgress(50000);
      player.setProgress(0);
      expect(elementA().currentTime).toBe(0);
    });

    test('getCurrentProgress() returns currentTime of the active element in seconds', () => {
      player.setProgress(33000);
      expect(player.getCurrentProgress()).toBe(33);
    });
  });

  // ======================================================================
  // VOLUME CONTROLS
  // ======================================================================

  describe('Volume Controls', () => {
    beforeEach(() => defaultInit());

    test('setVolume() applies to the player element as a fraction', () => {
      player.setVolume(50);
      expect(elementA().volume).toBe(0.5);
    });

    test('setVolume(0) silences the player element', () => {
      player.setVolume(0);
      expect(elementA().volume).toBe(0);
    });

    test('setVolume(100) sets the player element to full volume', () => {
      player.setVolume(100);
      expect(elementA().volume).toBe(1);
    });
  });

  // ======================================================================
  // CALLBACKS AND EVENTS
  // ======================================================================

  describe('Callbacks and Events', () => {
    beforeEach(() => defaultInit());

    test('onLoadStart fires when the active element emits loadstart', async () => {
      player.loadTrack('http://example.com/track1.mp3');
      // MockHTMLAudioElement fires loadstart asynchronously via load()
      await new Promise((r) => setTimeout(r, 100));
      expect(mockCallbacks.onLoadStart).toHaveBeenCalled();
    });

    test('onCanPlay fires when the active element emits canplay', async () => {
      player.loadTrack('http://example.com/track1.mp3');
      await new Promise((r) => setTimeout(r, 200));
      expect(mockCallbacks.onCanPlay).toHaveBeenCalled();
    });

    test('onCanPlay also fires when the active element emits playing (clears stale loading state)', () => {
      player.loadTrack('http://example.com/track1.mp3');
      mockCallbacks.onCanPlay.mockClear();
      (elementA() as any).mockTriggerEvent('playing');
      expect(mockCallbacks.onCanPlay).toHaveBeenCalledTimes(1);
    });

    test('onEnded fires when the active element emits ended', () => {
      player.setTrackEndedCallback(mockCallbacks.onEnded);
      player.loadTrack('http://example.com/track1.mp3');
      (elementA() as any).mockTriggerEvent('ended');
      expect(mockCallbacks.onEnded).toHaveBeenCalledTimes(1);
    });

    test('onError fires with the correct playerElement when the active element errors', () => {
      player.loadTrack('http://example.com/track1.mp3');
      (elementA() as any).mockTriggerEvent('loadstart');
      (elementA() as any).mockTriggerError({});
      expect(mockCallbacks.onError).toHaveBeenCalledTimes(1);
      const callArg = mockCallbacks.onError.mock.calls[0][0];
      expect(callArg).toHaveProperty('event');
      expect(callArg).toHaveProperty('playerElement');
    });

    // Tesla player routes all media errors to onError (no isResetting / empty-src filter).
    // Abort/stale errors are ignored higher up in models.player instead.
    test('onError fires even when error arrives before loadstart', () => {
      player.loadTrack('http://example.com/track1.mp3');
      (elementA() as any).mockTriggerError({});
      expect(mockCallbacks.onError).toHaveBeenCalledTimes(1);
    });

    test('onError fires for MEDIA_ERR_SRC_NOT_SUPPORTED with empty src', () => {
      player.loadTrack('http://example.com/track1.mp3');
      (elementA() as any).mockTriggerEvent('loadstart');
      (elementA() as any).src = '';
      (elementA() as any).error = { code: 4 };
      (elementA() as any).mockTriggerError({});
      expect(mockCallbacks.onError).toHaveBeenCalledTimes(1);
    });

    test('onError fires for MEDIA_ERR_SRC_NOT_SUPPORTED when src is not empty', () => {
      player.loadTrack('http://example.com/track1.mp3');
      (elementA() as any).mockTriggerEvent('loadstart');
      // code=4 with a real src is a genuine unsupported-format error.
      (elementA() as any).error = { code: 4 };
      (elementA() as any).mockTriggerError({});
      expect(mockCallbacks.onError).toHaveBeenCalledTimes(1);
    });
  });

  // ======================================================================
  // MULTI-TRACK STATE MANAGEMENT
  // ======================================================================

  describe('Multi-track State Management', () => {
    beforeEach(() => defaultInit());

    test('loading sequential tracks updates src correctly each time', () => {
      player.loadTrack('http://example.com/track1.mp3');
      expect(elementA().src).toBe('http://example.com/track1.mp3');

      player.loadTrack('http://example.com/track2.mp3');
      expect(elementA().src).toBe('http://example.com/track2.mp3');

      player.loadTrack('http://example.com/track3.mp3');
      expect(elementA().src).toBe('http://example.com/track3.mp3');
    });

    test('setNextTrack preloads the next src on a standby element', () => {
      player.loadTrack('http://example.com/track1.mp3');
      player.setNextTrack('http://example.com/track2.mp3');
      const preloaded = createdElements.find((el) => el.src === 'http://example.com/track2.mp3');
      expect(preloaded).toBeTruthy();
      expect(player.getCurrentPlayerElement()?.src).toBe('http://example.com/track1.mp3');
    });

    test('loadTrack adopts a preloaded standby element instead of reusing the first src', () => {
      player.loadTrack('http://example.com/track1.mp3');
      player.setNextTrack('http://example.com/track2.mp3');
      const first = player.getCurrentPlayerElement();
      player.loadTrack('http://example.com/track2.mp3');
      const current = player.getCurrentPlayerElement();
      expect(current).not.toBe(first);
      expect(current?.src).toBe('http://example.com/track2.mp3');
      expect(first?.paused).toBe(true);
    });

    test('maybeWarmStartNext does not hand off 2s early while hidden', () => {
      player.setTrackEndedCallback(mockCallbacks.onEnded);
      player.loadTrack('http://example.com/track1.mp3');
      player.setNextTrack('http://example.com/track2.mp3');

      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      const current = player.getCurrentPlayerElement();
      if (current) current.currentTime = 98;

      player.maybeWarmStartNext();

      expect(player.getCurrentPlayerElement()?.src).toBe('http://example.com/track1.mp3');
      expect(mockCallbacks.onEnded).not.toHaveBeenCalled();
      Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    });

    test('maybeWarmStartNext does not hand off 2s early while visible', () => {
      player.setTrackEndedCallback(mockCallbacks.onEnded);
      player.loadTrack('http://example.com/track1.mp3');
      player.setNextTrack('http://example.com/track2.mp3');

      const current = player.getCurrentPlayerElement();
      if (current) current.currentTime = 98;

      player.maybeWarmStartNext();

      expect(player.getCurrentPlayerElement()?.src).toBe('http://example.com/track1.mp3');
      expect(mockCallbacks.onEnded).not.toHaveBeenCalled();
    });

    test('maybeWarmStartNext pre-starts standby in the hidden lead window and promotes on natural ended without cutting Track 1', async () => {
      player.setTrackEndedCallback(mockCallbacks.onEnded);
      player.loadTrack('http://example.com/track1.mp3');
      player.setNextTrack('http://example.com/track2.mp3');

      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      const current = player.getCurrentPlayerElement() as unknown as MockHTMLAudioElement;
      const standby = createdElements.find((el) => el !== current && el.src === 'http://example.com/track2.mp3')!;
      current.currentTime = 99.86; // 140ms remaining <= 165ms hidden MP3 lead

      player.maybeWarmStartNext();
      await Promise.resolve();
      await Promise.resolve();

      // Standby is already pre-started, while Track 1 keeps playing naturally to `ended`
      expect(standby.paused).toBe(false);
      expect(current.paused).toBe(false);
      expect(player.getCurrentPlayerElement()?.src).toBe('http://example.com/track1.mp3');
      expect(mockCallbacks.onEnded).not.toHaveBeenCalled();

      // Track 1 finishes naturally -> promotes standby seamlessly
      current.currentTime = 100;
      current.ended = true;
      current.paused = true;
      current.mockTriggerEvent('ended');
      await Promise.resolve();

      expect(player.getCurrentPlayerElement()?.src).toBe('http://example.com/track2.mp3');
      expect(mockCallbacks.onEnded).toHaveBeenCalledTimes(1);
      Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    });

    test('maybeWarmStartNext pre-starts standby in the visible codec lead window (116ms MP3) and promotes on ended', async () => {
      player.setTrackEndedCallback(mockCallbacks.onEnded);
      player.loadTrack('http://example.com/track1.mp3');
      player.setNextTrack('http://example.com/track2.mp3');

      const current = player.getCurrentPlayerElement() as unknown as MockHTMLAudioElement;
      const standby = createdElements.find((el) => el !== current && el.src === 'http://example.com/track2.mp3')!;
      current.currentTime = 99.92; // 80ms remaining <= 116ms visible MP3 lead

      player.maybeWarmStartNext();
      await Promise.resolve();
      await Promise.resolve();

      expect(standby.paused).toBe(false);
      expect(current.paused).toBe(false);
      expect(mockCallbacks.onEnded).not.toHaveBeenCalled();

      current.currentTime = 100;
      current.ended = true;
      current.paused = true;
      current.mockTriggerEvent('ended');
      await Promise.resolve();

      expect(player.getCurrentPlayerElement()?.src).toBe('http://example.com/track2.mp3');
      expect(mockCallbacks.onEnded).toHaveBeenCalledTimes(1);
    });

    test('gapless handoff plus loadTrack does not skip the next song', async () => {
      player.setTrackEndedCallback(mockCallbacks.onEnded);
      player.loadTrack('http://example.com/track1.mp3');
      player.setNextTrack('http://example.com/track2.mp3');

      const current = player.getCurrentPlayerElement() as unknown as MockHTMLAudioElement;
      current.currentTime = 99.95;

      player.maybeWarmStartNext();
      await Promise.resolve();
      await Promise.resolve();

      current.currentTime = 100;
      current.ended = true;
      current.paused = true;
      current.mockTriggerEvent('ended');
      await Promise.resolve();

      expect(mockCallbacks.onEnded).toHaveBeenCalledTimes(1);
      player.loadTrack('http://example.com/track2.mp3');
      player.setNextTrack('http://example.com/track3.mp3');

      expect(player.getCurrentPlayerElement()?.src).toBe('http://example.com/track2.mp3');
      expect(mockCallbacks.onEnded).toHaveBeenCalledTimes(1);
    });

    test('four-track gapless cycle advances one song at a time', async () => {
      player.setTrackEndedCallback(mockCallbacks.onEnded);
      const srcs = [1, 2, 3, 4].map((n) => `http://example.com/track${n}.mp3`);

      player.loadTrack(srcs[0]);
      for (let i = 0; i < 3; i++) {
        player.setNextTrack(srcs[i + 1]);
        const current = player.getCurrentPlayerElement() as unknown as MockHTMLAudioElement;
        current.currentTime = 99.95;
        player.maybeWarmStartNext();
        await Promise.resolve();
        await Promise.resolve();

        current.currentTime = 100;
        current.ended = true;
        current.paused = true;
        current.mockTriggerEvent('ended');
        await Promise.resolve();

        expect(player.getCurrentPlayerElement()?.src).toBe(srcs[i + 1]);
        player.loadTrack(srcs[i + 1]);
      }

      expect(mockCallbacks.onEnded).toHaveBeenCalledTimes(3);
      expect(player.getCurrentPlayerElement()?.src).toBe(srcs[3]);
    });

    test('GAPLESS prestart logs local=0 for remote standby and local=1 with 15ms lead for pre-buffered local FLAC blob', async () => {
      const audioDebug = await import('js/debug/audioDebug');
      const dlogSpy = vi.spyOn(audioDebug, 'dlog');

      // 1) Remote FLAC standby (not prebuffered -> local=0, lead=65ms)
      player.loadTrack('http://example.com/track1.flac', 0, true, 100_000, { codec: 'flac' });
      player.setNextTrack('http://example.com/track2.flac', { codec: 'flac', durationMs: 100_000 });
      const currentRemote = player.getCurrentPlayerElement() as unknown as MockHTMLAudioElement;
      currentRemote.currentTime = 99.95; // 50ms <= 65ms remote FLAC lead
      player.maybeWarmStartNext();
      await Promise.resolve();

      expect(dlogSpy).toHaveBeenCalledWith(
        expect.stringMatching(/^GAPLESS prestart lead=65\.0ms rem=\d+ms codec=flac local=0 hidden=0 adaptive=0$/)
      );

      // 2) Pre-buffered local RAM Blob FLAC standby (local=1, lead=15ms)
      let blobSeq = 0;
      const origCreate = URL.createObjectURL;
      const origRevoke = URL.revokeObjectURL;
      URL.createObjectURL = vi.fn(() => `blob:http://localhost/native-test-${++blobSeq}`);
      URL.revokeObjectURL = vi.fn();
      const origFetch = globalThis.fetch;
      globalThis.fetch = vi.fn(async () => ({
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'audio/flac', 'content-length': '128' }),
        arrayBuffer: async () => new ArrayBuffer(128),
      })) as unknown as typeof fetch;

      try {
        dlogSpy.mockClear();
        player.loadTrack('http://example.com/local1.flac', 0, true, 10_000, { codec: 'flac' });
        const elLocal = player.getCurrentPlayerElement() as unknown as MockHTMLAudioElement & { buffered?: TimeRanges };
        elLocal.duration = 10;
        elLocal.readyState = 4;
        elLocal.paused = false;
        elLocal.buffered = { length: 1, start: () => 0, end: () => 10 } as unknown as TimeRanges;
        player.setUpcomingTracks('http://example.com/local1.flac', ['http://example.com/local2.flac'], undefined, {
          currentCodec: 'flac',
          nextCodec: 'flac',
          nextDurationMs: 10_000,
        });
        for (let i = 0; i < 15; i++) await Promise.resolve();

        // At 50ms remaining (> 15ms local FLAC lead): must NOT prestart
        elLocal.currentTime = 9.95;
        player.maybeWarmStartNext();
        expect(dlogSpy).not.toHaveBeenCalledWith(expect.stringMatching(/^GAPLESS prestart/));

        // At 12ms remaining (<= 15ms local FLAC lead): prestarts and logs local=1 adaptive=0
        elLocal.currentTime = 9.988;
        player.maybeWarmStartNext();
        await Promise.resolve();
        expect(dlogSpy).toHaveBeenCalledWith(
          expect.stringMatching(/^GAPLESS prestart lead=15\.0ms rem=\d+ms codec=flac local=1 hidden=0 adaptive=0$/)
        );

        // Complete clean natural `ended` with 27ms overlap -> logs GAPLESS adaptive update
        const nowBeforeEnded = Date.now();
        const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(nowBeforeEnded + 27);
        elLocal.currentTime = 10;
        elLocal.ended = true;
        elLocal.paused = true;
        elLocal.mockTriggerEvent('ended');
        nowSpy.mockRestore();

        expect(dlogSpy).toHaveBeenCalledWith(
          expect.stringMatching(
            /^GAPLESS adaptive bucket=local:lossless:visible overlap=\d+\.\dms startup=\d+\.\dms lead=15\.0ms->\d+\.\dms n=1$/
          )
        );
      } finally {
        player.clearPrebuffer('test-cleanup');
        URL.createObjectURL = origCreate;
        URL.revokeObjectURL = origRevoke;
        globalThis.fetch = origFetch;
      }
    });

    test('getCurrentProgress() returns 0 after unload', () => {
      player.loadTrack('http://example.com/track1.mp3');
      player.setProgress(30000);
      expect(player.getCurrentProgress()).toBe(30); // confirm position was set
      player.unload();
      // unload() explicitly sets currentTime to 0 (without calling load()).
      expect(player.getCurrentProgress()).toBe(0);
    });
  });

  // ======================================================================
  // EDGE CASES
  // ======================================================================

  describe('Edge Cases', () => {
    test('all controls are safe to call before init (no throw)', () => {
      expect(() => player.pause()).not.toThrow();
      expect(() => player.resume()).not.toThrow();
      expect(() => player.restart()).not.toThrow();
      expect(() => player.setVolume(50)).not.toThrow();
      expect(() => player.setProgress(30000)).not.toThrow();
      expect(player.getCurrentProgress()).toBe(0);
    });

    test('loadTrack with empty string src is handled without throwing', () => {
      defaultInit();
      expect(() => player.loadTrack('')).not.toThrow();
      expect(elementA().src).toBe('');
    });

    test('setProgress with a negative value is passed through to the element', () => {
      defaultInit();
      player.loadTrack('http://example.com/track1.mp3');
      // The player does no bounds-checking; the browser would clamp it.
      // Verify no throw and the value is set.
      player.setProgress(-5000);
      expect(elementA().currentTime).toBe(0);
    });

    test('pause then resume restores the saved position if currentTime reset', async () => {
      defaultInit();
      player.setTrackEndedCallback(mockCallbacks.onEnded);
      player.loadTrack('http://example.com/track1.mp3', 0, true, 200000);
      await Promise.resolve();
      elementA().currentTime = 42;
      player.pause();
      elementA().currentTime = 0;
      player.resume();
      await Promise.resolve();
      expect(elementA().currentTime).toBe(42);
      expect(mockCallbacks.onEnded).not.toHaveBeenCalled();
    });

    test('ended mid-track with known duration does not skip to the next song', () => {
      defaultInit();
      player.setTrackEndedCallback(mockCallbacks.onEnded);
      player.loadTrack('http://example.com/track1.mp3', 50000, true, 200000);
      elementA().currentTime = 50;
      (elementA() as any).ended = true;
      (elementA() as any).mockTriggerEvent('ended');
      expect(mockCallbacks.onEnded).not.toHaveBeenCalled();
      expect(elementA().currentTime).toBe(50);
    });

    test('seek is remembered across a buffer reload', () => {
      defaultInit();
      player.loadTrack('http://example.com/track1.mp3', 0, true, 200000);
      player.setProgress(90000);
      expect(elementA().currentTime).toBe(90);
      elementA().currentTime = 0;
      expect(player.getPlaybackProgressMs()).toBe(90000);
      player.recoverToSavedPosition(false);
      expect(elementA().currentTime).toBe(90);
    });
  });

  // ======================================================================
  // MEDIA SESSION HOLD ON MANUAL PAUSE
  // ======================================================================

  describe('Media Session hold on manual pause', () => {
    let setPositionState: ReturnType<typeof vi.fn>;
    let lastCtx: {
      state: string;
      close: () => Promise<void>;
      resumeCount: number;
      triggerStateChange: (nextState: string) => void;
    } | null;

    const silentEl = () => createdElements.find((el) => el.loop) ?? createdElements.find((el) => el.volume === 0.01);

    beforeEach(async () => {
      lastCtx = null;
      const FakeAudioContext = function FakeAudioContext() {
        const stateListeners = new Set<() => void>();
        const ctx = {
          state: 'running',
          currentTime: 0,
          destination: {},
          resumeCount: 0,
          createOscillator() {
            return {
              frequency: { value: 0 },
              type: 'sine',
              connect() {},
              start() {},
              stop() {},
              disconnect() {},
            };
          },
          createGain() {
            return {
              gain: { value: 0, setValueAtTime() {}, linearRampToValueAtTime() {} },
              connect() {},
              disconnect() {},
            };
          },
          resume() {
            ctx.resumeCount += 1;
            ctx.state = 'running';
            return Promise.resolve();
          },
          close() {
            ctx.state = 'closed';
            return Promise.resolve();
          },
          addEventListener(type: string, listener: () => void) {
            if (type === 'statechange') stateListeners.add(listener);
          },
          removeEventListener(type: string, listener: () => void) {
            if (type === 'statechange') stateListeners.delete(listener);
          },
          triggerStateChange(nextState: string) {
            ctx.state = nextState;
            stateListeners.forEach((listener) => listener());
          },
        };
        lastCtx = ctx;
        return ctx;
      };
      (window as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;
      setPositionState = vi.fn();
      Object.defineProperty(navigator, 'mediaSession', {
        configurable: true,
        value: {
          metadata: { title: 'Hungry for Life', artist: 'April Art - Fairground' },
          playbackState: 'none',
          setPositionState,
          setActionHandler: vi.fn(),
        },
      });
      defaultInit();
      player.loadTrack('http://example.com/track1.mp3', 0, true, 200000);
      await Promise.resolve();
    });

    test('defaults hold the session, keep the silent loop playing, and register stop as pause', () => {
      expect(player.mediaSessionPausePolicy.keepMediaSessionOnManualPause).toBe(true);
      expect(player.mediaSessionPausePolicy.keepSilentKeepAlivePlayingOnPause).toBe(true);
      expect(player.mediaSessionPausePolicy.registerMediaSessionStopAsPause).toBe(true);
    });

    test('lifecycle pause keeps Media Session claimed and the silent loop playing', () => {
      const silent = silentEl();
      expect(silent).toBeTruthy();
      const silentSrc = silent!.src;

      player.pause('lifecycle');

      expect(elementA().paused).toBe(true);
      expect(navigator.mediaSession.playbackState).toBe('paused');
      expect(navigator.mediaSession.metadata?.title).toBe('Hungry for Life');
      expect(lastCtx?.state).not.toBe('closed');
      expect(silent!.src).toBe(silentSrc);
    });

    test('pause keeps Media Session claimed and the silent loop playing', async () => {
      const silent = silentEl();
      expect(silent).toBeTruthy();
      const silentSrc = silent!.src;
      expect(silentSrc).toBeTruthy();
      expect(lastCtx?.state).toBe('running');

      player.pause();

      expect(elementA().paused).toBe(true);
      expect(player.isManualPause()).toBe(true);
      expect(navigator.mediaSession.playbackState).toBe('paused');
      expect(navigator.mediaSession.metadata?.title).toBe('Hungry for Life');
      expect(setPositionState).toHaveBeenCalled();
      expect(lastCtx?.state).not.toBe('closed');
      expect(silent!.src).toBe(silentSrc);
      expect(silent!.paused).toBe(false);
    });

    test('a second pause is ignored once the session is already held', async () => {
      const silent = silentEl();
      const silentSrc = silent!.src;
      player.pause();
      player.pause();
      expect(elementA().paused).toBe(true);
      expect(silent!.src).toBe(silentSrc);
      expect(silent!.paused).toBe(false);
      expect(lastCtx?.state).not.toBe('closed');
      expect(navigator.mediaSession.playbackState).toBe('paused');
    });

    test('resume after a held pause starts the active element again', async () => {
      player.pause();
      expect(elementA().paused).toBe(true);
      expect(silentEl()?.paused).toBe(false);
      player.resume();
      await Promise.resolve();
      expect(player.isManualPause()).toBe(false);
      expect(elementA().paused).toBe(false);
      expect(navigator.mediaSession.playbackState).toBe('playing');
      expect(lastCtx?.state).not.toBe('closed');
    });

    test('optional in-place silent pause leaves src and AudioContext in place', async () => {
      player.mediaSessionPausePolicy.keepSilentKeepAlivePlayingOnPause = false;
      const silent = silentEl();
      const silentSrc = silent!.src;
      player.pause();
      expect(elementA().paused).toBe(true);
      expect(silent!.paused).toBe(true);
      expect(silent!.src).toBe(silentSrc);
      expect(lastCtx?.state).not.toBe('closed');
      expect(navigator.mediaSession.playbackState).toBe('paused');
    });

    test('hard stop (exit signal) releases stream and silent keep-alive while keeping Media Session paused and preserving position', async () => {
      const pauseLock = await import('./pauseLock');
      const silent = silentEl();
      elementA().currentTime = 77;
      elementA().mockTriggerEvent('timeupdate');
      player.pause();
      expect(silent!.paused).toBe(false);

      player.hardStop();

      expect(player.isHardStopped()).toBe(true);
      expect(player.isManualPause()).toBe(true);
      expect(pauseLock.getPauseSource()).toBe('exit');
      expect(pauseLock.isExitLockActive()).toBe(true);
      expect(player.getCurrentProgress()).toBeCloseTo(77, 1);
      expect(elementA().paused).toBe(true);
      expect(elementA().src).toBe('');
      expect(silent!.src).toBe('');
      expect(silent!.paused).toBe(true);
      expect(lastCtx?.state).toBe('closed');
      expect(navigator.mediaSession.playbackState).toBe('paused');
    });

    test('keep-alive and Media Session re-asserts stay off while hard-stopped', async () => {
      player.hardStop();
      const ctxAfterStop = lastCtx;
      const loopsAfterStop = createdElements.filter((el) => el.loop).length;

      player.ensureAudioKeepAlive();
      player.syncHiddenMediaSession(10, 200);
      player.setManualPause(true);
      player.pause();

      expect(lastCtx).toBe(ctxAfterStop);
      expect(lastCtx?.state).toBe('closed');
      expect(createdElements.filter((el) => el.loop && el.src).length).toBe(0);
      expect(createdElements.filter((el) => el.loop).length).toBe(loopsAfterStop);
      expect(navigator.mediaSession.playbackState).toBe('paused');
      expect(player.isHardStopped()).toBe(true);
    });

    test('direct browser/OS <audio> play or playing while paused is immediately re-paused and restores position', () => {
      elementA().currentTime = 64;
      elementA().mockTriggerEvent('timeupdate');
      player.pause('user');
      expect(elementA().paused).toBe(true);

      // Simulate vehicle/OS resuming the <audio> element directly while paused
      elementA().paused = false;
      elementA().currentTime = 69;
      elementA().mockTriggerEvent('play');

      expect(elementA().paused).toBe(true);
      expect(elementA().currentTime).toBeCloseTo(64, 1);
      expect(navigator.mediaSession.playbackState).toBe('paused');
    });

    test('ended event while paused never advances to the next track', () => {
      const onEnded = vi.fn();
      player.setTrackEndedCallback(onEnded);
      elementA().currentTime = 199;
      elementA().mockTriggerEvent('timeupdate');
      player.pause('user');

      elementA().mockTriggerEvent('ended');

      expect(onEnded).not.toHaveBeenCalled();
      expect(player.isManualPause()).toBe(true);
      player.setTrackEndedCallback(null);
    });

    test('external <audio> pause (e.g. Grok) outside minimize-grace locks playback instead of auto-resuming', async () => {
      const pauseLock = await import('./pauseLock');
      const onExternalPause = vi.fn();
      player.setExternalPauseCallback(onExternalPause);
      elementA().currentTime = 48;
      elementA().mockTriggerEvent('timeupdate');

      // Page is visible (not a Tesla minimize pause) -> Grok / system pauses <audio>
      Object.defineProperty(document, 'hidden', { configurable: true, value: false });
      elementA().mockTriggerEvent('pause');

      expect(onExternalPause).toHaveBeenCalledTimes(1);
      expect(player.isManualPause()).toBe(true);
      expect(pauseLock.getPauseSource()).toBe('external');
      expect(player.getCurrentProgress()).toBeCloseTo(48, 1);

      // Follow-up background tick must NOT resume
      player.runBackgroundPlaybackTick();
      expect(player.isManualPause()).toBe(true);
      player.setExternalPauseCallback(null);
    });

    test('auto-pause during the minimize-grace window still re-asserts background playback (does not lock)', () => {
      const onExternalPause = vi.fn();
      player.setExternalPauseCallback(onExternalPause);

      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      player.handleBecameHidden();
      elementA().mockTriggerEvent('pause');

      expect(onExternalPause).not.toHaveBeenCalled();
      expect(player.isManualPause()).toBe(false);
      player.setExternalPauseCallback(null);
      Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    });

    test('play after a hard stop reloads the track and restarts the keep-alive', async () => {
      const pauseLock = await import('./pauseLock');
      player.hardStop();
      expect(pauseLock.isExitLockActive()).toBe(true);
      player.clearManualPauseFlag();
      expect(pauseLock.isExitLockActive()).toBe(false);
      expect(pauseLock.getPauseSource()).toBeNull();
      player.loadTrack('http://example.com/track1.mp3', 42000, true, 200000);
      await Promise.resolve();

      expect(player.isHardStopped()).toBe(false);
      expect(player.isManualPause()).toBe(false);
      expect(elementA().src).toBe('http://example.com/track1.mp3');
      expect(elementA().currentTime).toBe(42);
      expect(navigator.mediaSession.playbackState).toBe('playing');
      expect(lastCtx?.state).toBe('running');
      const newSilent = createdElements.filter((el) => el.loop).at(-1);
      expect(newSilent?.src).toBeTruthy();
      expect(newSilent?.paused).toBe(false);

      player.pause();
      expect(player.isManualPause()).toBe(true);
      expect(newSilent?.paused).toBe(false);
      expect(navigator.mediaSession.playbackState).toBe('paused');
    });

    test('legacy teardown still closes keep-alive when the hold flag is off', async () => {
      player.mediaSessionPausePolicy.keepMediaSessionOnManualPause = false;
      const silent = silentEl();
      player.pause();
      expect(elementA().paused).toBe(true);
      expect(silent!.src).toBe('');
      expect(lastCtx?.state).toBe('closed');
      expect(navigator.mediaSession.playbackState).toBe('paused');
    });
    test('AudioContext statechange to interrupted pauses active playback as interruption without fighting via resume()', async () => {
      const pauseLock = await import('./pauseLock');
      const onExternalPause = vi.fn();
      player.setExternalPauseCallback(onExternalPause);
      elementA().currentTime = 52;
      elementA().mockTriggerEvent('timeupdate');
      const resumesBefore = lastCtx!.resumeCount;

      lastCtx!.triggerStateChange('interrupted');

      expect(elementA().paused).toBe(true);
      expect(onExternalPause).toHaveBeenCalledTimes(1);
      expect(player.isManualPause()).toBe(true);
      expect(pauseLock.getPauseSource()).toBe('interruption');
      expect(lastCtx!.resumeCount).toBe(resumesBefore);
      expect(lastCtx!.state).toBe('interrupted');
      player.setExternalPauseCallback(null);
    });

    test('AudioContext statechange from running to suspended while visible pauses active playback as interruption (or external when msIntResume=0)', async () => {
      const pauseLock = await import('./pauseLock');
      const onExternalPause = vi.fn();
      player.setExternalPauseCallback(onExternalPause);
      Object.defineProperty(document, 'hidden', { configurable: true, value: false });
      elementA().currentTime = 33;
      elementA().mockTriggerEvent('timeupdate');

      lastCtx!.triggerStateChange('suspended');

      expect(elementA().paused).toBe(true);
      expect(onExternalPause).toHaveBeenCalledTimes(1);
      expect(player.isManualPause()).toBe(true);
      expect(pauseLock.getPauseSource()).toBe('interruption');

      // When autoResumeAfterInterruption is disabled (?msIntResume=0), falls back to 'external'
      player.resume('user-play');
      player.mediaSessionPausePolicy.autoResumeAfterInterruption = false;
      lastCtx!.state = 'running';
      lastCtx!.triggerStateChange('running');
      lastCtx!.triggerStateChange('suspended');
      expect(pauseLock.getPauseSource()).toBe('external');
      player.setExternalPauseCallback(null);
    });

    test('audio element pause within 1.5s of blur classifies as interruption, without blur stays external', async () => {
      const pauseLock = await import('./pauseLock');
      Object.defineProperty(document, 'hidden', { configurable: true, value: false });

      // With recent blur -> interruption
      player.noteWindowBlurOrHide(Date.now());
      elementA().paused = true;
      elementA().mockTriggerEvent('pause');
      expect(pauseLock.getPauseSource()).toBe('interruption');

      // Without recent blur -> external (e.g. pure voice command pause)
      player.resume('user-play');
      player.noteWindowBlurOrHide(Date.now() - 5000);
      elementA().paused = true;
      elementA().mockTriggerEvent('pause');
      expect(pauseLock.getPauseSource()).toBe('external');
    });
  });

  // ======================================================================
  // MICRO-STUTTER PREVENTION (AUDIO BUFFER, SILENT LOOP, PLAY DEDUPE)
  // ======================================================================

  describe('Micro-stutter prevention', () => {
    test('builds a 60s 48kHz seamless zero-crossing near-silent WAV (240x fewer loop wraps than 0.25s)', () => {
      const buffer = player.buildNearSilentLoopWavBuffer();
      const view = new DataView(buffer);

      const expectedSamples = player.SILENT_LOOP_SAMPLE_RATE * player.SILENT_LOOP_DURATION_SEC;
      const expectedDataSize = expectedSamples * 2;

      expect(player.SILENT_LOOP_SAMPLE_RATE).toBe(48000);
      expect(player.SILENT_LOOP_DURATION_SEC).toBe(60);
      expect(buffer.byteLength).toBe(44 + expectedDataSize);
      // Sample rate & PCM metadata in WAV header
      expect(view.getUint16(20, true)).toBe(1); // PCM
      expect(view.getUint16(22, true)).toBe(1); // mono
      expect(view.getUint32(24, true)).toBe(48000);
      expect(view.getUint32(40, true)).toBe(expectedDataSize);

      // Seamless zero-crossing at start and end of 60s loop, with non-zero quiet sine peak
      expect(view.getInt16(44, true)).toBe(0);
      expect(view.getInt16(44 + 600 * 2, true)).toBe(8);
      expect(Math.abs(view.getInt16(44 + (expectedSamples - 1) * 2, true))).toBeLessThanOrEqual(1);
    });

    test('creates keep-alive AudioContext with latencyHint="playback" and keeps AudioParam timeline bounded', () => {
      const ctxOptions: Array<AudioContextOptions | undefined> = [];
      const cancelScheduledValues = vi.fn();
      const setValueAtTime = vi.fn();
      const linearRampToValueAtTime = vi.fn();

      const FakeAudioContext = function FakeAudioContext(options?: AudioContextOptions) {
        ctxOptions.push(options);
        return {
          state: 'running',
          currentTime: 5,
          destination: {},
          createOscillator() {
            return {
              frequency: { value: 0 },
              type: 'sine',
              connect() {},
              start() {},
              stop() {},
              disconnect() {},
            };
          },
          createGain() {
            return {
              gain: { value: 0, cancelScheduledValues, setValueAtTime, linearRampToValueAtTime },
              connect() {},
              disconnect() {},
            };
          },
          resume: () => Promise.resolve(),
          close: () => Promise.resolve(),
          addEventListener() {},
          removeEventListener() {},
        };
      };
      (window as unknown as { AudioContext: unknown }).AudioContext = FakeAudioContext;

      const baseNow = 100_000;
      const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(baseNow);
      try {
        defaultInit();
        player.loadTrack('http://example.com/track1.flac', 0, true, 200000);
        expect(ctxOptions[0]).toEqual({ latencyHint: 'playback' });

        // First nudge runs after creation, then repeated calls inside 30s must NOT spam automation ramps
        nowSpy.mockReturnValue(baseNow + 2_000);
        player.ensureAudioKeepAlive();
        const firstRampCount = setValueAtTime.mock.calls.length;
        expect(firstRampCount).toBe(1);
        expect(cancelScheduledValues).toHaveBeenCalledWith(0);

        nowSpy.mockReturnValue(baseNow + 10_000);
        player.ensureAudioKeepAlive();
        nowSpy.mockReturnValue(baseNow + 25_000);
        player.ensureAudioKeepAlive();
        expect(setValueAtTime.mock.calls.length).toBe(firstRampCount);

        // Once 30s elapse, one clean nudge runs after clearing old timeline events
        nowSpy.mockReturnValue(baseNow + 33_000);
        player.ensureAudioKeepAlive();
        expect(setValueAtTime.mock.calls.length).toBe(firstRampCount + 1);
        expect(cancelScheduledValues).toHaveBeenCalledTimes(2);
      } finally {
        nowSpy.mockRestore();
      }
    });

    test('loadTrack followed immediately by nudgeActivePlayback does not issue duplicate play() calls', async () => {
      defaultInit();
      const el = elementA();
      el.readyState = 0;
      const playSpy = vi.spyOn(el, 'play');

      player.loadTrack('http://example.com/track1.flac', 0, true, 200000);
      player.nudgeActivePlayback();
      player.nudgeActivePlayback();

      // Element becomes ready -> single play() call, not 2 or 3 stacked listeners
      el.readyState = 4;
      el.mockTriggerEvent('canplay');
      await Promise.resolve();

      expect(playSpy).toHaveBeenCalledTimes(1);
    });
  });
});
