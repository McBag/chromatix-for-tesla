// Tests generated using AI

import * as audioDebug from 'js/debug/audioDebug';
import {
  armNearEndMonitor,
  armPromotionFallback,
  cancelGaplessHandoff,
  completeGaplessPromotion,
  completeGaplessTransition,
  disarmNearEndMonitor,
  GAPLESS_ADAPTIVE_BUCKET_KEYS,
  GAPLESS_ADAPTIVE_BUCKETS,
  GAPLESS_ADAPTIVE_EMA_ALPHA,
  GAPLESS_ADAPTIVE_MAX_STEP_MS,
  GAPLESS_ADAPTIVE_OUTLIER_MAX_MS,
  GAPLESS_ADAPTIVE_PERSIST_DELAY_MS,
  GAPLESS_ADAPTIVE_STORAGE_KEY,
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
  GAPLESS_ZERO_LEAD_TRIGGER_WINDOW_SEC,
  getGaplessDebugState,
  getGaplessLeadBucket,
  getGaplessLeadDetails,
  getGaplessLeadSec,
  getGaplessSnapshot,
  getPrestartedInfo,
  hasPendingGaplessAdaptiveMeasurement,
  hydrateGaplessAdaptiveLead,
  isGaplessEnabled,
  isGaplessPrestarted,
  isGaplessPrestartedFor,
  isLosslessFormat,
  isNearEndMonitoring,
  isPromotionFallbackDue,
  isReadyToPrestart,
  isShortTrackDuration,
  markGaplessPrestarted,
  markGaplessTransitionDirty,
  recordGaplessPrestartPlaying,
  resetGaplessForTest,
  setGaplessEnabled,
  shouldPrimeStandby,
  shouldWatchNearEnd,
  type GaplessLeadBucket,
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

  const runCleanTransition = ({
    bucket = 'local:lossless:visible',
    startupMs,
    overlapMs,
    now,
    codec = 'flac',
    isLocalBlob = true,
    hidden = false,
  }: {
    bucket?: GaplessLeadBucket;
    startupMs: number;
    overlapMs: number;
    now: number;
    codec?: string;
    isLocalBlob?: boolean;
    hidden?: boolean;
  }) => {
    const details = getGaplessLeadDetails({ codec, isLocalBlob, hidden });
    expect(details.bucket).toBe(bucket);
    const handoffId = markGaplessPrestarted({
      remoteSrc: 'https://music.example.invalid/next.flac',
      remainingSec: details.leadSec,
      leadSec: details.leadSec,
      codec,
      isLocalBlob,
      hidden,
      bucket,
      now,
    });
    const playingWallMs = now + startupMs;
    const endedWallMs = playingWallMs + overlapMs;
    if (overlapMs >= 0) {
      recordGaplessPrestartPlaying(playingWallMs, handoffId);
      completeGaplessPromotion({ trigger: 'ended', now: endedWallMs });
    } else {
      // Negative overlap (gap): `ended` fires before `standby` reaches `playing`
      completeGaplessPromotion({ trigger: 'ended', now: endedWallMs });
      recordGaplessPrestartPlaying(playingWallMs, handoffId);
    }
    return getGaplessLeadDetails({ codec, isLocalBlob, hidden });
  };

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

  test('Defines all 8 adaptive calibration buckets with exact defaults, bounds, and target margins', () => {
    expect(GAPLESS_ADAPTIVE_BUCKET_KEYS).toHaveLength(8);
    expect(GAPLESS_ADAPTIVE_EMA_ALPHA).toBe(0.25);
    expect(GAPLESS_ADAPTIVE_MAX_STEP_MS).toBe(10);
    expect(GAPLESS_ADAPTIVE_OUTLIER_MAX_MS).toBe(250);
    expect(GAPLESS_ADAPTIVE_PERSIST_DELAY_MS).toBe(3200);
    expect(GAPLESS_ADAPTIVE_STORAGE_KEY).toBe('chromatix:gapless-adaptive-lead-v1');

    expect(GAPLESS_ADAPTIVE_BUCKETS).toEqual({
      'local:lossless:visible': { defaultMs: 15, minMs: 0, maxMs: 45, targetMarginMs: 6 },
      'local:lossless:hidden': { defaultMs: 40, minMs: 15, maxMs: 100, targetMarginMs: 12 },
      'local:lossy:visible': { defaultMs: 45, minMs: 10, maxMs: 90, targetMarginMs: 12 },
      'local:lossy:hidden': { defaultMs: 80, minMs: 30, maxMs: 140, targetMarginMs: 18 },
      'remote:lossless:visible': { defaultMs: 65, minMs: 25, maxMs: 120, targetMarginMs: 10 },
      'remote:lossless:hidden': { defaultMs: 120, minMs: 60, maxMs: 180, targetMarginMs: 15 },
      'remote:lossy:visible': { defaultMs: 116, minMs: 50, maxMs: 160, targetMarginMs: 15 },
      'remote:lossy:hidden': { defaultMs: 165, minMs: 80, maxMs: 220, targetMarginMs: 20 },
    });

    expect(getGaplessLeadBucket({ codec: 'flac', isLocalBlob: true, hidden: false })).toBe('local:lossless:visible');
    expect(getGaplessLeadBucket({ codec: 'flac', isLocalBlob: true, hidden: true })).toBe('local:lossless:hidden');
    expect(getGaplessLeadBucket({ codec: 'mp3', isLocalBlob: true, hidden: false })).toBe('local:lossy:visible');
    expect(getGaplessLeadBucket({ codec: 'mp3', isLocalBlob: true, hidden: true })).toBe('local:lossy:hidden');
    expect(getGaplessLeadBucket({ codec: 'flac', isLocalBlob: false, hidden: false })).toBe('remote:lossless:visible');
    expect(getGaplessLeadBucket({ codec: 'flac', isLocalBlob: false, hidden: true })).toBe('remote:lossless:hidden');
    expect(getGaplessLeadBucket({ codec: 'aac', isLocalBlob: false, hidden: false })).toBe('remote:lossy:visible');
    expect(getGaplessLeadBucket({ codec: 'aac', isLocalBlob: false, hidden: true })).toBe('remote:lossy:hidden');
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

  test('Evaluates two-stage standby priming, near-end monitoring, and lead=0ms fallback window accurately', () => {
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

    // Pre-start boundary check (normal leads)
    expect(isReadyToPrestart(0.08, 0.065)).toBe(false);
    expect(isReadyToPrestart(0.065, 0.065)).toBe(true);
    expect(isReadyToPrestart(0.0, 0.065)).toBe(true);
    expect(isReadyToPrestart(-0.05, 0.065)).toBe(true);
    expect(isReadyToPrestart(-1.0, 0.065)).toBe(false);

    // leadSec === 0 fallback: still triggers cleanly at remainingSec <= 0.004 (4ms)
    expect(GAPLESS_ZERO_LEAD_TRIGGER_WINDOW_SEC).toBe(0.004);
    expect(isReadyToPrestart(0.01, 0)).toBe(false);
    expect(isReadyToPrestart(0.005, 0)).toBe(false);
    expect(isReadyToPrestart(0.004, 0)).toBe(true);
    expect(isReadyToPrestart(0.002, 0)).toBe(true);
    expect(isReadyToPrestart(0, 0)).toBe(true);
    expect(isReadyToPrestart(-0.05, 0)).toBe(true);
    expect(isReadyToPrestart(-0.3, 0)).toBe(false);
    expect(isReadyToPrestart(0.002, -0.001)).toBe(false);
  });

  test('Arms 4ms (visible) / 16ms (hidden) near-end monitor without timer churn, including leadSec === 0', () => {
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

    // leadSec === 0 arms exact backup timeout for remainingSec - 0.004 (4ms before EOF)
    setTimeoutSpy.mockClear();
    armNearEndMonitor({ remainingSec: 0.5, leadSec: 0, hidden: false, onCheck, now: t0 + 1000 });
    expect(setTimeoutSpy).toHaveBeenCalledWith(expect.any(Function), 496);
    disarmNearEndMonitor();
  });

  test('Tracks pre-started handoff, promotion fallback deadline, completion telemetry, and cancellation', () => {
    const src2 = 'https://music.example.invalid/track2.flac';
    const onCheck = vi.fn();
    armNearEndMonitor({ remainingSec: 0.5, leadSec: 0.065, hidden: false, onCheck });
    expect(isNearEndMonitoring()).toBe(true);

    // Marking pre-started disarms the 4ms monitor immediately
    const startNow = Date.now();
    const handoffId = markGaplessPrestarted({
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
    expect(getPrestartedInfo()?.usedLeadMs).toBe(15);
    expect(getPrestartedInfo()?.remainingAtPrestartMs).toBe(15);
    expect(getPrestartedInfo()?.bucket).toBe('local:lossless:visible');
    expect(getPrestartedInfo()?.isLocalBlob).toBe(true);

    // Recording playing is idempotent for a handoff
    expect(recordGaplessPrestartPlaying(startNow + 1, handoffId)).toBe(true);
    expect(recordGaplessPrestartPlaying(startNow + 5, handoffId)).toBe(false);
    expect(getPrestartedInfo()?.standbyPlayingWallMs).toBe(startNow + 1);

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

    const snap = getGaplessSnapshot({
      activeSrc: src2,
      standbyReadySrc: null,
      leadMs: 13,
      activeBucket: 'local:lossless:visible',
    });
    expect(snap.mode).toBe('dual-audio');
    expect(snap.transitionsCount).toBe(1);
    expect(snap.lastTransitionGapMs).toBe(0);
    expect(snap.activeSrc).toBe(src2);
    expect(snap.leadMs).toBe(13);
    expect(snap.activeBucket).toBe('local:lossless:visible');
    expect(snap.adaptiveActive).toBe(true);
    expect(snap.adaptiveLeads['local:lossless:visible']).toBe(13);
    expect(getGaplessDebugState({ activeSrc: src2 }).adaptiveBuckets['local:lossless:visible'].samples).toBe(1);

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

  test('Adaptive lead converges smoothly on constant Tesla-style overlap and logs exact GAPLESS adaptive telemetry', () => {
    const dlogSpy = vi.spyOn(audioDebug, 'dlog');
    let now = Date.now();

    // Single exact step check: default=15.0, targetMargin=6, overlap=17.2, startup=1.0 -> ideal=3.8 -> 12.2ms
    const step1 = runCleanTransition({ startupMs: 1.0, overlapMs: 17.2, now });
    expect(step1.leadMs).toBe(12.2);
    expect(step1.samples).toBe(1);
    expect(step1.adaptive).toBe(true);
    expect(dlogSpy).toHaveBeenCalledWith(
      'GAPLESS adaptive bucket=local:lossless:visible overlap=17.2ms startup=1.0ms lead=15.0ms->12.2ms n=1'
    );

    // Reset and simulate Tesla live-log profile: startup=1ms, `ended` consistently fires +25ms late
    // (observedOverlapMs = usedLeadMs + 25 - 1 = usedLeadMs + 24; ideal = -18 -> converges to min 0ms)
    resetGaplessForTest();
    const leads: number[] = [];
    for (let i = 0; i < 6; i++) {
      now += 10_000;
      const currentLead = getGaplessLeadDetails({ codec: 'flac', isLocalBlob: true, hidden: false }).leadMs;
      const res = runCleanTransition({
        startupMs: 1,
        overlapMs: currentLead + 24,
        now,
      });
      leads.push(res.leadMs);
    }
    expect(leads[0]).toBe(6.8); // 15 + 0.25*(-18 - 15) = 6.75 -> 6.8
    expect(leads[1]).toBe(0.6); // 6.8 + 0.25*(-18 - 6.8) = 0.6
    expect(leads[2]).toBe(0); // clamped to minMs = 0
    expect(leads[5]).toBe(0);

    // Interior convergence test: startup=1ms, `ended` consistently fires +5ms late
    // (observedOverlapMs = usedLeadMs + 4, targetMargin=6 -> converges smoothly to 2.0ms without overshoot)
    resetGaplessForTest();
    let prev = 15;
    for (let i = 0; i < 20; i++) {
      now += 10_000;
      const cur = getGaplessLeadDetails({ codec: 'flac', isLocalBlob: true, hidden: false }).leadMs;
      const res = runCleanTransition({ startupMs: 1, overlapMs: cur + 4, now });
      expect(res.leadMs).toBeLessThanOrEqual(prev);
      expect(res.leadMs).toBeGreaterThanOrEqual(2.0);
      prev = res.leadMs;
    }
    expect(prev).toBeCloseTo(2.0, 0);
  });

  test('Adaptive lead converges upward on constant gap (negative overlap) and climbs back up from 0ms', () => {
    let now = Date.now();

    // Device with 30ms startup and on-time `ended` -> observedOverlapMs = usedLeadMs - 30
    // With targetMargin=6, true steady-state lead is 36ms (inside [0, 45])
    let prev = 15;
    for (let i = 0; i < 20; i++) {
      now += 10_000;
      const cur = getGaplessLeadDetails({ codec: 'flac', isLocalBlob: true, hidden: false }).leadMs;
      const res = runCleanTransition({ startupMs: 30, overlapMs: cur - 30, now });
      expect(res.leadMs).toBeGreaterThanOrEqual(prev);
      expect(res.leadMs).toBeLessThanOrEqual(36.1);
      prev = res.leadMs;
    }
    expect(prev).toBeCloseTo(36.0, 0);

    // Climbing back up from 0ms when a gap appears later
    resetGaplessForTest();
    localStorage.setItem(
      GAPLESS_ADAPTIVE_STORAGE_KEY,
      JSON.stringify({ version: 1, buckets: { 'local:lossless:visible': { leadMs: 0, samples: 4 } } })
    );
    hydrateGaplessAdaptiveLead();
    expect(getGaplessLeadDetails({ codec: 'flac', isLocalBlob: true, hidden: false }).leadMs).toBe(0);

    const recovered = runCleanTransition({ startupMs: 14, overlapMs: -10, now: now + 10_000 });
    // ideal = 0 - (-10 - 6) = 16 -> 0 + 0.25 * 16 = 4.0ms
    expect(recovered.leadMs).toBe(4.0);
    expect(recovered.samples).toBe(5);
  });

  test('Enforces ±10ms step limit per transition, bucket min/max clamping, and per-bucket isolation', () => {
    let now = Date.now();

    // Bucket: local:lossy:visible (default 45, min 10, max 90, targetMargin 12)
    // Large valid overlap (220ms) -> ideal = 45 - (220 - 12) = -163 -> raw delta = -52ms -> limited to -10ms!
    const down1 = runCleanTransition({
      bucket: 'local:lossy:visible',
      codec: 'mp3',
      isLocalBlob: true,
      hidden: false,
      startupMs: 2,
      overlapMs: 220,
      now,
    });
    expect(down1.leadMs).toBe(35);

    // Drive all the way to minMs = 10
    for (let i = 0; i < 6; i++) {
      now += 10_000;
      runCleanTransition({
        bucket: 'local:lossy:visible',
        codec: 'mp3',
        isLocalBlob: true,
        hidden: false,
        startupMs: 2,
        overlapMs: 220,
        now,
      });
    }
    expect(getGaplessLeadDetails({ codec: 'mp3', isLocalBlob: true, hidden: false }).leadMs).toBe(10);

    // Large valid gap (-180ms, startup=200ms) -> raw delta > +10ms -> limited to +10ms per transition!
    now += 10_000;
    const up1 = runCleanTransition({
      bucket: 'local:lossy:visible',
      codec: 'mp3',
      isLocalBlob: true,
      hidden: false,
      startupMs: 200,
      overlapMs: -180,
      now,
    });
    expect(up1.leadMs).toBe(20);

    // Drive all the way to maxMs = 90 and verify hard upper clamp
    for (let i = 0; i < 12; i++) {
      now += 10_000;
      runCleanTransition({
        bucket: 'local:lossy:visible',
        codec: 'mp3',
        isLocalBlob: true,
        hidden: false,
        startupMs: 200,
        overlapMs: -180,
        now,
      });
    }
    expect(getGaplessLeadDetails({ codec: 'mp3', isLocalBlob: true, hidden: false }).leadMs).toBe(90);

    // All other 7 buckets remain untouched at their defaults!
    expect(getGaplessLeadDetails({ codec: 'flac', isLocalBlob: true, hidden: false }).leadMs).toBe(15);
    expect(getGaplessLeadDetails({ codec: 'flac', isLocalBlob: true, hidden: true }).leadMs).toBe(40);
    expect(getGaplessLeadDetails({ codec: 'mp3', isLocalBlob: true, hidden: true }).leadMs).toBe(80);
    expect(getGaplessLeadDetails({ codec: 'flac', isLocalBlob: false, hidden: false }).leadMs).toBe(65);
    expect(getGaplessLeadDetails({ codec: 'flac', isLocalBlob: false, hidden: true }).leadMs).toBe(120);
    expect(getGaplessLeadDetails({ codec: 'mp3', isLocalBlob: false, hidden: false }).leadMs).toBe(116);
    expect(getGaplessLeadDetails({ codec: 'mp3', isLocalBlob: false, hidden: true }).leadMs).toBe(165);
  });

  test('Filters out non-ended triggers, missing standbyPlayingWallMs, waiting/stalled transitions, and >250ms outliers', () => {
    const dlogSpy = vi.spyOn(audioDebug, 'dlog');
    const now = Date.now();
    const expectUnchanged = () => {
      const d = getGaplessLeadDetails({ codec: 'flac', isLocalBlob: true, hidden: false });
      expect(d.leadMs).toBe(15);
      expect(d.samples).toBe(0);
      expect(d.adaptive).toBe(false);
    };

    // 1) trigger !== 'ended' (eof-fallback, direct-adopt)
    let id = markGaplessPrestarted({
      remoteSrc: 'https://music.example.invalid/a.flac',
      remainingSec: 0.015,
      leadSec: 0.015,
      codec: 'flac',
      isLocalBlob: true,
      now,
    });
    recordGaplessPrestartPlaying(now + 1, id);
    completeGaplessPromotion({ trigger: 'eof-fallback', now: now + 35 });
    expectUnchanged();

    id = markGaplessPrestarted({
      remoteSrc: 'https://music.example.invalid/b.flac',
      remainingSec: 0.015,
      leadSec: 0.015,
      codec: 'flac',
      isLocalBlob: true,
      now: now + 1000,
    });
    recordGaplessPrestartPlaying(now + 1001, id);
    completeGaplessPromotion({ trigger: 'direct-adopt', now: now + 1035 });
    expectUnchanged();

    // 2) Missing standbyPlayingWallMs (never fires within 250ms post-ended grace)
    const onExpired = vi.fn();
    markGaplessPrestarted({
      remoteSrc: 'https://music.example.invalid/c.flac',
      remainingSec: 0.015,
      leadSec: 0.015,
      codec: 'flac',
      isLocalBlob: true,
      now: now + 2000,
    });
    completeGaplessPromotion({ trigger: 'ended', now: now + 2020, onPendingExpired: onExpired });
    expect(hasPendingGaplessAdaptiveMeasurement()).toBe(true);
    vi.advanceTimersByTime(GAPLESS_ADAPTIVE_OUTLIER_MAX_MS + 10);
    expect(hasPendingGaplessAdaptiveMeasurement()).toBe(false);
    expect(onExpired).toHaveBeenCalledTimes(1);
    expectUnchanged();

    // 3) waiting/stalled marked dirty during prestart or on promotion
    id = markGaplessPrestarted({
      remoteSrc: 'https://music.example.invalid/d.flac',
      remainingSec: 0.015,
      leadSec: 0.015,
      codec: 'flac',
      isLocalBlob: true,
      now: now + 3000,
    });
    recordGaplessPrestartPlaying(now + 3001, id);
    markGaplessTransitionDirty('standby-waiting', id);
    completeGaplessPromotion({ trigger: 'ended', now: now + 3040 });
    expectUnchanged();

    id = markGaplessPrestarted({
      remoteSrc: 'https://music.example.invalid/e.flac',
      remainingSec: 0.015,
      leadSec: 0.015,
      codec: 'flac',
      isLocalBlob: true,
      now: now + 4000,
    });
    recordGaplessPrestartPlaying(now + 4001, id);
    completeGaplessPromotion({ trigger: 'ended', now: now + 4040, dirty: true });
    expectUnchanged();

    // 4) waiting/stalled arriving during post-ended wait discards measurement and invokes cleanup
    const onDirtyExpired = vi.fn();
    id = markGaplessPrestarted({
      remoteSrc: 'https://music.example.invalid/f.flac',
      remainingSec: 0.015,
      leadSec: 0.015,
      codec: 'flac',
      isLocalBlob: true,
      now: now + 5000,
    });
    completeGaplessPromotion({ trigger: 'ended', now: now + 5015, onPendingExpired: onDirtyExpired });
    markGaplessTransitionDirty('standby-stalled', id);
    expect(onDirtyExpired).toHaveBeenCalledTimes(1);
    expect(recordGaplessPrestartPlaying(now + 5035, id)).toBe(false);
    expectUnchanged();

    // 5) Outliers: |observedOverlapMs| > 250 or startupMs > 250
    runCleanTransition({ startupMs: 1, overlapMs: 251, now: now + 6000 });
    expectUnchanged();
    runCleanTransition({ startupMs: 260, overlapMs: -251, now: now + 7000 });
    expectUnchanged();
    runCleanTransition({ startupMs: 251, overlapMs: 10, now: now + 8000 });
    expectUnchanged();
    expect(dlogSpy).not.toHaveBeenCalledWith(expect.stringMatching(/^GAPLESS adaptive /));

    // Exact boundary (250ms) IS accepted
    const boundary = runCleanTransition({ startupMs: 250, overlapMs: 250, now: now + 9000 });
    expect(boundary.samples).toBe(1);
    expect(boundary.leadMs).toBe(5); // 15 - 10ms step clamp
  });

  test('Persists updated adaptive leads strictly deferred (3200ms) with zero synchronous I/O on ended', () => {
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
    const now = Date.now();

    runCleanTransition({ startupMs: 1, overlapMs: 17.2, now });
    expect(getGaplessLeadDetails({ codec: 'flac', isLocalBlob: true, hidden: false }).leadMs).toBe(12.2);

    // Zero synchronous localStorage writes on `ended` or inside the 3s post-switch settle window
    expect(setItemSpy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(3000);
    expect(setItemSpy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(199);
    expect(setItemSpy).not.toHaveBeenCalled();

    // Fires cleanly at 3200ms
    vi.advanceTimersByTime(1);
    expect(setItemSpy).toHaveBeenCalledTimes(1);
    expect(setItemSpy).toHaveBeenCalledWith(GAPLESS_ADAPTIVE_STORAGE_KEY, expect.any(String));

    const stored = JSON.parse(localStorage.getItem(GAPLESS_ADAPTIVE_STORAGE_KEY) || '{}');
    expect(stored).toEqual({
      version: 1,
      buckets: {
        'local:lossless:visible': { leadMs: 12.2, samples: 1 },
      },
    });

    // Reloading from localStorage restores calibrated state and marks adaptive=true
    resetGaplessForTest({ clearStorage: false });
    expect(getGaplessLeadDetails({ codec: 'flac', isLocalBlob: true, hidden: false }).leadMs).toBe(15);
    hydrateGaplessAdaptiveLead();
    const hydrated = getGaplessLeadDetails({ codec: 'flac', isLocalBlob: true, hidden: false });
    expect(hydrated.leadMs).toBe(12.2);
    expect(hydrated.samples).toBe(1);
    expect(hydrated.adaptive).toBe(true);

    // Rapid consecutive transitions coalesce into a single deferred write after quiet window
    setItemSpy.mockClear();
    runCleanTransition({ startupMs: 1, overlapMs: 20, now: now + 5000 });
    vi.advanceTimersByTime(1500);
    expect(setItemSpy).not.toHaveBeenCalled();
    runCleanTransition({ startupMs: 1, overlapMs: 20, now: now + 6500 });
    vi.advanceTimersByTime(2000);
    expect(setItemSpy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1200);
    expect(setItemSpy).toHaveBeenCalledTimes(1);
  });

  test('Handles corrupt, out-of-range, or throwing localStorage defensively without breaking playback', () => {
    // 1) Invalid JSON
    localStorage.setItem(GAPLESS_ADAPTIVE_STORAGE_KEY, '{not-valid-json');
    expect(() => hydrateGaplessAdaptiveLead()).not.toThrow();
    expect(getGaplessLeadSec({ codec: 'flac', isLocalBlob: true, hidden: false })).toBe(0.015);

    // 2) Wrong schema / version / array
    localStorage.setItem(GAPLESS_ADAPTIVE_STORAGE_KEY, JSON.stringify({ version: 99, buckets: {} }));
    hydrateGaplessAdaptiveLead();
    expect(getGaplessLeadSec({ codec: 'flac', isLocalBlob: true, hidden: false })).toBe(0.015);

    localStorage.setItem(GAPLESS_ADAPTIVE_STORAGE_KEY, JSON.stringify([1, 2, 3]));
    hydrateGaplessAdaptiveLead();
    expect(getGaplessLeadSec({ codec: 'flac', isLocalBlob: true, hidden: false })).toBe(0.015);

    // 3) Out-of-bounds values clamped; invalid types, unknown keys, and 0-sample entries ignored
    localStorage.setItem(
      GAPLESS_ADAPTIVE_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        buckets: {
          'local:lossless:visible': { leadMs: 999, samples: 7.8 },
          'local:lossless:hidden': { leadMs: -50, samples: 3 },
          'local:lossy:visible': { leadMs: 'bad', samples: 2 },
          'local:lossy:hidden': { leadMs: 50, samples: 0 },
          'remote:lossless:visible': { leadMs: Number.NaN, samples: 5 },
          'unknown:bucket:key': { leadMs: 12, samples: 4 },
        },
      })
    );
    hydrateGaplessAdaptiveLead();
    expect(getGaplessLeadDetails({ codec: 'flac', isLocalBlob: true, hidden: false })).toMatchObject({
      leadMs: 45, // clamped to maxMs
      samples: 7,
      adaptive: true,
    });
    expect(getGaplessLeadDetails({ codec: 'flac', isLocalBlob: true, hidden: true })).toMatchObject({
      leadMs: 15, // clamped to minMs
      samples: 3,
      adaptive: true,
    });
    expect(getGaplessLeadDetails({ codec: 'mp3', isLocalBlob: true, hidden: false })).toMatchObject({
      leadMs: 45, // kept default
      samples: 0,
      adaptive: false,
    });
    expect(getGaplessLeadDetails({ codec: 'mp3', isLocalBlob: true, hidden: true })).toMatchObject({
      leadMs: 80, // kept default (samples < 1 rejected)
      samples: 0,
      adaptive: false,
    });
    expect(getGaplessLeadDetails({ codec: 'flac', isLocalBlob: false, hidden: false })).toMatchObject({
      leadMs: 65, // kept default
      samples: 0,
      adaptive: false,
    });

    // 4) Storage throwing SecurityError / QuotaExceededError never throws
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    expect(() => hydrateGaplessAdaptiveLead()).not.toThrow();
    expect(() => {
      runCleanTransition({ startupMs: 1, overlapMs: 20, now: Date.now() });
      vi.advanceTimersByTime(GAPLESS_ADAPTIVE_PERSIST_DELAY_MS + 100);
    }).not.toThrow();
  });
});
