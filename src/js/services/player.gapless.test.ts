// Tests generated using AI

import {
  armNearEndMonitor,
  armPromotionFallback,
  cancelGaplessHandoff,
  completeGaplessTransition,
  disarmNearEndMonitor,
  GAPLESS_LEAD_LOCAL_LOSSLESS_HIDDEN_SEC,
  GAPLESS_LEAD_LOCAL_LOSSLESS_VISIBLE_SEC,
  GAPLESS_LEAD_LOCAL_LOSSY_HIDDEN_SEC,
  GAPLESS_LEAD_LOCAL_LOSSY_VISIBLE_SEC,
  GAPLESS_LEAD_LOSSLESS_HIDDEN_SEC,
  GAPLESS_LEAD_LOSSLESS_VISIBLE_SEC,
  GAPLESS_LEAD_LOSSY_HIDDEN_SEC,
  GAPLESS_LEAD_LOSSY_VISIBLE_SEC,
  GAPLESS_NEAR_END_WATCH_SEC,
  GAPLESS_PRECISION_POLL_HIDDEN_MS,
  GAPLESS_PRECISION_POLL_VISIBLE_MS,
  GAPLESS_PROMOTION_FALLBACK_GRACE_MS,
  GAPLESS_SHORT_TRACK_SEC,
  GAPLESS_STANDBY_PRIME_LOCAL_SEC,
  GAPLESS_STANDBY_PRIME_REMOTE_SEC,
  getGaplessLeadSec,
  getGaplessSnapshot,
  getPrestartedInfo,
  isGaplessEnabled,
  isGaplessPrestarted,
  isGaplessPrestartedFor,
  isLosslessFormat,
  isNearEndMonitoring,
  isPromotionFallbackDue,
  isReadyToPrestart,
  isShortTrackDuration,
  markGaplessPrestarted,
  resetGaplessForTest,
  setGaplessEnabled,
  shouldPrimeStandby,
  shouldWatchNearEnd,
} from './player.gapless';

describe('Testing "player.gapless" Dual-Audio gapless timing controller', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-26T10:00:00Z'));
    resetGaplessForTest();
  });

  afterEach(() => {
    resetGaplessForTest();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test('Detects lossless vs lossy audio formats from codec metadata, MIME type, or URL extension', () => {
    // Explicit codec takes precedence even on extensionless Plex/Jellyfin stream URLs
    expect(isLosslessFormat({ codec: 'flac', src: 'https://music.example.invalid/library/parts/123/file' })).toBe(true);
    expect(isLosslessFormat({ codec: 'ALAC', src: 'https://music.example.invalid/stream/1' })).toBe(true);
    expect(isLosslessFormat({ codec: 'pcm_s24le' })).toBe(true);
    expect(isLosslessFormat({ codec: 'mp3', src: 'https://music.example.invalid/track.flac' })).toBe(false);
    expect(isLosslessFormat({ codec: 'aac' })).toBe(false);
    expect(isLosslessFormat({ codec: 'opus' })).toBe(false);

    // MIME contentType fallback (e.g. from trackPrebuffer entry)
    expect(isLosslessFormat({ contentType: 'audio/flac; codecs=flac' })).toBe(true);
    expect(isLosslessFormat({ contentType: 'audio/wav' })).toBe(true);
    expect(isLosslessFormat({ contentType: 'audio/mpeg' })).toBe(false);
    expect(isLosslessFormat({ contentType: 'audio/ogg' })).toBe(false);

    // URL extension fallback
    expect(isLosslessFormat({ src: 'https://music.example.invalid/album/01.flac?token=abc' })).toBe(true);
    expect(isLosslessFormat({ src: 'https://music.example.invalid/album/01.wav' })).toBe(true);
    expect(isLosslessFormat({ src: 'https://music.example.invalid/album/01.mp3' })).toBe(false);
    expect(isLosslessFormat({ src: 'https://music.example.invalid/stream/unknown' })).toBe(false);
  });

  test('Computes codec-, source- and visibility-aware pre-start lead times (local Blob vs remote fallback)', () => {
    // Pre-buffered local RAM Blob (`local=1`): tight leads because primed <audio> starts in ~0-1ms
    expect(GAPLESS_LEAD_LOCAL_LOSSLESS_VISIBLE_SEC).toBe(0.015);
    expect(GAPLESS_LEAD_LOCAL_LOSSLESS_HIDDEN_SEC).toBe(0.04);
    expect(GAPLESS_LEAD_LOCAL_LOSSY_VISIBLE_SEC).toBe(0.045);
    expect(GAPLESS_LEAD_LOCAL_LOSSY_HIDDEN_SEC).toBe(0.08);
    expect(getGaplessLeadSec({ codec: 'flac', hidden: false, isLocalBlob: true })).toBe(
      GAPLESS_LEAD_LOCAL_LOSSLESS_VISIBLE_SEC
    );
    expect(getGaplessLeadSec({ codec: 'wav', hidden: false, isLocalBlob: true })).toBe(
      GAPLESS_LEAD_LOCAL_LOSSLESS_VISIBLE_SEC
    );
    expect(getGaplessLeadSec({ codec: 'alac', hidden: true, isLocalBlob: true })).toBe(
      GAPLESS_LEAD_LOCAL_LOSSLESS_HIDDEN_SEC
    );
    expect(getGaplessLeadSec({ codec: 'pcm_s16le', hidden: true, isLocalBlob: true })).toBe(
      GAPLESS_LEAD_LOCAL_LOSSLESS_HIDDEN_SEC
    );
    expect(getGaplessLeadSec({ codec: 'mp3', hidden: false, isLocalBlob: true })).toBe(
      GAPLESS_LEAD_LOCAL_LOSSY_VISIBLE_SEC
    );
    expect(getGaplessLeadSec({ codec: 'opus', hidden: false, isLocalBlob: true })).toBe(
      GAPLESS_LEAD_LOCAL_LOSSY_VISIBLE_SEC
    );
    expect(getGaplessLeadSec({ codec: 'aac', hidden: true, isLocalBlob: true })).toBe(
      GAPLESS_LEAD_LOCAL_LOSSY_HIDDEN_SEC
    );
    expect(getGaplessLeadSec({ codec: 'ogg', hidden: true, isLocalBlob: true })).toBe(
      GAPLESS_LEAD_LOCAL_LOSSY_HIDDEN_SEC
    );

    // Remote-stream fallback (`local=0` or omitted): wider leads remain unchanged
    expect(GAPLESS_LEAD_LOSSLESS_VISIBLE_SEC).toBe(0.065);
    expect(GAPLESS_LEAD_LOSSLESS_HIDDEN_SEC).toBe(0.12);
    expect(GAPLESS_LEAD_LOSSY_VISIBLE_SEC).toBe(0.116);
    expect(GAPLESS_LEAD_LOSSY_HIDDEN_SEC).toBe(0.165);
    expect(getGaplessLeadSec({ codec: 'flac', hidden: false, isLocalBlob: false })).toBe(
      GAPLESS_LEAD_LOSSLESS_VISIBLE_SEC
    );
    expect(getGaplessLeadSec({ codec: 'flac', hidden: false })).toBe(GAPLESS_LEAD_LOSSLESS_VISIBLE_SEC);
    expect(getGaplessLeadSec({ codec: 'mp3', hidden: false, isLocalBlob: false })).toBe(GAPLESS_LEAD_LOSSY_VISIBLE_SEC);
    expect(getGaplessLeadSec({ codec: 'flac', hidden: true, isLocalBlob: false })).toBe(
      GAPLESS_LEAD_LOSSLESS_HIDDEN_SEC
    );
    expect(getGaplessLeadSec({ codec: 'aac', hidden: true, isLocalBlob: false })).toBe(GAPLESS_LEAD_LOSSY_HIDDEN_SEC);

    // Local Blob leads are strictly tighter than remote fallback leads, and hidden > visible
    expect(GAPLESS_LEAD_LOCAL_LOSSLESS_VISIBLE_SEC).toBeLessThan(GAPLESS_LEAD_LOSSLESS_VISIBLE_SEC);
    expect(GAPLESS_LEAD_LOCAL_LOSSY_VISIBLE_SEC).toBeLessThan(GAPLESS_LEAD_LOSSY_VISIBLE_SEC);
    expect(GAPLESS_LEAD_LOCAL_LOSSLESS_HIDDEN_SEC).toBeLessThan(GAPLESS_LEAD_LOSSLESS_HIDDEN_SEC);
    expect(GAPLESS_LEAD_LOCAL_LOSSY_HIDDEN_SEC).toBeLessThan(GAPLESS_LEAD_LOSSY_HIDDEN_SEC);
    expect(GAPLESS_LEAD_LOCAL_LOSSLESS_HIDDEN_SEC).toBeGreaterThan(GAPLESS_LEAD_LOCAL_LOSSLESS_VISIBLE_SEC);
    expect(GAPLESS_LEAD_LOCAL_LOSSY_HIDDEN_SEC).toBeGreaterThan(GAPLESS_LEAD_LOCAL_LOSSY_VISIBLE_SEC);
    expect(GAPLESS_LEAD_LOSSLESS_HIDDEN_SEC).toBeGreaterThan(GAPLESS_LEAD_LOSSLESS_VISIBLE_SEC);
    expect(GAPLESS_LEAD_LOSSY_HIDDEN_SEC).toBeGreaterThan(GAPLESS_LEAD_LOSSY_VISIBLE_SEC);
    expect(GAPLESS_LEAD_LOSSY_HIDDEN_SEC).toBeLessThan(0.25);
  });

  test('Evaluates two-stage standby priming and near-end monitoring windows accurately', () => {
    // Short tracks (<= 15s) prime immediately
    expect(isShortTrackDuration(GAPLESS_SHORT_TRACK_SEC)).toBe(true);
    expect(isShortTrackDuration(GAPLESS_SHORT_TRACK_SEC + 1)).toBe(false);
    expect(shouldPrimeStandby(12, 12, { isLocalBlob: true })).toBe(true);

    // Normal tracks defer standby decoding mid-song, priming in the last 10s (local) / 15s (remote)
    expect(shouldPrimeStandby(60, 240, { isLocalBlob: true })).toBe(false);
    expect(shouldPrimeStandby(GAPLESS_STANDBY_PRIME_LOCAL_SEC, 240, { isLocalBlob: true })).toBe(true);
    expect(shouldPrimeStandby(12, 240, { isLocalBlob: true })).toBe(false);
    expect(shouldPrimeStandby(GAPLESS_STANDBY_PRIME_REMOTE_SEC, 240, { isLocalBlob: false })).toBe(true);

    // High-precision monitoring only activates in the final 2.0s (or very short tracks)
    expect(shouldWatchNearEnd(5.0, 240)).toBe(false);
    expect(shouldWatchNearEnd(GAPLESS_NEAR_END_WATCH_SEC, 240)).toBe(true);
    expect(shouldWatchNearEnd(2.2, 2.2)).toBe(true);

    // Pre-start boundary check
    expect(isReadyToPrestart(0.08, 0.065)).toBe(false);
    expect(isReadyToPrestart(0.065, 0.065)).toBe(true);
    expect(isReadyToPrestart(0.0, 0.065)).toBe(true);
    expect(isReadyToPrestart(-0.05, 0.065)).toBe(true);
    expect(isReadyToPrestart(-1.0, 0.065)).toBe(false);
  });

  test('Arms 4ms (visible) / 16ms (hidden) near-end monitor without timer churn on repeated ticks', () => {
    const onCheck = vi.fn();
    const setIntervalSpy = vi.spyOn(window, 'setInterval');
    const setTimeoutSpy = vi.spyOn(window, 'setTimeout');

    // First arm at 1.5s remaining (visible) -> 1 interval (4ms) + 1 exact timeout (1435ms)
    const t0 = Date.now();
    armNearEndMonitor({ remainingSec: 1.5, leadSec: 0.065, hidden: false, onCheck, now: t0 });
    expect(isNearEndMonitoring()).toBe(true);
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);
    expect(setIntervalSpy).toHaveBeenLastCalledWith(onCheck, GAPLESS_PRECISION_POLL_VISIBLE_MS);
    expect(setTimeoutSpy).toHaveBeenCalledTimes(1);

    // Repeated call 100ms later with consistent remaining (1.4s) -> zero new timers!
    armNearEndMonitor({ remainingSec: 1.4, leadSec: 0.065, hidden: false, onCheck, now: t0 + 100 });
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);
    expect(setTimeoutSpy).toHaveBeenCalledTimes(1);

    // Visibility switch to hidden switches interval cadence to 16ms
    armNearEndMonitor({ remainingSec: 1.3, leadSec: 0.12, hidden: true, onCheck, now: t0 + 200 });
    expect(setIntervalSpy).toHaveBeenCalledTimes(2);
    expect(setIntervalSpy).toHaveBeenLastCalledWith(onCheck, GAPLESS_PRECISION_POLL_HIDDEN_MS);

    // Ticks fire on the precision cadence until disarmed
    vi.advanceTimersByTime(32);
    expect(onCheck.mock.calls.length).toBeGreaterThanOrEqual(2);

    disarmNearEndMonitor();
    expect(isNearEndMonitoring()).toBe(false);
    const countAfterDisarm = onCheck.mock.calls.length;
    vi.advanceTimersByTime(500);
    expect(onCheck.mock.calls.length).toBe(countAfterDisarm);
  });

  test('Tracks pre-started handoff, promotion fallback deadline, completion telemetry, and cancellation', () => {
    const src2 = 'https://music.example.invalid/track2.flac';
    const onCheck = vi.fn();
    armNearEndMonitor({ remainingSec: 0.5, leadSec: 0.065, hidden: false, onCheck });
    expect(isNearEndMonitoring()).toBe(true);

    // Marking pre-started disarms the 4ms monitor immediately
    const startNow = Date.now();
    markGaplessPrestarted({
      remoteSrc: src2,
      remainingSec: 0.015,
      leadSec: 0.015,
      codec: 'flac',
      isLocalBlob: true,
      now: startNow,
    });
    expect(isNearEndMonitoring()).toBe(false);
    expect(isGaplessPrestarted()).toBe(true);
    expect(isGaplessPrestartedFor(src2)).toBe(true);
    expect(getPrestartedInfo()?.leadMs).toBe(15);
    expect(getPrestartedInfo()?.isLocalBlob).toBe(true);

    // Fallback deadline fires only after expectedEndWallMs + GAPLESS_PROMOTION_FALLBACK_GRACE_MS
    expect(isPromotionFallbackDue(startNow + 15)).toBe(false);
    expect(isPromotionFallbackDue(startNow + 15 + GAPLESS_PROMOTION_FALLBACK_GRACE_MS)).toBe(true);

    const onFallback = vi.fn();
    armPromotionFallback(15 + GAPLESS_PROMOTION_FALLBACK_GRACE_MS, onFallback);

    // Natural `ended` arrives 15ms later -> completes transition and cancels fallback timer
    const delta = completeGaplessTransition(startNow + 15);
    expect(delta).toBe(0);
    expect(isGaplessPrestarted()).toBe(false);
    vi.advanceTimersByTime(500);
    expect(onFallback).not.toHaveBeenCalled();

    const snap = getGaplessSnapshot({ activeSrc: src2, standbyReadySrc: null, leadMs: 15 });
    expect(snap.mode).toBe('dual-audio');
    expect(snap.transitionsCount).toBe(1);
    expect(snap.lastTransitionGapMs).toBe(0);
    expect(snap.activeSrc).toBe(src2);
    expect(snap.leadMs).toBe(15);

    // Disabling gapless cancels any in-progress prestart and fallback timer
    markGaplessPrestarted({ remoteSrc: src2, remainingSec: 0.1, leadSec: 0.065 });
    armPromotionFallback(200, onFallback);
    setGaplessEnabled(false);
    expect(isGaplessEnabled()).toBe(false);
    expect(isGaplessPrestarted()).toBe(false);
    vi.advanceTimersByTime(500);
    expect(onFallback).not.toHaveBeenCalled();

    // Re-enabling and cancelling explicitly clears state cleanly
    setGaplessEnabled(true);
    markGaplessPrestarted({ remoteSrc: src2, remainingSec: 0.1, leadSec: 0.065 });
    cancelGaplessHandoff('seek');
    expect(isGaplessPrestarted()).toBe(false);
  });
});
