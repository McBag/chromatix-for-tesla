import {
  beginNetworkStall,
  cancelNetworkStall,
  classifyPlaybackError,
  configureNetworkStall,
  endNetworkStall,
  isNetworkInducedPause,
  isNetworkStallActive,
  networkRetryDelayMs,
  networkStallMaxMs,
  resetNetworkStallMemory,
  retryNetworkStallNow,
} from './networkStall';

const basePause = {
  offline: false,
  stallActive: false,
  mediaErrorCode: null,
  networkState: 1,
  readyState: 4,
  msSinceWaiting: Infinity,
};

describe('isNetworkInducedPause', () => {
  test('a pause with a full buffer and no network trouble is not the network (Grok/OS pause)', () => {
    expect(isNetworkInducedPause(basePause)).toBe(false);
  });

  test('offline, an active stall, or a network media error mark the pause as network-induced', () => {
    expect(isNetworkInducedPause({ ...basePause, offline: true })).toBe(true);
    expect(isNetworkInducedPause({ ...basePause, stallActive: true })).toBe(true);
    expect(isNetworkInducedPause({ ...basePause, mediaErrorCode: 2 })).toBe(true);
    expect(isNetworkInducedPause({ ...basePause, networkState: 3 })).toBe(true);
  });

  test('an empty buffer right after waiting/stalled is network-induced, an old waiting is not', () => {
    expect(isNetworkInducedPause({ ...basePause, readyState: 2, msSinceWaiting: 3000 })).toBe(true);
    expect(isNetworkInducedPause({ ...basePause, readyState: 2, msSinceWaiting: 60000 })).toBe(false);
    expect(isNetworkInducedPause({ ...basePause, readyState: 4, msSinceWaiting: 3000 })).toBe(false);
  });
});

describe('classifyPlaybackError', () => {
  const base = { mediaErrorCode: null, isDashEvent: false, offline: false, stallActive: false };

  test('network errors and errors while offline or stalled never skip the track', () => {
    expect(classifyPlaybackError({ ...base, mediaErrorCode: 2 })).toBe('network');
    expect(classifyPlaybackError({ ...base, mediaErrorCode: 4, offline: true })).toBe('network');
    expect(classifyPlaybackError({ ...base, mediaErrorCode: 4, stallActive: true })).toBe('network');
    expect(classifyPlaybackError({ ...base, isDashEvent: true, offline: true })).toBe('network');
  });

  test('decode errors retry, dash.js and format errors are checked against the network first', () => {
    expect(classifyPlaybackError({ ...base, mediaErrorCode: 3 })).toBe('transient');
    expect(classifyPlaybackError({ ...base, isDashEvent: true })).toBe('probe-transient');
    expect(classifyPlaybackError({ ...base, mediaErrorCode: 4 })).toBe('probe-fatal');
  });
});

describe('network stall controller', () => {
  let userPaused = false;
  let audible = false;
  const retry = vi.fn();
  const giveUp = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    resetNetworkStallMemory();
    userPaused = false;
    audible = false;
    retry.mockReset();
    giveUp.mockReset();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    configureNetworkStall({
      isUserPaused: () => userPaused,
      isAudible: () => audible,
      retry,
      giveUp,
    });
  });

  afterEach(() => {
    resetNetworkStallMemory();
    vi.useRealTimers();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  });

  test('retries on a growing backoff at the same position', () => {
    beginNetworkStall('media-error-network', 95);
    expect(isNetworkStallActive()).toBe(true);
    expect(retry).not.toHaveBeenCalled();

    vi.advanceTimersByTime(networkRetryDelayMs(0));
    expect(retry).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(networkRetryDelayMs(1));
    expect(retry).toHaveBeenCalledTimes(2);
    expect(networkRetryDelayMs(99)).toBe(30000);
  });

  test('does not reload while the browser reports offline, retries immediately on online', () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    beginNetworkStall('offline', 30);
    vi.advanceTimersByTime(20000);
    expect(retry).not.toHaveBeenCalled();

    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    retryNetworkStallNow('online');
    expect(retry).toHaveBeenCalledTimes(1);
  });

  test('a user / Grok / Stop pause cancels the stall without resuming', () => {
    beginNetworkStall('media-error-network', 30);
    userPaused = true;
    vi.advanceTimersByTime(networkRetryDelayMs(0));
    expect(retry).not.toHaveBeenCalled();
    expect(isNetworkStallActive()).toBe(false);
  });

  test('ends once audio flows again', () => {
    beginNetworkStall('stalled', 30);
    audible = true;
    vi.advanceTimersByTime(networkRetryDelayMs(0));
    expect(retry).not.toHaveBeenCalled();
    expect(isNetworkStallActive()).toBe(false);
  });

  test('gives up after the 10 minute limit and pauses normally', () => {
    beginNetworkStall('media-error-network', 30);
    vi.advanceTimersByTime(networkStallMaxMs + 31000);
    expect(giveUp).toHaveBeenCalledTimes(1);
    expect(isNetworkStallActive()).toBe(false);
    const retriesAtGiveUp = retry.mock.calls.length;
    vi.advanceTimersByTime(120000);
    expect(retry.mock.calls.length).toBe(retriesAtGiveUp);
  });

  test('cancel and end stop further retries', () => {
    beginNetworkStall('media-error-network', 30);
    cancelNetworkStall('user-pause');
    vi.advanceTimersByTime(60000);
    expect(retry).not.toHaveBeenCalled();

    beginNetworkStall('media-error-network', 30);
    endNetworkStall('playing');
    vi.advanceTimersByTime(60000);
    expect(retry).not.toHaveBeenCalled();
  });
});
