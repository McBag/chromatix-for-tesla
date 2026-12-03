import {
  clearMediaSessionPauseOrigin,
  isMediaSessionManualPause,
  mediaSessionDoubleTapStopMs,
  mediaSessionDuplicatePauseMs,
  mediaSessionPauseToggleDebounceMs,
  msSinceLastMediaSessionPause,
  noteMediaSessionPause,
  resolveMediaSessionPauseAction,
} from './mediaSessionPauseAction';

const base = {
  playIntentGuardMs: 2000,
  toggleDebounceMs: mediaSessionPauseToggleDebounceMs,
};

describe('resolveMediaSessionPauseAction', () => {
  afterEach(() => {
    clearMediaSessionPauseOrigin();
  });

  test('ignores a pause in the play-intent guard window', () => {
    expect(
      resolveMediaSessionPauseAction({
        ...base,
        sincePlayIntentMs: 200,
        isManualPause: false,
        isMediaSessionManualPause: false,
        msSinceLastMediaSessionPause: Infinity,
      })
    ).toBe('ignore-play-intent');
  });

  test('pauses when playback is running', () => {
    expect(
      resolveMediaSessionPauseAction({
        ...base,
        sincePlayIntentMs: 5000,
        isManualPause: false,
        isMediaSessionManualPause: false,
        msSinceLastMediaSessionPause: Infinity,
      })
    ).toBe('pause');
  });

  test('ignores a second Media Session pause within the debounce window', () => {
    expect(
      resolveMediaSessionPauseAction({
        ...base,
        sincePlayIntentMs: 5000,
        isManualPause: true,
        isMediaSessionManualPause: true,
        msSinceLastMediaSessionPause: 100,
      })
    ).toBe('ignore-duplicate');
  });

  test('resumes on a later Media Session pause after a Tesla-bar pause', () => {
    expect(
      resolveMediaSessionPauseAction({
        ...base,
        sincePlayIntentMs: 5000,
        isManualPause: true,
        isMediaSessionManualPause: true,
        msSinceLastMediaSessionPause: 800,
      })
    ).toBe('resume');
  });

  test('does not resume when the pause came from the in-app button', () => {
    expect(
      resolveMediaSessionPauseAction({
        ...base,
        sincePlayIntentMs: 5000,
        isManualPause: true,
        isMediaSessionManualPause: false,
        msSinceLastMediaSessionPause: Infinity,
      })
    ).toBe('ignore-in-app-pause');
  });

  describe('with the double-tap hard stop on', () => {
    const tesla = {
      ...base,
      sincePlayIntentMs: 5000,
      isManualPause: true,
      isMediaSessionManualPause: true,
      hardStopOnDoubleTap: true,
    };

    test('ignores the duplicate event from the same tap', () => {
      expect(resolveMediaSessionPauseAction({ ...tesla, msSinceLastMediaSessionPause: 20 })).toBe('ignore-duplicate');
      expect(
        resolveMediaSessionPauseAction({ ...tesla, msSinceLastMediaSessionPause: mediaSessionDuplicatePauseMs - 1 })
      ).toBe('ignore-duplicate');
    });

    test('hard-stops on a second tap inside the double-tap window', () => {
      expect(
        resolveMediaSessionPauseAction({ ...tesla, msSinceLastMediaSessionPause: mediaSessionDuplicatePauseMs })
      ).toBe('hard-stop');
      expect(resolveMediaSessionPauseAction({ ...tesla, msSinceLastMediaSessionPause: 400 })).toBe('hard-stop');
      expect(
        resolveMediaSessionPauseAction({ ...tesla, msSinceLastMediaSessionPause: mediaSessionDoubleTapStopMs - 1 })
      ).toBe('hard-stop');
    });

    test('resumes on a later single tap outside the window', () => {
      expect(
        resolveMediaSessionPauseAction({ ...tesla, msSinceLastMediaSessionPause: mediaSessionDoubleTapStopMs })
      ).toBe('resume');
      expect(resolveMediaSessionPauseAction({ ...tesla, msSinceLastMediaSessionPause: 5000 })).toBe('resume');
    });

    test('a first tap while playing still pauses at once', () => {
      expect(
        resolveMediaSessionPauseAction({
          ...tesla,
          isManualPause: false,
          isMediaSessionManualPause: false,
          msSinceLastMediaSessionPause: Infinity,
        })
      ).toBe('pause');
    });

    test('never hard-stops after an in-app pause or inside the play-intent guard', () => {
      expect(
        resolveMediaSessionPauseAction({
          ...tesla,
          isMediaSessionManualPause: false,
          msSinceLastMediaSessionPause: 400,
        })
      ).toBe('ignore-in-app-pause');
      expect(
        resolveMediaSessionPauseAction({ ...tesla, sincePlayIntentMs: 300, msSinceLastMediaSessionPause: 400 })
      ).toBe('ignore-play-intent');
    });

    test('suppresses taps during exit lock and resumes on a single tap once it expires', () => {
      const hardStoppedInput = {
        ...tesla,
        isMediaSessionManualPause: false,
        msSinceLastMediaSessionPause: Infinity,
        isHardStopped: true,
        allowResumeAfterExitLock: true,
      };
      expect(
        resolveMediaSessionPauseAction({
          ...hardStoppedInput,
          exitLockRemainingMs: 90_000,
          msSincePause: 30_000,
        })
      ).toBe('ignore-exit-lock');

      // Duplicate tap guard even if exit timer is 0
      expect(
        resolveMediaSessionPauseAction({
          ...hardStoppedInput,
          exitLockRemainingMs: 0,
          msSincePause: 250,
        })
      ).toBe('ignore-duplicate');

      // Once timer expired, a single tap resumes
      expect(
        resolveMediaSessionPauseAction({
          ...hardStoppedInput,
          exitLockRemainingMs: 0,
          msSincePause: 125_000,
        })
      ).toBe('resume-from-exit');

      // Strict mode ignores taps even after expiry
      expect(
        resolveMediaSessionPauseAction({
          ...hardStoppedInput,
          allowResumeAfterExitLock: false,
          exitLockRemainingMs: 0,
          msSincePause: 125_000,
        })
      ).toBe('ignore-in-app-pause');
    });
  });

  test('the double-tap window sits between the duplicate guard and the old debounce scale', () => {
    expect(mediaSessionDuplicatePauseMs).toBeLessThan(mediaSessionDoubleTapStopMs);
    expect(mediaSessionDoubleTapStopMs).toBeGreaterThanOrEqual(mediaSessionPauseToggleDebounceMs);
  });

  test('noteMediaSessionPause marks origin and can be cleared', () => {
    expect(isMediaSessionManualPause()).toBe(false);
    expect(msSinceLastMediaSessionPause()).toBe(Infinity);
    noteMediaSessionPause(Date.now() - 50);
    expect(isMediaSessionManualPause()).toBe(true);
    expect(msSinceLastMediaSessionPause()).toBeGreaterThanOrEqual(50);
    expect(msSinceLastMediaSessionPause()).toBeLessThan(600);
    clearMediaSessionPauseOrigin();
    expect(isMediaSessionManualPause()).toBe(false);
    expect(msSinceLastMediaSessionPause()).toBe(Infinity);
  });
});
