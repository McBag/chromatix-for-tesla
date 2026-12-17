// Tests generated using AI

/**
 * End-to-end mid-song hang / stall recovery tests through the `player.ts` router,
 * covering both native `<audio>` and DASH (`dash.js`) engines alongside `pauseLock`
 * and `networkStall`.
 */

import { MockHTMLAudioElement } from '../../../__mocks__/HTMLAudioElement';

const mockMediaPlayer = vi.hoisted(() => ({
  initialize: vi.fn(),
  attachSource: vi.fn(),
  reset: vi.fn(),
  pause: vi.fn(),
  play: vi.fn(),
  seek: vi.fn(),
  isReady: vi.fn(() => true),
  updateSettings: vi.fn(),
  on: vi.fn(),
}));

vi.mock('dashjs', () => {
  const MediaPlayerFactory = () => ({ create: () => mockMediaPlayer });
  (MediaPlayerFactory as any).events = {
    ERROR: 'error',
    STREAM_INITIALIZED: 'streamInitialized',
    PLAYBACK_METADATA_LOADED: 'playbackMetaDataLoaded',
  };
  return {
    MediaPlayer: MediaPlayerFactory,
    Debug: { LOG_LEVEL_NONE: 0 },
  };
});

let createdElements: MockHTMLAudioElement[] = [];
const originalCreateElement = document.createElement.bind(document);

global.document.createElement = (tagName: string) => {
  if (tagName.toLowerCase() === 'audio') {
    const el = new MockHTMLAudioElement();
    (el as any).canPlayType = (mime: string) => (mime.includes('mpeg') ? 'probably' : '');
    createdElements.push(el);
    return el as any;
  }
  return originalCreateElement(tagName);
};

const loadModules = async () => {
  const player = await import('./player');
  const nativeX = await import('./player.native');
  const dashX = await import('./player.dash');
  const watchdog = await import('./playbackWatchdog');
  const stall = await import('./networkStall');
  const pauseLock = await import('./pauseLock');
  return { player, nativeX, dashX, watchdog, stall, pauseLock };
};

type Mods = Awaited<ReturnType<typeof loadModules>>;

describe('Mid-song hang watchdog & recovery (native + DASH)', () => {
  let m: Mods;
  let onNetworkRetry: ReturnType<typeof vi.fn<(positionMs?: number) => void>>;
  let onExternalPause: ReturnType<typeof vi.fn<() => void>>;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-17T12:00:00Z'));
    vi.clearAllMocks();
    vi.resetModules();
    localStorage.removeItem('chromatix_pause_lock_v1');
    createdElements = [];
    (global as any).window.MediaSource = class {};
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });

    m = await loadModules();
    onNetworkRetry = vi.fn<(positionMs?: number) => void>();
    onExternalPause = vi.fn<() => void>();
    m.player.init({
      volumeLevel: 75,
      volumeMuted: false,
      onLoadStart: vi.fn(),
      onCanPlay: vi.fn(),
      onEnded: vi.fn(),
      onError: vi.fn(),
    });
    m.player.setExternalPauseCallback(onExternalPause);
    m.player.setNetworkRecoveryHandlers({
      retry: onNetworkRetry,
      reclassified: vi.fn(),
    });
  });

  afterEach(() => {
    m.stall.resetNetworkStallMemory();
    m.watchdog.resetWatchdog();
    vi.useRealTimers();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  });

  test('native silent hang: soft nudge -> reload at saved pos -> recovers when currentTime advances', async () => {
    m.player.loadTrack({ src: 'http://example.com/song.mp3', duration: 240_000 }, 0, true);
    const el = m.player.getCurrentPlayerElement() as unknown as MockHTMLAudioElement;
    el.readyState = 4;
    el.paused = false;

    // Advance smoothly to 75 s
    vi.advanceTimersByTime(1_000);
    el.currentTime = 75;
    el.mockTriggerEvent('timeupdate');
    m.player.runBackgroundPlaybackTick();

    const playSpy = vi.spyOn(el, 'play');
    const pauseSpy = vi.spyOn(el, 'pause');

    // Freeze silently at 75 s for 8 s (no error, no stalled, online=true, readyState=4)
    vi.advanceTimersByTime(m.watchdog.silentStallMsVisible);
    m.player.runBackgroundPlaybackTick();

    // Attempt #1: soft nudge (intentional pause + play), NO external pause lock, NO reload yet
    expect(pauseSpy).toHaveBeenCalledTimes(1);
    expect(playSpy).toHaveBeenCalled();
    expect(onExternalPause).not.toHaveBeenCalled();
    expect(m.player.isManualPause()).toBe(false);
    expect(onNetworkRetry).not.toHaveBeenCalled();
    expect(m.player.isStallRecoveryActive()).toBe(true);

    // Still frozen after 4 s cooldown -> Attempt #2 reloads at exact saved position (75 000 ms)
    vi.advanceTimersByTime(m.watchdog.watchdogBackoffMs[0]);
    m.player.runBackgroundPlaybackTick();
    expect(onNetworkRetry).toHaveBeenCalledTimes(1);
    expect(onNetworkRetry).toHaveBeenCalledWith(75_000);

    // Simulate store executing forceReload at 75 000 ms
    m.player.loadTrack({ src: 'http://example.com/song.mp3', duration: 240_000 }, 75_000, true, 'init', {
      forceReload: true,
    });
    expect(m.watchdog.getWatchdogState().attempts).toBe(2);

    // Stream resumes and moves forward past 75.5 s -> watchdog recovers and resets
    vi.advanceTimersByTime(1_000);
    el.paused = false;
    el.currentTime = 75.7;
    el.mockTriggerEvent('timeupdate');
    m.player.runBackgroundPlaybackTick();
    expect(m.player.isStallRecoveryActive()).toBe(false);
    expect(m.watchdog.getWatchdogState().attempts).toBe(0);
  });

  test('native unrecoverable hang hits circuit breaker and pauses cleanly without infinite reloads', () => {
    m.player.loadTrack({ src: 'http://example.com/song.mp3', duration: 240_000 }, 0, true);
    const el = m.player.getCurrentPlayerElement() as unknown as MockHTMLAudioElement;
    el.readyState = 4;
    el.paused = false;

    vi.advanceTimersByTime(1_000);
    el.currentTime = 60;
    el.mockTriggerEvent('timeupdate');
    m.player.runBackgroundPlaybackTick();

    // Attempt 1 (soft)
    vi.advanceTimersByTime(m.watchdog.silentStallMsVisible);
    m.player.runBackgroundPlaybackTick();
    expect(onNetworkRetry).toHaveBeenCalledTimes(0);

    // Attempts 2..5 (reloads with backoff)
    for (let attempt = 2; attempt <= m.watchdog.maxWatchdogRecoveries; attempt++) {
      const waitMs = m.watchdog.watchdogBackoffMs[Math.min(attempt - 2, m.watchdog.watchdogBackoffMs.length - 1)];
      vi.advanceTimersByTime(waitMs);
      m.player.runBackgroundPlaybackTick();
      expect(onNetworkRetry).toHaveBeenCalledTimes(attempt - 1);
      m.player.loadTrack({ src: 'http://example.com/song.mp3', duration: 240_000 }, 60_000, true, 'init', {
        forceReload: true,
      });
    }

    // Final cooldown -> give-up -> engages external pause cleanly, stops retrying
    vi.advanceTimersByTime(m.watchdog.watchdogBackoffMs[m.watchdog.watchdogBackoffMs.length - 1]);
    m.player.runBackgroundPlaybackTick();
    expect(onExternalPause).toHaveBeenCalledTimes(1);
    expect(m.player.isManualPause()).toBe(true);
    expect(m.pauseLock.getPauseSource()).toBe('external');

    // No further retries even minutes later
    vi.advanceTimersByTime(120_000);
    m.player.runBackgroundPlaybackTick();
    expect(onNetworkRetry).toHaveBeenCalledTimes(m.watchdog.maxWatchdogRecoveries - 1);
  });

  test('manual pause during or before a stall is NEVER overridden by the watchdog', () => {
    m.player.loadTrack({ src: 'http://example.com/song.mp3', duration: 240_000 }, 0, true);
    const el = m.player.getCurrentPlayerElement() as unknown as MockHTMLAudioElement;
    el.readyState = 4;
    el.paused = false;

    vi.advanceTimersByTime(1_000);
    el.currentTime = 50;
    el.mockTriggerEvent('timeupdate');
    m.player.runBackgroundPlaybackTick();

    // Enter recovery #1
    vi.advanceTimersByTime(m.watchdog.silentStallMsVisible);
    m.player.runBackgroundPlaybackTick();
    expect(m.player.isStallRecoveryActive()).toBe(true);

    // User clicks Pause!
    m.player.pause('user');
    expect(m.player.isStallRecoveryActive()).toBe(false);
    expect(m.player.isManualPause()).toBe(true);

    const playSpy = vi.spyOn(el, 'play');
    vi.advanceTimersByTime(60_000);
    m.player.runBackgroundPlaybackTick();

    expect(playSpy).not.toHaveBeenCalled();
    expect(onNetworkRetry).not.toHaveBeenCalled();
    expect(m.player.isManualPause()).toBe(true);
  });

  test('an unsolicited pause while watchdog is recovering is treated as network stall, not external pause lock', () => {
    m.player.loadTrack({ src: 'http://example.com/song.mp3', duration: 240_000 }, 0, true);
    const el = m.player.getCurrentPlayerElement() as unknown as MockHTMLAudioElement;
    el.readyState = 4;
    el.paused = false;

    vi.advanceTimersByTime(1_000);
    el.currentTime = 90;
    el.mockTriggerEvent('timeupdate');
    m.player.runBackgroundPlaybackTick();

    vi.advanceTimersByTime(m.watchdog.silentStallMsVisible);
    m.player.runBackgroundPlaybackTick();
    expect(m.player.isStallRecoveryActive()).toBe(true);

    // Wait past intentionalPausePending window, then simulate browser pausing element due to dead stream
    vi.advanceTimersByTime(1_500);
    el.paused = true;
    el.mockTriggerEvent('pause');

    expect(onExternalPause).not.toHaveBeenCalled();
    expect(m.player.isManualPause()).toBe(false);
    expect(m.stall.isNetworkStallActive()).toBe(true);
  });

  test('DASH mid-song hang triggers soft nudge then reload at exact saved position, and respects manual pause', async () => {
    vi.useRealTimers();
    m.player.loadTrack(
      {
        src: 'http://example.com/song.wma',
        dashSrc: 'http://example.com/manifest.mpd',
        codec: 'wma',
        duration: 240_000,
      },
      0,
      true
    );
    await new Promise((r) => setTimeout(r, 0));
    await Promise.resolve();

    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-17T12:05:00Z'));

    const dashEl = m.player.getCurrentPlayerElement() as unknown as MockHTMLAudioElement;
    dashEl.mockTriggerEvent('loadstart');
    dashEl.readyState = 4;
    dashEl.paused = false;

    // Move DASH playback to 100 s
    vi.advanceTimersByTime(1_000);
    dashEl.currentTime = 100;
    dashEl.mockTriggerEvent('timeupdate');
    m.player.runBackgroundPlaybackTick();

    mockMediaPlayer.pause.mockClear();
    mockMediaPlayer.play.mockClear();

    // DASH stalls silently at 100 s
    vi.advanceTimersByTime(m.watchdog.silentStallMsVisible);
    m.player.runBackgroundPlaybackTick();

    // Attempt #1: soft nudge on DASH
    expect(mockMediaPlayer.pause).toHaveBeenCalledTimes(1);
    expect(mockMediaPlayer.play).toHaveBeenCalledTimes(1);
    expect(onExternalPause).not.toHaveBeenCalled();
    expect(m.player.isStallRecoveryActive()).toBe(true);

    // Still stuck after cooldown -> Attempt #2 reloads at 100 000 ms
    vi.advanceTimersByTime(m.watchdog.watchdogBackoffMs[0]);
    m.player.runBackgroundPlaybackTick();
    expect(onNetworkRetry).toHaveBeenCalledTimes(1);
    expect(onNetworkRetry).toHaveBeenCalledWith(100_000);

    // Manual pause on DASH immediately cancels recovery and stays paused
    m.player.pause('user');
    expect(m.player.isStallRecoveryActive()).toBe(false);
    mockMediaPlayer.play.mockClear();
    vi.advanceTimersByTime(60_000);
    m.player.runBackgroundPlaybackTick();
    expect(mockMediaPlayer.play).not.toHaveBeenCalled();
    expect(onNetworkRetry).toHaveBeenCalledTimes(1);
  });

  test('networkStall does not falsely end as audible when readyState >= 3 but currentTime is frozen', () => {
    m.player.loadTrack({ src: 'http://example.com/song.mp3', duration: 240_000 }, 0, true);
    const el = m.player.getCurrentPlayerElement() as unknown as MockHTMLAudioElement;
    el.readyState = 4;
    el.paused = false;

    vi.advanceTimersByTime(1_000);
    el.currentTime = 88;
    el.mockTriggerEvent('timeupdate');

    // Enter networkStall while element is frozen at 88 s with readyState=4
    m.stall.beginNetworkStall('stalled', 88);
    expect(m.stall.isNetworkStallActive()).toBe(true);

    // After first retry delay (2 s), currentTime has NOT moved -> must NOT falsely end stall
    vi.advanceTimersByTime(m.stall.networkRetryDelayMs(0));
    expect(m.stall.isNetworkStallActive()).toBe(true);

    // Once currentTime genuinely advances before the next retry fires, stall ends cleanly
    vi.advanceTimersByTime(m.stall.networkRetryDelayMs(0) - 500);
    el.currentTime = 89;
    el.mockTriggerEvent('timeupdate');
    vi.advanceTimersByTime(500);
    expect(m.stall.isNetworkStallActive()).toBe(false);
  });
});
