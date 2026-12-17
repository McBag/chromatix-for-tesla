// Tests generated using AI

import {
  bufferingStallMsHidden,
  bufferingStallMsVisible,
  evaluateWatchdog,
  getWatchdogState,
  isWatchdogProgressFrozen,
  isWatchdogRecovering,
  maxWatchdogRecoveries,
  noteWatchdogBufferingEvent,
  noteWatchdogPlaybackStart,
  noteWatchdogProgressSample,
  noteWatchdogSeek,
  resetWatchdog,
  seekingStallMs,
  silentStallMsHidden,
  silentStallMsVisible,
  startupStallMsVisible,
  watchdogBackoffMs,
  type WatchdogSample,
} from './playbackWatchdog';

const baseSample = (overrides: Partial<WatchdogSample> = {}): WatchdogSample => ({
  engine: 'native',
  hasSource: true,
  isUserPaused: false,
  isHardStopped: false,
  isAtTrackEnd: false,
  isNetworkStallActive: false,
  isOffline: false,
  paused: false,
  ended: false,
  seeking: false,
  readyState: 4,
  currentTimeSec: 75,
  savedPositionSec: 75,
  hidden: false,
  now: 100_000,
  ...overrides,
});

describe('Testing "playbackWatchdog" module', () => {
  beforeEach(() => {
    resetWatchdog();
  });

  test('normal advancing playback never triggers recovery', () => {
    noteWatchdogPlaybackStart(0, { now: 1_000 });
    for (let sec = 1; sec <= 30; sec++) {
      const action = evaluateWatchdog(
        baseSample({ currentTimeSec: sec, savedPositionSec: sec, now: 1_000 + sec * 1_000 })
      );
      expect(action.type).toBe('none');
    }
    expect(isWatchdogRecovering()).toBe(false);
  });

  test('brief buffering hiccup below threshold does not disturb playback', () => {
    noteWatchdogPlaybackStart(0, { now: 1_000 });
    evaluateWatchdog(baseSample({ currentTimeSec: 40, savedPositionSec: 40, now: 41_000 }));
    noteWatchdogBufferingEvent('waiting', 40, 41_500);

    // Stuck for 4 s (< 6 s visible buffering threshold)
    expect(
      evaluateWatchdog(baseSample({ currentTimeSec: 40, savedPositionSec: 40, readyState: 2, now: 45_000 })).type
    ).toBe('none');

    // Resumes on its own
    expect(
      evaluateWatchdog(baseSample({ currentTimeSec: 40.5, savedPositionSec: 40.5, readyState: 4, now: 45_500 })).type
    ).toBe('none');
    expect(isWatchdogRecovering()).toBe(false);
  });

  test('silent mid-song hang escalates soft -> reload -> backoff -> circuit breaker give-up', () => {
    noteWatchdogPlaybackStart(0, { now: 0 });
    // Playback moves to 75 s, then freezes silently (readyState=4, !paused, online)
    evaluateWatchdog(baseSample({ currentTimeSec: 75, savedPositionSec: 75, now: 75_000 }));

    // Before silent threshold: nothing
    expect(evaluateWatchdog(baseSample({ now: 75_000 + silentStallMsVisible - 100 })).type).toBe('none');

    // At silent threshold: attempt #1 is a conservative soft nudge
    const a1 = evaluateWatchdog(baseSample({ now: 75_000 + silentStallMsVisible }));
    expect(a1).toMatchObject({ type: 'soft', attempt: 1, positionSec: 75, reason: 'silent' });
    expect(isWatchdogRecovering()).toBe(true);

    // During cooldown: no spam/storm
    const t1 = 75_000 + silentStallMsVisible;
    expect(evaluateWatchdog(baseSample({ now: t1 + 1_000 })).type).toBe('none');
    expect(evaluateWatchdog(baseSample({ now: t1 + watchdogBackoffMs[0] - 1 })).type).toBe('none');

    // Attempt #2..#5 escalate to reload with growing backoff
    let now = t1 + watchdogBackoffMs[0];
    for (let attempt = 2; attempt <= maxWatchdogRecoveries; attempt++) {
      const action = evaluateWatchdog(baseSample({ now }));
      expect(action).toMatchObject({ type: 'reload', attempt, positionSec: 75, reason: 'silent' });

      // Simulating a forceReload keeps the attempt counter intact
      noteWatchdogPlaybackStart(75, { isRecoveryReload: true, now });
      expect(getWatchdogState().attempts).toBe(attempt);

      // Even if a failed reload resets currentTime to 0, watchdog stays in recovery at 75 s
      expect(evaluateWatchdog(baseSample({ currentTimeSec: 0, savedPositionSec: 75, now: now + 500 })).type).toBe(
        'none'
      );

      now += watchdogBackoffMs[Math.min(attempt - 1, watchdogBackoffMs.length - 1)];
    }

    // After maxWatchdogRecoveries cooldown expires: give up cleanly (no infinite loop)
    const giveUp = evaluateWatchdog(baseSample({ now }));
    expect(giveUp).toMatchObject({ type: 'give-up', attempts: maxWatchdogRecoveries, positionSec: 75 });
    expect(isWatchdogRecovering()).toBe(false);
  });

  test('hidden tabs use wider silent and buffering thresholds', () => {
    noteWatchdogPlaybackStart(0, { now: 0 });
    evaluateWatchdog(baseSample({ currentTimeSec: 50, savedPositionSec: 50, hidden: true, now: 50_000 }));

    // Silent hidden: 8 s is not enough, 10 s triggers
    expect(
      evaluateWatchdog(
        baseSample({ currentTimeSec: 50, savedPositionSec: 50, hidden: true, now: 50_000 + silentStallMsVisible })
      ).type
    ).toBe('none');
    expect(
      evaluateWatchdog(
        baseSample({ currentTimeSec: 50, savedPositionSec: 50, hidden: true, now: 50_000 + silentStallMsHidden })
      ).type
    ).toBe('soft');

    // Buffering hidden: 6 s is not enough, 8 s triggers
    resetWatchdog();
    noteWatchdogPlaybackStart(0, { now: 0 });
    evaluateWatchdog(baseSample({ currentTimeSec: 50, savedPositionSec: 50, hidden: true, now: 50_000 }));
    noteWatchdogBufferingEvent('stalled', 50, 50_500);

    expect(
      evaluateWatchdog(
        baseSample({
          currentTimeSec: 50,
          savedPositionSec: 50,
          readyState: 2,
          hidden: true,
          now: 50_000 + bufferingStallMsVisible,
        })
      ).type
    ).toBe('none');
    expect(
      evaluateWatchdog(
        baseSample({
          currentTimeSec: 50,
          savedPositionSec: 50,
          readyState: 2,
          hidden: true,
          now: 50_000 + bufferingStallMsHidden,
        })
      )
    ).toMatchObject({ type: 'soft', reason: 'buffering' });
  });

  test('repeated waiting/stalled events never starve or reset the stall clock', () => {
    noteWatchdogPlaybackStart(0, { now: 0 });
    evaluateWatchdog(baseSample({ currentTimeSec: 60, savedPositionSec: 60, now: 60_000 }));

    // Fire waiting/stalled every 1 s — must NOT push back detection
    for (let s = 1; s < 6; s++) {
      noteWatchdogBufferingEvent(s % 2 === 0 ? 'stalled' : 'waiting', 60, 60_000 + s * 1_000);
      expect(
        evaluateWatchdog(
          baseSample({ currentTimeSec: 60, savedPositionSec: 60, readyState: 2, now: 60_000 + s * 1_000 })
        ).type
      ).toBe('none');
    }

    const action = evaluateWatchdog(
      baseSample({ currentTimeSec: 60, savedPositionSec: 60, readyState: 2, now: 60_000 + bufferingStallMsVisible })
    );
    expect(action).toMatchObject({ type: 'soft', attempt: 1, reason: 'buffering', positionSec: 60 });
  });

  test('recovery only resets after genuine forward currentTime advancement (>= 0.5 s)', () => {
    noteWatchdogPlaybackStart(0, { now: 0 });
    evaluateWatchdog(baseSample({ currentTimeSec: 80, savedPositionSec: 80, now: 80_000 }));

    const t1 = 80_000 + silentStallMsVisible;
    expect(evaluateWatchdog(baseSample({ currentTimeSec: 80, savedPositionSec: 80, now: t1 })).type).toBe('soft');
    expect(isWatchdogRecovering()).toBe(true);

    // Tiny 0.2 s jitter is NOT enough to confirm recovery
    expect(evaluateWatchdog(baseSample({ currentTimeSec: 80.2, savedPositionSec: 80.2, now: t1 + 1_000 })).type).toBe(
      'none'
    );
    expect(isWatchdogRecovering()).toBe(true);

    // Real advancement to 80.6 s confirms recovery and resets attempt count
    expect(evaluateWatchdog(baseSample({ currentTimeSec: 80.6, savedPositionSec: 80.6, now: t1 + 2_000 })).type).toBe(
      'none'
    );
    expect(isWatchdogRecovering()).toBe(false);
    expect(getWatchdogState().attempts).toBe(0);
  });

  test('startup hang gets full startup grace and skips straight to reload when readyState is 0', () => {
    noteWatchdogPlaybackStart(0, { now: 10_000 });

    // At 6 s (buffering threshold), still inside 10 s startup grace
    expect(
      evaluateWatchdog(
        baseSample({ currentTimeSec: 0, savedPositionSec: 0, readyState: 0, now: 10_000 + bufferingStallMsVisible })
      ).type
    ).toBe('none');

    // At 10 s startup threshold with readyState=0 -> direct reload
    const action = evaluateWatchdog(
      baseSample({ currentTimeSec: 0, savedPositionSec: 0, readyState: 0, now: 10_000 + startupStallMsVisible })
    );
    expect(action).toMatchObject({ type: 'reload', attempt: 1, reason: 'startup', positionSec: 0 });
  });

  test('stuck seeking triggers recovery after seekingStallMs', () => {
    noteWatchdogPlaybackStart(0, { now: 0 });
    evaluateWatchdog(baseSample({ currentTimeSec: 30, savedPositionSec: 30, now: 30_000 }));
    noteWatchdogSeek(90, 31_000);

    expect(
      evaluateWatchdog(
        baseSample({ currentTimeSec: 90, savedPositionSec: 90, seeking: true, now: 31_000 + seekingStallMs - 500 })
      ).type
    ).toBe('none');

    const action = evaluateWatchdog(
      baseSample({ currentTimeSec: 90, savedPositionSec: 90, seeking: true, now: 31_000 + seekingStallMs })
    );
    expect(action).toMatchObject({ type: 'soft', attempt: 1, reason: 'seeking', positionSec: 90 });
  });

  test('NEVER acts when manually paused or hard-stopped, and cancels active recovery immediately', () => {
    noteWatchdogPlaybackStart(0, { now: 0 });
    evaluateWatchdog(baseSample({ currentTimeSec: 40, savedPositionSec: 40, now: 40_000 }));

    // Manual pause prevents detection even after minutes
    expect(
      evaluateWatchdog(
        baseSample({ currentTimeSec: 40, savedPositionSec: 40, isUserPaused: true, paused: true, now: 500_000 })
      ).type
    ).toBe('none');
    expect(isWatchdogRecovering()).toBe(false);

    // Start recovery while playing, then user pauses -> immediately cancelled
    const t1 = 40_000 + silentStallMsVisible;
    expect(evaluateWatchdog(baseSample({ currentTimeSec: 40, savedPositionSec: 40, now: t1 })).type).toBe('soft');
    expect(isWatchdogRecovering()).toBe(true);

    expect(
      evaluateWatchdog(
        baseSample({ currentTimeSec: 40, savedPositionSec: 40, isUserPaused: true, paused: true, now: t1 + 5_000 })
      ).type
    ).toBe('none');
    expect(isWatchdogRecovering()).toBe(false);

    // Hard stop also cancels and blocks recovery
    noteWatchdogPlaybackStart(40, { now: t1 + 10_000 });
    expect(
      evaluateWatchdog(baseSample({ currentTimeSec: 40, savedPositionSec: 40, isHardStopped: true, now: t1 + 50_000 }))
        .type
    ).toBe('none');
  });

  test('hands off to networkStall when browser is offline instead of futile reloads', () => {
    noteWatchdogPlaybackStart(0, { now: 0 });
    evaluateWatchdog(baseSample({ currentTimeSec: 55, savedPositionSec: 55, now: 55_000 }));

    const action = evaluateWatchdog(
      baseSample({ currentTimeSec: 55, savedPositionSec: 55, isOffline: true, now: 55_000 + silentStallMsVisible })
    );
    expect(action).toMatchObject({ type: 'handoff-offline', positionSec: 55 });
    expect(isWatchdogRecovering()).toBe(false);
  });

  test('yields while networkStall is active but keeps progress-frozen tracking accurate', () => {
    noteWatchdogPlaybackStart(0, { now: 0 });
    noteWatchdogProgressSample(50, 'native', 50_000);

    // Frozen for 2 s while networkStall is active -> watchdog yields, frozen flag is true
    expect(
      evaluateWatchdog(
        baseSample({ currentTimeSec: 50, savedPositionSec: 50, isNetworkStallActive: true, now: 52_000 })
      ).type
    ).toBe('none');
    expect(isWatchdogProgressFrozen(52_000, 1_500)).toBe(true);

    // Once audio moves forward again -> frozen flag clears
    noteWatchdogProgressSample(50.5, 'native', 52_500);
    expect(isWatchdogProgressFrozen(52_700, 1_500)).toBe(false);
  });

  test('does not trigger near track end or treat a reset-to-0 collapse as forward progress', () => {
    noteWatchdogPlaybackStart(0, { now: 0 });
    evaluateWatchdog(baseSample({ currentTimeSec: 199, savedPositionSec: 199, now: 199_000 }));

    // Track end: no recovery
    expect(
      evaluateWatchdog(baseSample({ currentTimeSec: 199, savedPositionSec: 199, isAtTrackEnd: true, now: 220_000 }))
        .type
    ).toBe('none');

    // Collapsed currentTime to 0 mid-track must not reset the stall clock
    resetWatchdog();
    noteWatchdogPlaybackStart(0, { now: 0 });
    evaluateWatchdog(baseSample({ currentTimeSec: 70, savedPositionSec: 70, now: 70_000 }));
    evaluateWatchdog(baseSample({ currentTimeSec: 0, savedPositionSec: 70, now: 74_000 }));
    const action = evaluateWatchdog(
      baseSample({ currentTimeSec: 0, savedPositionSec: 70, now: 70_000 + silentStallMsVisible })
    );
    expect(action).toMatchObject({ type: 'soft', positionSec: 70 });
  });
});
