// Tests generated using AI

import {
  clearPauseLock,
  engagePauseLock,
  exitLockRemainingMs,
  getPauseLockState,
  getPauseSource,
  hydratePauseLock,
  isExitLockActive,
  isSeekBlockedByPauseLock,
  isUserPaused,
  logSuppressedPhantomPlay,
  msSinceUserPause,
  resetPauseLockMemory,
  resolveMediaSessionPlayAction,
} from './pauseLock';
import { defaultMediaSessionPausePolicy, mediaSessionPausePolicy } from './mediaSessionPausePolicy';

const STORAGE_KEY = 'chromatix_pause_lock_v1';

describe('Testing "pauseLock" module', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-03T12:00:00Z'));
    localStorage.removeItem(STORAGE_KEY);
    resetPauseLockMemory();
    Object.assign(mediaSessionPausePolicy, defaultMediaSessionPausePolicy);
  });

  afterEach(() => {
    localStorage.removeItem(STORAGE_KEY);
    resetPauseLockMemory();
    Object.assign(mediaSessionPausePolicy, defaultMediaSessionPausePolicy);
    vi.useRealTimers();
  });

  test('engages, persists and hydrates user / external / exit pause locks across reload', () => {
    expect(isUserPaused()).toBe(false);
    expect(getPauseSource()).toBeNull();
    expect(msSinceUserPause()).toBe(Infinity);

    engagePauseLock('external');
    expect(isUserPaused()).toBe(true);
    expect(getPauseSource()).toBe('external');
    expect(localStorage.getItem(STORAGE_KEY)).toContain('"source":"external"');

    // Simulate reload: clear memory, hydrate from localStorage
    vi.advanceTimersByTime(15_000);
    resetPauseLockMemory();
    expect(isUserPaused()).toBe(false);

    const hydrated = hydratePauseLock();
    expect(hydrated.userPaused).toBe(true);
    expect(hydrated.source).toBe('external');
    expect(msSinceUserPause()).toBe(15_000);
  });

  test('does not downgrade an active pause to init or an exit lock to user', () => {
    engagePauseLock('user');
    engagePauseLock('init');
    expect(getPauseSource()).toBe('user');
    engagePauseLock('lifecycle');
    expect(getPauseSource()).toBe('user');

    engagePauseLock('exit');
    expect(getPauseSource()).toBe('exit');
    expect(isExitLockActive()).toBe(true);
    expect(exitLockRemainingMs()).toBe(2 * 60_000);

    // Stronger exit lock cannot be downgraded by user or init
    engagePauseLock('user');
    engagePauseLock('init');
    expect(getPauseSource()).toBe('exit');
    expect(isExitLockActive()).toBe(true);
  });

  test('timed exit lock expires after configured minutes and survives reload while active', () => {
    engagePauseLock('exit');
    expect(isExitLockActive()).toBe(true);
    expect(exitLockRemainingMs()).toBe(120_000);

    vi.advanceTimersByTime(45_000);
    resetPauseLockMemory();
    hydratePauseLock();

    expect(isUserPaused()).toBe(true);
    expect(getPauseSource()).toBe('exit');
    expect(exitLockRemainingMs()).toBe(75_000);

    vi.advanceTimersByTime(75_000);
    expect(isExitLockActive()).toBe(false);
    expect(exitLockRemainingMs()).toBe(0);
    // Still paused until explicit resume
    expect(isUserPaused()).toBe(true);
    expect(getPauseSource()).toBe('exit');
  });

  test('clearPauseLock resets memory and removes localStorage entry', () => {
    engagePauseLock('exit');
    expect(localStorage.getItem(STORAGE_KEY)).not.toBeNull();

    clearPauseLock('user-play');
    expect(isUserPaused()).toBe(false);
    expect(getPauseSource()).toBeNull();
    expect(exitLockRemainingMs()).toBe(0);
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
    expect(getPauseLockState()).toEqual({
      userPaused: false,
      source: null,
      pausedAt: 0,
      exitLockUntil: 0,
    });
  });

  test('resolveMediaSessionPlayAction suppresses phantom play while paused and allows single-tap resume after exit lock', () => {
    // Pause lock disabled -> always allow
    expect(
      resolveMediaSessionPlayAction({
        pauseLockEnabled: false,
        isUserPaused: true,
        pauseSource: 'user',
        isHardStopped: false,
        sincePauseMs: 5000,
        exitLockRemainingMs: 0,
        allowResumeAfterExitLock: true,
      })
    ).toBe('allow');

    // Normal pause (UI, media-session, external, init) -> always suppress unsolicited ms-play
    for (const source of ['user', 'media-session', 'external', 'init'] as const) {
      expect(
        resolveMediaSessionPlayAction({
          pauseLockEnabled: true,
          isUserPaused: true,
          pauseSource: source,
          isHardStopped: false,
          sincePauseMs: 60_000,
          exitLockRemainingMs: 0,
          allowResumeAfterExitLock: true,
        })
      ).toBe('suppress-pause-lock');
    }

    // Exit signal while timed lock is active -> suppress
    expect(
      resolveMediaSessionPlayAction({
        pauseLockEnabled: true,
        isUserPaused: true,
        pauseSource: 'exit',
        isHardStopped: true,
        sincePauseMs: 30_000,
        exitLockRemainingMs: 90_000,
        allowResumeAfterExitLock: true,
      })
    ).toBe('suppress-exit-lock');

    // Exit signal with 0-min lock still ignores immediate duplicate within the exit duplicate guard
    expect(
      resolveMediaSessionPlayAction({
        pauseLockEnabled: true,
        isUserPaused: true,
        pauseSource: 'exit',
        isHardStopped: true,
        sincePauseMs: 300,
        exitLockRemainingMs: 0,
        allowResumeAfterExitLock: true,
      })
    ).toBe('suppress-exit-lock');

    // Exit signal after timed lock expires -> allow single-tap resume
    expect(
      resolveMediaSessionPlayAction({
        pauseLockEnabled: true,
        isUserPaused: true,
        pauseSource: 'exit',
        isHardStopped: true,
        sincePauseMs: 125_000,
        exitLockRemainingMs: 0,
        allowResumeAfterExitLock: true,
      })
    ).toBe('allow-exit-tap-resume');

    // Strict mode -> keep suppressing even after exit lock expires
    expect(
      resolveMediaSessionPlayAction({
        pauseLockEnabled: true,
        isUserPaused: true,
        pauseSource: 'exit',
        isHardStopped: true,
        sincePauseMs: 125_000,
        exitLockRemainingMs: 0,
        allowResumeAfterExitLock: false,
      })
    ).toBe('suppress-pause-lock');
  });

  test('interruption source is non-locking, never downgrades user/media-session/exit, and allows seek & MS play', () => {
    engagePauseLock('interruption');
    expect(isUserPaused()).toBe(true);
    expect(getPauseSource()).toBe('interruption');
    expect(
      isSeekBlockedByPauseLock({
        pauseLockEnabled: true,
        isUserPaused: true,
        pauseSource: 'interruption',
        isHardStopped: false,
      })
    ).toBe(false);
    expect(
      resolveMediaSessionPlayAction({
        pauseLockEnabled: true,
        isUserPaused: true,
        pauseSource: 'interruption',
        isHardStopped: false,
        sincePauseMs: 500,
        exitLockRemainingMs: 0,
        allowResumeAfterExitLock: true,
      })
    ).toBe('allow');

    // Stronger sources overwrite interruption at any time
    engagePauseLock('user');
    expect(getPauseSource()).toBe('user');
    // Interruption never downgrades user, media-session, external, or exit
    engagePauseLock('interruption');
    expect(getPauseSource()).toBe('user');

    engagePauseLock('media-session');
    engagePauseLock('interruption');
    expect(getPauseSource()).toBe('media-session');

    engagePauseLock('exit');
    engagePauseLock('interruption');
    expect(getPauseSource()).toBe('exit');
  });

  test('priority hierarchy: lifecycle upgrades interruption, and lifecycle never downgrades to interruption or init', () => {
    engagePauseLock('interruption');
    expect(getPauseSource()).toBe('interruption');

    // Hiding/locking upgrades an interruption pause to lifecycle
    engagePauseLock('lifecycle');
    expect(getPauseSource()).toBe('lifecycle');

    // Lifecycle never downgrades to interruption or init
    engagePauseLock('interruption');
    expect(getPauseSource()).toBe('lifecycle');
    engagePauseLock('init');
    expect(getPauseSource()).toBe('lifecycle');

    // Manual/exit pauses still upgrade lifecycle
    engagePauseLock('media-session');
    expect(getPauseSource()).toBe('media-session');
    engagePauseLock('lifecycle');
    expect(getPauseSource()).toBe('media-session');
  });

  test('logSuppressedPhantomPlay does not throw when paused or idle', () => {
    expect(() => logSuppressedPhantomPlay('ms-play')).not.toThrow();
    engagePauseLock('exit');
    expect(() => logSuppressedPhantomPlay('audio-play', 'pos=12.0s')).not.toThrow();
  });
});
