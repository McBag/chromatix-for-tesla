import {
  applyMediaSessionPausePolicyFromSearch,
  defaultMediaSessionPausePolicy,
  describeMediaSessionPausePolicy,
  mediaSessionPausePolicy,
  parseMediaSessionPausePolicySearch,
  setMediaSessionPausePolicy,
  subscribeMediaSessionPausePolicy,
} from './mediaSessionPausePolicy';

describe('mediaSessionPausePolicy', () => {
  afterEach(() => {
    localStorage.removeItem('chromatix_debug_ms_policy_v3');
    Object.assign(mediaSessionPausePolicy, defaultMediaSessionPausePolicy);
  });

  test('defaults hold the session, keep the silent loop playing, and enable pause lock', () => {
    applyMediaSessionPausePolicyFromSearch('');
    expect(mediaSessionPausePolicy).toEqual(defaultMediaSessionPausePolicy);
    expect(mediaSessionPausePolicy.keepSilentKeepAlivePlayingOnPause).toBe(true);
    expect('hardStopOnMediaSessionDoubleTap' in mediaSessionPausePolicy).toBe(false);
    expect(mediaSessionPausePolicy.pauseLockEnabled).toBe(true);
    expect(mediaSessionPausePolicy.exitPauseLockMinutes).toBe(2);
    expect(mediaSessionPausePolicy.allowMediaSessionResumeAfterExitLock).toBe(true);
    expect(mediaSessionPausePolicy.autoResumeAfterInterruption).toBe(true);
    expect(describeMediaSessionPausePolicy()).toBe(
      'hold=1 silentPlaying=1 stopAsPause=1 pauseLock=1 lockMin=2 exitTapResume=1 intResume=1'
    );
  });

  test('the removed ?msHardStop flag is ignored', () => {
    expect(parseMediaSessionPausePolicySearch('?msHardStop=0')).toEqual({});
  });

  test('parses pause-lock URL flags (?pauseLock, ?pauseLockMin, ?pauseLockStrict)', () => {
    expect(parseMediaSessionPausePolicySearch('?pauseLock=0')).toEqual({
      pauseLockEnabled: false,
    });
    expect(parseMediaSessionPausePolicySearch('?pauseLock=strict&pauseLockMin=5')).toEqual({
      pauseLockEnabled: true,
      allowMediaSessionResumeAfterExitLock: false,
      exitPauseLockMinutes: 5,
    });
    expect(parseMediaSessionPausePolicySearch('?pauseLockMin=0&pauseLockStrict=1')).toEqual({
      exitPauseLockMinutes: 0,
      allowMediaSessionResumeAfterExitLock: false,
    });
    expect(parseMediaSessionPausePolicySearch('?pauseLockMin=999')).toEqual({
      exitPauseLockMinutes: 60,
    });
  });

  test('parses debug URL flags', () => {
    expect(parseMediaSessionPausePolicySearch('?msStop=0')).toEqual({ registerMediaSessionStopAsPause: false });
    expect(parseMediaSessionPausePolicySearch('?msSilent=1&msHold=0&msStop=1')).toEqual({
      keepMediaSessionOnManualPause: false,
      keepSilentKeepAlivePlayingOnPause: true,
      registerMediaSessionStopAsPause: true,
    });
    expect(parseMediaSessionPausePolicySearch('msSilent=0')).toEqual({
      keepSilentKeepAlivePlayingOnPause: false,
    });
    expect(parseMediaSessionPausePolicySearch('?msIntResume=0')).toEqual({
      autoResumeAfterInterruption: false,
    });
    expect(parseMediaSessionPausePolicySearch('?msIntResume=1')).toEqual({
      autoResumeAfterInterruption: true,
    });
  });

  test('URL flags override defaults and notify subscribers', () => {
    const seen: string[] = [];
    const unsubscribe = subscribeMediaSessionPausePolicy(() => {
      seen.push(describeMediaSessionPausePolicy());
    });
    applyMediaSessionPausePolicyFromSearch('?msSilent=1');
    setMediaSessionPausePolicy({ registerMediaSessionStopAsPause: true });
    expect(mediaSessionPausePolicy.keepSilentKeepAlivePlayingOnPause).toBe(true);
    expect(mediaSessionPausePolicy.registerMediaSessionStopAsPause).toBe(true);
    expect(seen.length).toBeGreaterThanOrEqual(1);
    expect(seen.at(-1)).toBe('hold=1 silentPlaying=1 stopAsPause=1 pauseLock=1 lockMin=2 exitTapResume=1 intResume=1');
    unsubscribe();
  });
});
