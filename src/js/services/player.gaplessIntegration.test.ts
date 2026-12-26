// Tests generated using AI

/**
 * End-to-end integration tests for the unified Dual-<audio> gapless playback
 * architecture, fixed 1-track pre-buffering, 3s post-switch quiet settle window,
 * offline border-roaming continuity, Repeat-1 gapless looping, pause-lock safety,
 * and stall watchdog interaction across `player.ts`, `player.native.ts`,
 * `player.gapless.ts`, and `trackPrebuffer.ts`.
 */

import { MockHTMLAudioElement } from '../../../__mocks__/HTMLAudioElement';

type RemoteEl = MockHTMLAudioElement & { buffered?: TimeRanges; networkState: number };

let createdElements: MockHTMLAudioElement[] = [];
const originalCreateElement = document.createElement.bind(document);

global.document.createElement = (tagName: string) => {
  if (tagName.toLowerCase() === 'audio') {
    const el = new MockHTMLAudioElement();
    (el as any).canPlayType = (mime: string) =>
      mime.includes('flac') || mime.includes('mpeg') || mime.includes('mp4') || mime.includes('ogg') ? 'probably' : '';
    createdElements.push(el);
    return el as any;
  }
  return originalCreateElement(tagName);
};

const flushMicrotasks = async (rounds = 20) => {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
};

const makeTimeRanges = (ranges: Array<[number, number]>): TimeRanges => ({
  length: ranges.length,
  start: (i: number) => ranges[i][0],
  end: (i: number) => ranges[i][1],
});

const makeAudioResponse = (byteSize = 4096, contentType = 'audio/flac'): Response => {
  const buf = new ArrayBuffer(Math.max(16, byteSize));
  let sent = false;
  const headers = new Headers({ 'content-type': contentType, 'content-length': String(buf.byteLength) });
  return {
    ok: true,
    status: 200,
    headers,
    body: {
      getReader: () => ({
        read: async () => {
          if (!sent) {
            sent = true;
            return { done: false, value: new Uint8Array(buf) };
          }
          return { done: true, value: undefined };
        },
        cancel: async () => undefined,
        releaseLock: () => undefined,
      }),
    },
  } as unknown as Response;
};

const loadModules = async () => {
  const player = await import('./player');
  const nativeX = await import('./player.native');
  const gapless = await import('./player.gapless');
  const prebuffer = await import('./trackPrebuffer');
  const watchdog = await import('./playbackWatchdog');
  const stall = await import('./networkStall');
  return { player, nativeX, gapless, prebuffer, watchdog, stall };
};

type Mods = Awaited<ReturnType<typeof loadModules>>;

describe('Unified Dual-<audio> Gapless + 1-Track Prebuffer integration through player.ts', () => {
  let m: Mods;
  let blobSeq = 0;
  let revokeSpy: ReturnType<typeof vi.fn>;
  let fetchSpy: ReturnType<typeof vi.fn>;
  let decodeAudioDataSpy: ReturnType<typeof vi.fn<(...args: unknown[]) => unknown>>;
  let audioContextCount = 0;
  let onNetworkRetry: ReturnType<typeof vi.fn<(positionMs?: number) => void>>;

  class FakeAudioContext {
    state: AudioContextState = 'running';
    currentTime = 10;
    destination = {};
    constructor() {
      audioContextCount += 1;
    }
    createOscillator = vi.fn(() => ({
      frequency: { value: 0 },
      type: 'sine',
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
      disconnect: vi.fn(),
    }));
    createGain = vi.fn(() => ({
      gain: {
        value: 1,
        cancelScheduledValues: vi.fn(),
        setValueAtTime: vi.fn(),
        linearRampToValueAtTime: vi.fn(),
      },
      connect: vi.fn(),
      disconnect: vi.fn(),
    }));
    decodeAudioData = (...args: unknown[]) => decodeAudioDataSpy(...args);
    resume = vi.fn(async () => {
      this.state = 'running';
    });
    close = vi.fn(async () => {
      this.state = 'closed';
    });
    addEventListener = vi.fn();
    removeEventListener = vi.fn();
  }

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-26T12:00:00Z'));
    vi.clearAllMocks();
    vi.resetModules();
    localStorage.removeItem('chromatix_pause_lock_v1');

    createdElements = [];
    blobSeq = 0;
    audioContextCount = 0;
    decodeAudioDataSpy = vi.fn();

    const createObjectURLSpy = vi.fn(() => `blob:http://localhost/prebuf-${++blobSeq}`);
    revokeSpy = vi.fn();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: createObjectURLSpy, revokeObjectURL: revokeSpy }));
    fetchSpy = vi.fn(async () => makeAudioResponse(4096, 'audio/flac'));
    vi.stubGlobal('fetch', fetchSpy);
    vi.stubGlobal('AudioContext', FakeAudioContext);
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });

    m = await loadModules();
    onNetworkRetry = vi.fn<(positionMs?: number) => void>();
    m.player.init({
      volumeLevel: 80,
      volumeMuted: false,
      onLoadStart: vi.fn(),
      onCanPlay: vi.fn(),
      onEnded: vi.fn(),
      onError: vi.fn(),
    });
    m.player.setNetworkRecoveryHandlers({ retry: onNetworkRetry, reclassified: vi.fn() });
  });

  afterEach(() => {
    m.player.unload();
    m.stall.resetNetworkStallMemory();
    m.watchdog.resetWatchdog();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
  });

  const findStandbyFor = (playableSrc: string, activeEl: HTMLAudioElement | null): MockHTMLAudioElement | undefined =>
    createdElements.find((el) => el !== (activeEl as unknown) && !el.loop && el.src === playableSrc);

  test('Unified 4-track FLAC album chain: zero decodeAudioData, single AudioContext, non-clipping pre-start + natural EOF promotion, offline continuity', async () => {
    const t1 = { src: 'https://music.example.invalid/album-t1.flac', codec: 'flac', duration: 3000 };
    const t2 = { src: 'https://music.example.invalid/album-t2.flac', codec: 'flac', duration: 4000 };
    const t3 = { src: 'https://music.example.invalid/album-t3.flac', codec: 'flac', duration: 5000 };
    const t4 = { src: 'https://music.example.invalid/album-t4.flac', codec: 'flac', duration: 6000 };
    const queue = [t1, t2, t3, t4];

    let currentIndex = 0;
    const advances: number[] = [];
    m.player.setTrackEndedCallback(() => {
      currentIndex += 1;
      advances.push(currentIndex);
      if (currentIndex < queue.length) {
        m.player.setAdvanceLatchKey(`${currentIndex}:${currentIndex}`);
        m.player.loadTrack(queue[currentIndex], 0, true);
        m.player.setUpcomingTracks(queue[currentIndex], queue.slice(currentIndex + 1));
      }
    });

    // Track 1 plays on Element A; once buffered, ONLY Track +1 (t2) pre-buffers into a local Blob
    m.player.loadTrack(t1, 0, true);
    const el1 = m.player.getCurrentPlayerElement() as unknown as RemoteEl;
    el1.duration = 3.0;
    el1.paused = false;
    el1.readyState = 4;
    el1.buffered = makeTimeRanges([[0, 3]]);

    const nowSpyFull = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
    m.player.setUpcomingTracks(t1, [t2, t3, t4]);
    nowSpyFull.mockRestore();
    await flushMicrotasks(30);

    // Fixed 1-track prebuffer: ONLY Track 2 fetched
    expect(m.prebuffer.hasPrebufferedTrack(t2.src)).toBe(true);
    expect(m.prebuffer.hasPrebufferedTrack(t3.src)).toBe(false);
    expect(m.prebuffer.hasPrebufferedTrack(t4.src)).toBe(false);

    // Track 1 is short (3s <= 15s), so standby B is primed immediately with t2's local Blob
    const t2Blob = m.prebuffer.getPlayableSrc(t2.src);
    expect(t2Blob.startsWith('blob:')).toBe(true);
    const el2 = findStandbyFor(t2Blob, m.player.getCurrentPlayerElement());
    expect(el2).toBeDefined();
    expect(el2!.preload).toBe('auto');
    expect(el2!.paused).toBe(true);
    // Simulate browser resolving Track 2's decoded duration when standby loads
    el2!.duration = 4.0;

    // At 100ms before FLAC EOF (> 65ms FLAC lead): precision monitor armed, Track 2 NOT pre-started yet
    el1.currentTime = 2.9;
    m.player.maybeWarmStartNext();
    expect(m.gapless.isNearEndMonitoring()).toBe(true);
    expect(m.gapless.isGaplessPrestarted()).toBe(false);
    expect(el2!.paused).toBe(true);

    // At 60ms before FLAC EOF (<= 65ms FLAC lead): Track 2 pre-starts, Track 1 is NOT cut off or paused!
    el1.currentTime = 2.94;
    m.player.maybeWarmStartNext();
    await flushMicrotasks(10);

    expect(m.gapless.isGaplessPrestartedFor(t2.src)).toBe(true);
    expect(el2!.paused).toBe(false);
    // Track 1 STILL playing all the way to natural `ended` — 0 samples chopped!
    expect(el1.paused).toBe(false);
    expect(m.player.getCurrentPlayerElement()).toBe(el1 as unknown as HTMLAudioElement);
    expect(advances).toEqual([]);

    // 60ms later Track 1 finishes naturally and emits `ended` -> promotes already-playing el2 seamlessly!
    const el1LoadSpy = vi.spyOn(el1, 'load');
    const el2LoadSpy = vi.spyOn(el2!, 'load');
    el1.currentTime = 3.0;
    el1.ended = true;
    el1.paused = true;
    el1.mockTriggerEvent('ended');
    await flushMicrotasks(30);

    expect(advances).toEqual([1]);
    expect(m.player.getCurrentPlayerElement()).toBe(el2 as unknown as HTMLAudioElement);
    expect(m.player.isActiveSourceLocal()).toBe(true);
    expect(el2!.paused).toBe(false);
    // Newly promoted Track 2 was NEVER reloaded!
    expect(el2LoadSpy).not.toHaveBeenCalled();
    // Finished Track 1 was NOT loaded during the seam (only later once t3 buffered & primed for short Track 2)
    expect(el1LoadSpy.mock.calls.length).toBeLessThanOrEqual(1);

    // Track 3 pre-buffered immediately (short 4s Track 2), primed on standby el1
    el2!.duration = 4.0;
    el2!.readyState = 4;
    expect(m.prebuffer.hasPrebufferedTrack(t3.src)).toBe(true);
    expect(m.prebuffer.hasPrebufferedTrack(t4.src)).toBe(false);
    const t3Blob = m.prebuffer.getPlayableSrc(t3.src);
    expect(el1.src).toBe(t3Blob);
    el1.ended = false;
    el1.readyState = 4;

    // Cut network completely (border roaming / cellular dead zone)!
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    window.dispatchEvent(new Event('offline'));
    expect(m.stall.isNetworkStallActive()).toBe(false);

    // Watchdog ticks while local Blob plays Track 2 offline -> never stalls or reloads
    el2!.currentTime = 1.5;
    vi.advanceTimersByTime(1500);
    m.player.runBackgroundPlaybackTick();
    el2!.currentTime = 3.0;
    vi.advanceTimersByTime(1500);
    m.player.runBackgroundPlaybackTick();
    expect(m.player.isStallRecoveryActive()).toBe(false);
    expect(onNetworkRetry).not.toHaveBeenCalled();

    // Track 2 -> Track 3 offline gapless transition with ZERO fetches!
    const fetchesBeforeOffline = fetchSpy.mock.calls.length;
    el2!.currentTime = 3.94;
    m.player.maybeWarmStartNext();
    await flushMicrotasks(10);
    expect(el1.paused).toBe(false);
    expect(el2!.paused).toBe(false);

    el2!.currentTime = 4.0;
    el2!.ended = true;
    el2!.paused = true;
    el2!.mockTriggerEvent('ended');
    await flushMicrotasks(20);

    expect(advances).toEqual([1, 2]);
    expect(m.player.getCurrentPlayerElement()).toBe(el1 as unknown as HTMLAudioElement);
    expect(m.player.isActiveSourceLocal()).toBe(true);
    expect(fetchSpy.mock.calls.length).toBe(fetchesBeforeOffline);

    // Architectural guarantees: ZERO decodeAudioData() calls and at most ONE AudioContext (keep-alive)!
    expect(decodeAudioDataSpy).not.toHaveBeenCalled();
    expect(audioContextCount).toBeLessThanOrEqual(1);
    expect(m.player.getGaplessSnapshot().mode).toBe('dual-audio');
    expect(m.player.getGaplessSnapshot().transitionsCount).toBe(2);
  });

  test('3-second post-switch quiet settle window delays background prebuffer on normal tracks without delaying short tracks or pause', async () => {
    const t1 = { src: 'https://music.example.invalid/long1.flac', codec: 'flac', duration: 240_000 };
    const t2 = { src: 'https://music.example.invalid/long2.flac', codec: 'flac', duration: 240_000 };
    const t3 = { src: 'https://music.example.invalid/long3.flac', codec: 'flac', duration: 240_000 };

    // Prebuffer t2 while paused (0ms settle delay when paused!)
    m.player.loadTrack(t1, 0, false);
    m.player.setUpcomingTracks(t1, [t2, t3]);
    await flushMicrotasks(25);
    expect(m.prebuffer.hasPrebufferedTrack(t2.src)).toBe(true);

    // Start playing local pre-buffered t2 (240s > 15s) -> 3s quiet settle window holds back t3 fetch!
    fetchSpy.mockClear();
    m.player.loadTrack(t2, 0, true);
    m.player.setUpcomingTracks(t2, [t3]);
    await flushMicrotasks(20);

    expect(m.player.isActiveSourceLocal()).toBe(true);
    expect(m.prebuffer.isPrebufferYielded()).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();

    // At 2.5s (< 3.0s settle): STILL quiet!
    vi.advanceTimersByTime(2500);
    await flushMicrotasks(10);
    expect(fetchSpy).not.toHaveBeenCalled();

    // At 3.0s settle expiry: background prebuffer calmly starts fetching t3
    vi.advanceTimersByTime(600);
    await flushMicrotasks(30);
    expect(m.prebuffer.isPrebufferYielded()).toBe(false);
    expect(m.prebuffer.hasPrebufferedTrack(t3.src)).toBe(true);

    // Mid-song (remaining = 237s > 10s): standby holds t3's local Blob with preload='none' (no wasted decoder!)
    const t3Blob = m.prebuffer.getPlayableSrc(t3.src);
    const activeEl = m.player.getCurrentPlayerElement() as unknown as RemoteEl;
    activeEl.duration = 240;
    const standby = findStandbyFor(t3Blob, m.player.getCurrentPlayerElement());
    expect(standby).toBeDefined();
    expect(standby!.preload).toBe('none');

    // Inside final 10s (remaining = 9s <= 10s): standby primes automatically (`preload='auto'` + `load()`)!
    const standbyLoadSpy = vi.spyOn(standby!, 'load');
    activeEl.currentTime = 231;
    m.player.maybeWarmStartNext();
    expect(standby!.preload).toBe('auto');
    expect(standbyLoadSpy).toHaveBeenCalledTimes(1);
  });

  test('Codec-aware lead timing distinguishes FLAC (65ms) from MP3 (116ms) even on extensionless URLs', async () => {
    const flacTrack = { src: 'https://music.example.invalid/library/parts/100/file', codec: 'flac', duration: 10_000 };
    const mp3Track = { src: 'https://music.example.invalid/library/parts/101/file', codec: 'mp3', duration: 10_000 };
    const nextTrack = { src: 'https://music.example.invalid/library/parts/102/file', codec: 'flac', duration: 10_000 };

    // FLAC: at 90ms remaining -> NOT pre-started (lead = 65ms)
    m.player.loadTrack(flacTrack, 0, true);
    const elA = m.player.getCurrentPlayerElement() as unknown as RemoteEl;
    elA.duration = 10;
    elA.paused = false;
    elA.readyState = 4;
    elA.buffered = makeTimeRanges([[0, 10]]);
    m.player.setUpcomingTracks(flacTrack, [nextTrack]);
    await flushMicrotasks(25);

    elA.currentTime = 9.91; // 90ms left
    m.player.maybeWarmStartNext();
    expect(m.gapless.isGaplessPrestarted()).toBe(false);

    elA.currentTime = 9.94; // 60ms left <= 65ms
    m.player.maybeWarmStartNext();
    expect(m.gapless.isGaplessPrestartedFor(nextTrack.src)).toBe(true);
    expect(m.gapless.getPrestartedInfo()?.leadMs).toBe(65);

    // MP3: at 90ms remaining -> ALREADY pre-started (lead = 116ms)
    m.player.loadTrack(mp3Track, 0, true);
    const elCur = m.player.getCurrentPlayerElement() as unknown as RemoteEl;
    elCur.duration = 10;
    elCur.paused = false;
    elCur.readyState = 4;
    elCur.buffered = makeTimeRanges([[0, 10]]);
    m.player.setUpcomingTracks(mp3Track, [nextTrack]);
    await flushMicrotasks(25);

    elCur.currentTime = 9.91; // 90ms left <= 116ms
    m.player.maybeWarmStartNext();
    expect(m.gapless.isGaplessPrestartedFor(nextTrack.src)).toBe(true);
    expect(m.gapless.getPrestartedInfo()?.leadMs).toBe(116);
  });

  test('Pause or seek during the pre-start overlap window cleanly cancels and rewinds standby without audio leak', async () => {
    const t1 = { src: 'https://music.example.invalid/s1.flac', codec: 'flac', duration: 10_000 };
    const t2 = { src: 'https://music.example.invalid/s2.flac', codec: 'flac', duration: 10_000 };

    m.player.loadTrack(t1, 0, true);
    const el1 = m.player.getCurrentPlayerElement() as unknown as RemoteEl;
    el1.duration = 10;
    el1.paused = false;
    el1.readyState = 4;
    el1.buffered = makeTimeRanges([[0, 10]]);
    m.player.setUpcomingTracks(t1, [t2]);
    await flushMicrotasks(25);

    const t2Blob = m.prebuffer.getPlayableSrc(t2.src);
    const standby = findStandbyFor(t2Blob, m.player.getCurrentPlayerElement())!;

    // Trigger pre-start at 50ms before EOF
    el1.currentTime = 9.95;
    m.player.maybeWarmStartNext();
    await flushMicrotasks(5);
    expect(m.gapless.isGaplessPrestartedFor(t2.src)).toBe(true);
    expect(standby.paused).toBe(false);

    // User seeks backward to 4.0s -> standby pauses & rewinds to 0, prestart cancelled
    standby.currentTime = 0.03;
    m.player.setProgress(4000);
    expect(m.gapless.isGaplessPrestarted()).toBe(false);
    expect(standby.paused).toBe(true);
    expect(standby.currentTime).toBe(0);

    // Advance naturally toward EOF, re-enter pre-start window, then user hits Pause -> BOTH elements pause, watchdog disarmed
    el1.currentTime = 9.0;
    el1.mockTriggerEvent('timeupdate');
    el1.currentTime = 9.95;
    m.player.maybeWarmStartNext();
    await flushMicrotasks(5);
    expect(m.gapless.isGaplessPrestartedFor(t2.src)).toBe(true);
    expect(standby.paused).toBe(false);

    m.player.pause('user');
    expect(m.player.isManualPause()).toBe(true);
    expect(m.gapless.isGaplessPrestarted()).toBe(false);
    expect(el1.paused).toBe(true);
    expect(standby.paused).toBe(true);
    expect(standby.currentTime).toBe(0);

    // HardStop revokes every prebuffer blob URL and keeps saved position
    m.player.hardStop();
    expect(m.prebuffer.getPrebufferStats().cachedCount).toBe(0);
    expect(revokeSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
    expect(m.player.getPlaybackProgressMs()).toBeCloseTo(9950, -1);
  });

  test('Repeat-1 loops the same track gaplessly across dual <audio> elements', async () => {
    const t1 = { src: 'https://music.example.invalid/loop.flac', codec: 'flac', duration: 8_000 };
    const advances: number[] = [];

    m.player.setTrackEndedCallback(() => {
      advances.push(advances.length + 1);
      m.player.setAdvanceLatchKey(`repeat:${advances.length}`);
      m.player.loadTrack(t1, 0, true);
      m.player.setUpcomingTracks(t1, [t1]);
    });

    m.player.loadTrack(t1, 0, true);
    const elA = m.player.getCurrentPlayerElement() as unknown as RemoteEl;
    elA.duration = 8;
    elA.paused = false;
    elA.readyState = 4;
    elA.buffered = makeTimeRanges([[0, 8]]);
    m.player.setUpcomingTracks(t1, [t1]);
    await flushMicrotasks(25);

    const t1Blob = m.prebuffer.getPlayableSrc(t1.src);
    const elB = findStandbyFor(t1Blob, m.player.getCurrentPlayerElement())!;
    expect(elB).toBeDefined();
    expect(elB.preload).toBe('auto');

    // Pre-start elB at 50ms before EOF while elA finishes naturally
    elA.currentTime = 7.95;
    m.player.maybeWarmStartNext();
    await flushMicrotasks(10);
    expect(m.gapless.isGaplessPrestartedFor(t1.src)).toBe(true);
    expect(elB.paused).toBe(false);

    // elA finishes -> promotes elB seamlessly without restarting elB
    const elBLoadSpy = vi.spyOn(elB, 'load');
    elA.currentTime = 8.0;
    elA.ended = true;
    elA.paused = true;
    elA.mockTriggerEvent('ended');
    await flushMicrotasks(20);

    expect(advances).toEqual([1]);
    expect(m.player.getCurrentPlayerElement()).toBe(elB as unknown as HTMLAudioElement);
    expect(elB.paused).toBe(false);
    expect(elBLoadSpy).not.toHaveBeenCalled();
  });

  test('Hidden Tesla EOF fallback promotes pre-started standby if `ended` is dropped, and disabling gapless suppresses pre-start', async () => {
    const t1 = { src: 'https://music.example.invalid/h1.flac', codec: 'flac', duration: 6_000 };
    const t2 = { src: 'https://music.example.invalid/h2.flac', codec: 'flac', duration: 6_000 };
    const advances: number[] = [];

    m.player.setTrackEndedCallback(() => {
      advances.push(advances.length + 1);
    });

    // When gapless is disabled, standby pre-buffers & primes, but never pre-starts early
    m.player.setGaplessEnabled(false);
    m.player.loadTrack(t1, 0, true);
    const el1 = m.player.getCurrentPlayerElement() as unknown as RemoteEl;
    el1.duration = 6;
    el1.paused = false;
    el1.readyState = 4;
    el1.buffered = makeTimeRanges([[0, 6]]);
    m.player.setUpcomingTracks(t1, [t2]);
    await flushMicrotasks(25);

    el1.currentTime = 5.95;
    m.player.maybeWarmStartNext();
    expect(m.gapless.isGaplessPrestarted()).toBe(false);

    // Re-enable gapless in hidden tab -> pre-starts within 120ms hidden FLAC lead
    m.player.setGaplessEnabled(true);
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    el1.currentTime = 5.9; // 100ms remaining <= 120ms hidden FLAC lead
    m.player.maybeWarmStartNext();
    await flushMicrotasks(10);
    expect(m.gapless.isGaplessPrestartedFor(t2.src)).toBe(true);
    expect(advances).toEqual([]);

    // Simulate hidden Chromium dropping `ended` -> EOF fallback promotes cleanly after grace period
    vi.advanceTimersByTime(100 + m.gapless.GAPLESS_PROMOTION_FALLBACK_GRACE_MS + 20);
    expect(advances).toEqual([1]);
    expect(m.gapless.isGaplessPrestarted()).toBe(false);
    expect(m.player.isActiveSourceLocal()).toBe(true);
  });

  test('Active remote stream has bandwidth priority: no standby double-download and prebuffer waits for buffer lead', async () => {
    const t1 = { src: 'https://music.example.invalid/t1.flac', duration: 180_000 };
    const t2 = { src: 'https://music.example.invalid/t2.flac', duration: 180_000 };
    const t3 = { src: 'https://music.example.invalid/t3.flac', duration: 180_000 };

    m.player.loadTrack(t1, 0, true);
    const audioEl = m.player.getCurrentPlayerElement() as unknown as RemoteEl;
    audioEl.duration = 180;
    audioEl.currentTime = 1;
    audioEl.readyState = 3; // HAVE_FUTURE_DATA
    audioEl.buffered = makeTimeRanges([[0, 3]]); // only 2s buffered ahead
    audioEl.paused = false;

    m.player.setUpcomingTracks(t1, [t2, t3]);
    await flushMicrotasks(20);

    // Prebuffer yields while active remote track only has 2s buffered
    expect(m.prebuffer.isPrebufferYielded()).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();

    // First timeupdate / maybeWarmStartNext must NOT assign remote URL to standby <audio>
    audioEl.mockTriggerEvent('timeupdate');
    m.player.maybeWarmStartNext();
    expect(createdElements.some((el) => el !== audioEl && el.src === t2.src)).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Even a large forward buffer does not release pre-buffering while the browser is still
    // loading and the active remote track is not buffered to its end
    const nowSpy1 = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
    audioEl.readyState = 4;
    audioEl.networkState = 2; // NETWORK_LOADING
    audioEl.buffered = makeTimeRanges([[0, 90]]);
    audioEl.mockTriggerEvent('progress');
    await flushMicrotasks(30);
    expect(m.prebuffer.isPrebufferYielded()).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Once the active remote track is buffered to its end, prebuffer starts and buffers ONLY Track +1 (t2)
    audioEl.buffered = makeTimeRanges([[0, 180]]);
    audioEl.mockTriggerEvent('progress');
    nowSpy1.mockRestore();
    await flushMicrotasks(30);

    expect(m.prebuffer.isPrebufferYielded()).toBe(false);
    expect(m.prebuffer.hasPrebufferedTrack(t2.src)).toBe(true);
    expect(m.prebuffer.hasPrebufferedTrack(t3.src)).toBe(false);
    const t2BlobUrl = m.prebuffer.getPlayableSrc(t2.src);
    expect(t2BlobUrl.startsWith('blob:')).toBe(true);
    expect(createdElements.some((el) => el !== audioEl && el.src === t2BlobUrl)).toBe(true);
  });

  test('Waiting/stalled on active remote stream immediately aborts in-flight prebuffer fetch and resumes after recovery', async () => {
    const t1 = { src: 'https://music.example.invalid/t1.flac', duration: 180_000 };
    const t2 = { src: 'https://music.example.invalid/t2.flac', duration: 180_000 };
    const t3 = { src: 'https://music.example.invalid/t3.flac', duration: 180_000 };

    const signals: AbortSignal[] = [];
    let callCount = 0;
    fetchSpy.mockImplementation((_url: string, init?: RequestInit) => {
      callCount += 1;
      if (init?.signal) signals.push(init.signal);
      if (callCount === 1) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        });
      }
      return Promise.resolve(makeAudioResponse(4096));
    });

    m.player.loadTrack(t1, 0, true);
    const audioEl = m.player.getCurrentPlayerElement() as unknown as RemoteEl;
    audioEl.duration = 180;
    audioEl.currentTime = 5;
    audioEl.readyState = 4;
    audioEl.buffered = makeTimeRanges([[0, 180]]);
    audioEl.paused = false;

    const nowSpyFull = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
    m.player.setUpcomingTracks(t1, [t2, t3]);
    nowSpyFull.mockRestore();
    await flushMicrotasks(5);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(signals[0]?.aborted).toBe(false);

    // Active remote stream hits 'waiting' -> in-flight prebuffer fetch is aborted immediately
    audioEl.readyState = 2;
    audioEl.buffered = makeTimeRanges([[0, 5]]);
    audioEl.mockTriggerEvent('waiting');
    await flushMicrotasks(10);

    expect(m.prebuffer.isPrebufferYielded()).toBe(true);
    expect(signals[0]?.aborted).toBe(true);
    expect(createdElements.some((el) => el !== audioEl && el.src === t2.src)).toBe(false);

    // Active stream recovers and holds stable past min hold window -> prebuffer resumes without 15s failure backoff
    const nowSpy2 = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
    audioEl.readyState = 4;
    audioEl.buffered = makeTimeRanges([[0, 180]]);
    audioEl.mockTriggerEvent('playing');
    nowSpy2.mockRestore();
    await flushMicrotasks(30);

    expect(m.prebuffer.isPrebufferYielded()).toBe(false);
    expect(m.prebuffer.hasPrebufferedTrack(t2.src)).toBe(true);
    expect(m.prebuffer.hasPrebufferedTrack(t3.src)).toBe(false);
  });

  test('Manual pause allows pre-buffering 1 upcoming track even when current track was not yet buffered', async () => {
    const t1 = { src: 'https://music.example.invalid/t1.flac', duration: 180_000 };
    const t2 = { src: 'https://music.example.invalid/t2.flac', duration: 180_000 };
    const t3 = { src: 'https://music.example.invalid/t3.flac', duration: 180_000 };

    m.player.loadTrack(t1, 0, true);
    const audioEl = m.player.getCurrentPlayerElement() as unknown as RemoteEl;
    audioEl.duration = 180;
    audioEl.currentTime = 0;
    audioEl.readyState = 1;
    audioEl.buffered = makeTimeRanges([]);
    audioEl.paused = false;

    m.player.setUpcomingTracks(t1, [t2, t3]);
    await flushMicrotasks(15);

    expect(m.prebuffer.isPrebufferYielded()).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();

    // User pauses -> no active-stream contention, so Track +1 buffers right away (never Track +2)
    m.player.pause('user');
    await flushMicrotasks(30);

    expect(m.prebuffer.isPrebufferYielded()).toBe(false);
    expect(m.prebuffer.hasPrebufferedTrack(t2.src)).toBe(true);
    expect(m.prebuffer.hasPrebufferedTrack(t3.src)).toBe(false);
    expect(m.prebuffer.getPrebufferStats().cachedCount).toBe(1);
  });

  test('Initial load race: prebuffer stays yielded right after load() while the remote element is still at readyState 0', async () => {
    const t1 = { src: 'https://music.example.invalid/t1.flac', duration: 180_000 };
    const t2 = { src: 'https://music.example.invalid/t2.flac', duration: 180_000 };

    m.player.loadTrack(t1, 0, true);
    const audioEl = m.player.getCurrentPlayerElement() as unknown as RemoteEl;
    audioEl.duration = 180;
    audioEl.currentTime = 0;
    audioEl.readyState = 0;
    audioEl.networkState = 2;
    audioEl.buffered = makeTimeRanges([[0, 180]]);

    m.player.setUpcomingTracks(t1, [t2]);
    await flushMicrotasks(20);
    expect(m.prebuffer.isPrebufferYielded()).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();

    audioEl.mockTriggerEvent('loadstart');
    await flushMicrotasks(20);
    expect(m.prebuffer.isPrebufferYielded()).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  test('Long-track fallback: prebuffer starts only when the browser stopped loading and >= 60s are buffered, pauses below 30s or when loading resumes', async () => {
    const t1 = { src: 'https://music.example.invalid/t1.flac', duration: 3_600_000 };
    const t2 = { src: 'https://music.example.invalid/t2.flac', duration: 180_000 };

    m.player.loadTrack(t1, 0, true);
    const audioEl = m.player.getCurrentPlayerElement() as unknown as RemoteEl;
    audioEl.duration = 3600;
    audioEl.currentTime = 10;
    audioEl.readyState = 4;
    audioEl.paused = false;
    audioEl.networkState = 2; // NETWORK_LOADING
    audioEl.buffered = makeTimeRanges([[0, 200]]);

    m.player.setUpcomingTracks(t1, [t2]);
    await flushMicrotasks(20);
    expect(m.prebuffer.isPrebufferYielded()).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Browser capped its buffer and went idle, but only 50s ahead -> still yields
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
    audioEl.networkState = 1; // NETWORK_IDLE
    audioEl.buffered = makeTimeRanges([[0, 60]]);
    audioEl.mockTriggerEvent('suspend');
    await flushMicrotasks(20);
    expect(m.prebuffer.isPrebufferYielded()).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Idle with >= 60s ahead -> fallback releases pre-buffering
    audioEl.buffered = makeTimeRanges([[0, 75]]);
    audioEl.mockTriggerEvent('suspend');
    nowSpy.mockRestore();
    await flushMicrotasks(30);
    expect(m.prebuffer.isPrebufferYielded()).toBe(false);
    expect(m.prebuffer.hasPrebufferedTrack(t2.src)).toBe(true);

    // Dropping below 30s forward buffer yields again
    audioEl.currentTime = 50; // 25s ahead
    audioEl.mockTriggerEvent('progress');
    expect(m.prebuffer.isPrebufferYielded()).toBe(true);
  });

  test('CORS / fetch failure falls back cleanly to direct remote standby <audio> gapless priming near track end', async () => {
    fetchSpy.mockRejectedValue(new TypeError('CORS blocked'));

    const t1 = { src: 'https://music.example.invalid/cors1.flac', codec: 'flac', duration: 180_000 };
    const t2 = { src: 'https://music.example.invalid/cors2.flac', codec: 'flac', duration: 180_000 };

    m.player.loadTrack(t1, 0, true);
    const el1 = m.player.getCurrentPlayerElement() as unknown as RemoteEl;
    el1.duration = 180;
    el1.currentTime = 10;
    el1.readyState = 4;
    el1.paused = false;
    el1.buffered = makeTimeRanges([[0, 180]]);

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
    m.player.setUpcomingTracks(t1, [t2]);
    nowSpy.mockRestore();
    await flushMicrotasks(25);

    // Prebuffer failed -> standby receives remote URL deferred (`preload='none'`) while mid-song
    const standby = findStandbyFor(t2.src, m.player.getCurrentPlayerElement());
    expect(standby).toBeDefined();
    expect(standby!.preload).toBe('none');

    // Inside last 15s (remote prime threshold): standby primes automatically (`preload='auto'`)
    el1.currentTime = 166;
    m.player.maybeWarmStartNext();
    expect(standby!.preload).toBe('auto');

    // Inside last 65ms: pre-starts cleanly!
    el1.currentTime = 179.95;
    m.player.maybeWarmStartNext();
    await flushMicrotasks(10);
    expect(m.gapless.isGaplessPrestartedFor(t2.src)).toBe(true);
    expect(standby!.paused).toBe(false);
  });
});
