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
    localStorage.removeItem('chromatix:gapless-adaptive-lead-v1');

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

    // At 60ms before FLAC EOF (> 15ms local-Blob FLAC lead): precision monitor armed, Track 2 NOT pre-started yet
    el1.currentTime = 2.94;
    m.player.maybeWarmStartNext();
    expect(m.gapless.isNearEndMonitoring()).toBe(true);
    expect(m.gapless.isGaplessPrestarted()).toBe(false);
    expect(el2!.paused).toBe(true);

    // At 12ms before FLAC EOF (<= 15ms local-Blob FLAC lead): Track 2 pre-starts, Track 1 is NOT cut off or paused!
    el1.currentTime = 2.988;
    m.player.maybeWarmStartNext();
    await flushMicrotasks(10);

    expect(m.gapless.isGaplessPrestartedFor(t2.src)).toBe(true);
    expect(m.gapless.getPrestartedInfo()?.leadMs).toBe(15);
    expect(m.gapless.getPrestartedInfo()?.isLocalBlob).toBe(true);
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
    el2!.currentTime = 3.988;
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

    // Inside final 10s (remaining = 9s <= 10s): standby already has the local Blob at rs=4, t=0
    // so it switches preload to 'auto' WITHOUT firing a redundant load() (no abort/emptied churn)!
    const standbyLoadSpy = vi.spyOn(standby!, 'load');
    activeEl.currentTime = 231;
    m.player.maybeWarmStartNext();
    expect(standby!.preload).toBe('auto');
    expect(standbyLoadSpy).not.toHaveBeenCalled();
  });

  test('Avoids redundant standby.load() for an already-loaded local Blob, but still loads when readyState < HAVE_FUTURE_DATA, ended, error, or non-zero currentTime', async () => {
    const t1 = { src: 'https://music.example.invalid/dbl1.flac', codec: 'flac', duration: 240_000 };
    const t2 = { src: 'https://music.example.invalid/dbl2.flac', codec: 'flac', duration: 240_000 };

    m.player.loadTrack(t1, 0, true);
    const activeEl = m.player.getCurrentPlayerElement() as unknown as RemoteEl;
    activeEl.duration = 240;
    activeEl.currentTime = 10;
    activeEl.readyState = 4;
    activeEl.paused = false;
    activeEl.buffered = makeTimeRanges([[0, 240]]);

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
    m.player.setUpcomingTracks(t1, [t2]);
    nowSpy.mockRestore();
    await flushMicrotasks(25);

    const t2Blob = m.prebuffer.getPlayableSrc(t2.src);
    const standby = findStandbyFor(t2Blob, m.player.getCurrentPlayerElement())!;
    expect(standby).toBeDefined();
    expect(standby.preload).toBe('none');

    // Case 1: browser eagerly loaded the RAM Blob to rs=4 at t=0 -> entering 10s window skips load()
    standby.readyState = 4;
    standby.ended = false;
    standby.currentTime = 0;
    const loadSpy = vi.spyOn(standby, 'load');
    activeEl.currentTime = 231;
    m.player.maybeWarmStartNext();
    expect(standby.preload).toBe('auto');
    expect(loadSpy).not.toHaveBeenCalled();

    // Case 2: browser respected preload='none' (readyState=0) -> entering 10s window MUST call load()
    standby.preload = 'none';
    standby.readyState = 0;
    m.player.maybeWarmStartNext();
    expect(standby.preload).toBe('auto');
    expect(loadSpy).toHaveBeenCalledTimes(1);

    // Case 3: standby ended=true -> MUST call load()
    standby.readyState = 4;
    standby.ended = true;
    m.player.maybeWarmStartNext();
    expect(loadSpy).toHaveBeenCalledTimes(2);

    // Case 4: standby has an error -> MUST call load()
    standby.ended = false;
    (standby as any).error = { code: 3 };
    m.player.maybeWarmStartNext();
    expect(loadSpy).toHaveBeenCalledTimes(3);

    // Case 5: standby has non-zero currentTime (0.1s) when entering the 10s prime window -> MUST call load()
    (standby as any).error = null;
    activeEl.currentTime = 100; // mid-song so setNextTrack leaves standby unprimed (preload='none')
    m.player.setNextTrack(null);
    m.player.setNextTrack(t2);
    standby.readyState = 4;
    standby.ended = false;
    standby.currentTime = 0.1;
    const callsBeforeNonZero = loadSpy.mock.calls.length;
    activeEl.currentTime = 231;
    m.player.maybeWarmStartNext();
    expect(loadSpy).toHaveBeenCalledTimes(callsBeforeNonZero + 1);
  });

  test('Defers evicting the previous local Blob across ended until the 3s post-switch settle completes (unless budget is exceeded)', async () => {
    const t1 = { src: 'https://music.example.invalid/settle1.flac', codec: 'flac', duration: 240_000 };
    const t2 = { src: 'https://music.example.invalid/settle2.flac', codec: 'flac', duration: 240_000 };
    const t3 = { src: 'https://music.example.invalid/settle3.flac', codec: 'flac', duration: 240_000 };
    const t4 = { src: 'https://music.example.invalid/settle4.flac', codec: 'flac', duration: 240_000 };
    const queue = [t1, t2, t3, t4];

    let idx = 1; // start from pre-buffered t2
    m.player.setTrackEndedCallback(() => {
      idx += 1;
      if (idx < queue.length) {
        m.player.setAdvanceLatchKey(`${idx}:${idx}`);
        m.player.loadTrack(queue[idx], 0, true);
        m.player.setUpcomingTracks(queue[idx], queue.slice(idx + 1));
      }
    });

    // Prebuffer t2 while paused on t1
    m.player.loadTrack(t1, 0, false);
    m.player.setUpcomingTracks(t1, [t2, t3, t4]);
    await flushMicrotasks(25);
    expect(m.prebuffer.hasPrebufferedTrack(t2.src)).toBe(true);

    // Play t2 (local Blob, 240s), let 3s settle expire so t3 prebuffers into RAM too
    m.player.loadTrack(t2, 0, true);
    m.player.setUpcomingTracks(t2, [t3, t4]);
    vi.advanceTimersByTime(3100);
    await flushMicrotasks(30);

    expect(m.prebuffer.hasPrebufferedTrack(t2.src)).toBe(true);
    expect(m.prebuffer.hasPrebufferedTrack(t3.src)).toBe(true);

    const el2 = m.player.getCurrentPlayerElement() as unknown as RemoteEl;
    el2.duration = 240;
    el2.paused = false;
    el2.readyState = 4;
    const t3Blob = m.prebuffer.getPlayableSrc(t3.src);
    const el3 = findStandbyFor(t3Blob, m.player.getCurrentPlayerElement())!;
    el3.duration = 240;
    el3.readyState = 4;
    el3.ended = false;
    el3.currentTime = 0;

    // Prestart t3 inside the 15ms local FLAC lead and let t2 finish naturally with `ended`
    revokeSpy.mockClear();
    fetchSpy.mockClear();
    el2.currentTime = 239.988; // 12ms left <= 15ms
    m.player.maybeWarmStartNext();
    await flushMicrotasks(10);
    expect(m.gapless.isGaplessPrestartedFor(t3.src)).toBe(true);

    el2.currentTime = 240;
    el2.ended = true;
    el2.paused = true;
    el2.mockTriggerEvent('ended');
    await flushMicrotasks(25);

    // Right on the `ended` transition tick: ZERO eviction, ZERO revokeObjectURL, ZERO fetch!
    expect(m.player.getCurrentPlayerElement()).toBe(el3 as unknown as HTMLAudioElement);
    expect(revokeSpy).not.toHaveBeenCalled();
    expect(m.prebuffer.hasPrebufferedTrack(t2.src)).toBe(true);
    expect(m.prebuffer.hasPrebufferedTrack(t3.src)).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Still untouched at 2.5s (< 3.0s settle window)
    vi.advanceTimersByTime(2500);
    await flushMicrotasks(10);
    expect(revokeSpy).not.toHaveBeenCalled();
    expect(m.prebuffer.hasPrebufferedTrack(t2.src)).toBe(true);
    expect(fetchSpy).not.toHaveBeenCalled();

    // At 3.0s post-switch-settle: t2 is cleanly evicted and t4 starts pre-buffering
    vi.advanceTimersByTime(600);
    await flushMicrotasks(30);
    expect(revokeSpy).toHaveBeenCalledTimes(1);
    expect(m.prebuffer.hasPrebufferedTrack(t2.src)).toBe(false);
    expect(m.prebuffer.hasPrebufferedTrack(t3.src)).toBe(true);
    expect(m.prebuffer.hasPrebufferedTrack(t4.src)).toBe(true);

    // Budget enforcement: when t3 + t4 exceed the budget, the next ended transition evicts t3 immediately
    m.prebuffer.configurePrebuffer({ budgetBytes: 6000 }); // t3 (4096B) + t4 (4096B) = 8192B > 6000B
    const t4Blob = m.prebuffer.getPlayableSrc(t4.src);
    const el4 = findStandbyFor(t4Blob, m.player.getCurrentPlayerElement())!;
    el4.duration = 240;
    el4.readyState = 4;
    el4.ended = false;
    el4.currentTime = 0;

    revokeSpy.mockClear();
    el3.currentTime = 239.988;
    m.player.maybeWarmStartNext();
    await flushMicrotasks(10);
    el3.currentTime = 240;
    el3.ended = true;
    el3.paused = true;
    el3.mockTriggerEvent('ended');
    await flushMicrotasks(25);

    expect(revokeSpy).toHaveBeenCalledTimes(1);
    expect(m.prebuffer.hasPrebufferedTrack(t3.src)).toBe(false);
    expect(m.prebuffer.hasPrebufferedTrack(t4.src)).toBe(true);
  });

  test('Source- and codec-aware lead timing distinguishes local Blob (15ms FLAC / 45ms MP3 visible; 40ms / 80ms hidden) from remote fallback (65ms / 116ms visible)', async () => {
    const flacTrack = { src: 'https://music.example.invalid/library/parts/100/file', codec: 'flac', duration: 10_000 };
    const mp3Track = { src: 'https://music.example.invalid/library/parts/101/file', codec: 'mp3', duration: 10_000 };
    const nextTrack = { src: 'https://music.example.invalid/library/parts/102/file', codec: 'flac', duration: 10_000 };

    // Local Blob FLAC visible: at 30ms remaining -> NOT pre-started (lead = 15ms)
    m.player.loadTrack(flacTrack, 0, true);
    const elA = m.player.getCurrentPlayerElement() as unknown as RemoteEl;
    elA.duration = 10;
    elA.paused = false;
    elA.readyState = 4;
    elA.buffered = makeTimeRanges([[0, 10]]);
    m.player.setUpcomingTracks(flacTrack, [nextTrack]);
    await flushMicrotasks(25);

    elA.currentTime = 9.97; // 30ms left > 15ms
    m.player.maybeWarmStartNext();
    expect(m.gapless.isGaplessPrestarted()).toBe(false);

    elA.currentTime = 9.988; // 12ms left <= 15ms
    m.player.maybeWarmStartNext();
    expect(m.gapless.isGaplessPrestartedFor(nextTrack.src)).toBe(true);
    expect(m.gapless.getPrestartedInfo()?.leadMs).toBe(15);
    expect(m.gapless.getPrestartedInfo()?.isLocalBlob).toBe(true);

    // Local Blob MP3 visible: at 60ms remaining -> NOT pre-started; at 40ms remaining -> ALREADY pre-started (lead = 45ms)
    m.player.loadTrack(mp3Track, 0, true);
    const elCur = m.player.getCurrentPlayerElement() as unknown as RemoteEl;
    elCur.duration = 10;
    elCur.paused = false;
    elCur.readyState = 4;
    elCur.buffered = makeTimeRanges([[0, 10]]);
    m.player.setUpcomingTracks(mp3Track, [nextTrack]);
    await flushMicrotasks(25);

    elCur.currentTime = 9.94; // 60ms left > 45ms
    m.player.maybeWarmStartNext();
    expect(m.gapless.isGaplessPrestarted()).toBe(false);

    elCur.currentTime = 9.96; // 40ms left <= 45ms
    m.player.maybeWarmStartNext();
    expect(m.gapless.isGaplessPrestartedFor(nextTrack.src)).toBe(true);
    expect(m.gapless.getPrestartedInfo()?.leadMs).toBe(45);
    expect(m.gapless.getPrestartedInfo()?.isLocalBlob).toBe(true);

    // Local Blob MP3 hidden: lead = 80ms
    const mp3HiddenTrack = {
      src: 'https://music.example.invalid/library/parts/104/file',
      codec: 'mp3',
      duration: 10_000,
    };
    m.player.loadTrack(mp3HiddenTrack, 0, true);
    const elHidden = m.player.getCurrentPlayerElement() as unknown as RemoteEl;
    elHidden.duration = 10;
    elHidden.currentTime = 0;
    elHidden.paused = false;
    elHidden.readyState = 4;
    elHidden.buffered = makeTimeRanges([[0, 10]]);
    m.player.setUpcomingTracks(mp3HiddenTrack, [nextTrack]);
    await flushMicrotasks(25);
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });

    elHidden.currentTime = 9.9; // 100ms left > 80ms
    m.player.maybeWarmStartNext();
    expect(m.gapless.isGaplessPrestarted()).toBe(false);

    elHidden.currentTime = 9.93; // 70ms left <= 80ms
    m.player.maybeWarmStartNext();
    expect(m.gapless.isGaplessPrestartedFor(nextTrack.src)).toBe(true);
    expect(m.gapless.getPrestartedInfo()?.leadMs).toBe(80);
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });

    // Remote fallback (`local=0`, fetch rejected): MP3 visible keeps 116ms lead
    fetchSpy.mockRejectedValue(new TypeError('CORS blocked'));
    const remoteNext = { src: 'https://music.example.invalid/library/parts/103/file', codec: 'mp3', duration: 10_000 };
    m.player.loadTrack(mp3Track, 0, true);
    const elRemote = m.player.getCurrentPlayerElement() as unknown as RemoteEl;
    elRemote.duration = 10;
    elRemote.paused = false;
    elRemote.readyState = 4;
    elRemote.buffered = makeTimeRanges([[0, 10]]);
    m.player.setUpcomingTracks(mp3Track, [remoteNext]);
    await flushMicrotasks(25);

    elRemote.currentTime = 9.91; // 90ms left <= 116ms remote MP3 lead
    m.player.maybeWarmStartNext();
    expect(m.gapless.isGaplessPrestartedFor(remoteNext.src)).toBe(true);
    expect(m.gapless.getPrestartedInfo()?.leadMs).toBe(116);
    expect(m.gapless.getPrestartedInfo()?.isLocalBlob).toBe(false);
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

    // Trigger pre-start at 12ms before EOF (<= 15ms local FLAC lead)
    el1.currentTime = 9.988;
    m.player.maybeWarmStartNext();
    await flushMicrotasks(5);
    expect(m.gapless.isGaplessPrestartedFor(t2.src)).toBe(true);
    expect(standby.paused).toBe(false);

    // User seeks backward to 4.0s -> standby pauses & rewinds to 0, prestart cancelled
    standby.currentTime = 0.01;
    m.player.setProgress(4000);
    expect(m.gapless.isGaplessPrestarted()).toBe(false);
    expect(standby.paused).toBe(true);
    expect(standby.currentTime).toBe(0);

    // Advance naturally toward EOF, re-enter pre-start window, then user hits Pause -> BOTH elements pause, watchdog disarmed
    el1.currentTime = 9.0;
    el1.mockTriggerEvent('timeupdate');
    el1.currentTime = 9.988;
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
    expect(m.player.getPlaybackProgressMs()).toBeCloseTo(9988, -1);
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

    // Pre-start elB at 12ms before EOF (<= 15ms local FLAC lead) while elA finishes naturally
    elA.currentTime = 7.988;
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

    // Re-enable gapless in hidden tab -> pre-starts within 40ms hidden local-Blob FLAC lead (not 120ms)
    m.player.setGaplessEnabled(true);
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    el1.currentTime = 5.94; // 60ms remaining > 40ms local hidden FLAC lead
    m.player.maybeWarmStartNext();
    expect(m.gapless.isGaplessPrestarted()).toBe(false);

    el1.currentTime = 5.97; // 30ms remaining <= 40ms local hidden FLAC lead
    m.player.maybeWarmStartNext();
    await flushMicrotasks(10);
    expect(m.gapless.isGaplessPrestartedFor(t2.src)).toBe(true);
    expect(m.gapless.getPrestartedInfo()?.leadMs).toBe(40);
    expect(advances).toEqual([]);

    // Simulate hidden Chromium dropping `ended` -> EOF fallback promotes cleanly after grace period
    vi.advanceTimersByTime(30 + m.gapless.GAPLESS_PROMOTION_FALLBACK_GRACE_MS + 20);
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

    // Inside last 65ms (remote FLAC lead): pre-starts cleanly with local=0!
    el1.currentTime = 179.95;
    m.player.maybeWarmStartNext();
    await flushMicrotasks(10);
    expect(m.gapless.isGaplessPrestartedFor(t2.src)).toBe(true);
    expect(m.gapless.getPrestartedInfo()?.leadMs).toBe(65);
    expect(m.gapless.getPrestartedInfo()?.isLocalBlob).toBe(false);
    expect(standby!.paused).toBe(false);
  });

  test('Adaptive lead calibrates automatically without ?debug=1 on Tesla-like late ended, reaches 0ms safely without hanging, and persists deferred', async () => {
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
    const queue = [1, 2, 3, 4, 5].map((n) => ({
      src: `https://music.example.invalid/tesla-adaptive-${n}.flac`,
      codec: 'flac',
      duration: 10_000,
    }));

    let idx = 0;
    const advances: number[] = [];
    m.player.setTrackEndedCallback(() => {
      idx += 1;
      advances.push(idx);
      if (idx < queue.length) {
        m.player.setAdvanceLatchKey(`ad:${idx}`);
        m.player.loadTrack(queue[idx], 0, true);
        m.player.setUpcomingTracks(queue[idx], queue.slice(idx + 1));
      }
    });

    m.player.loadTrack(queue[0], 0, true);
    const firstEl = m.player.getCurrentPlayerElement() as unknown as RemoteEl;
    firstEl.duration = 10;
    firstEl.paused = false;
    firstEl.readyState = 4;
    firstEl.buffered = makeTimeRanges([[0, 10]]);
    m.player.setUpcomingTracks(queue[0], queue.slice(1));
    await flushMicrotasks(30);

    // Run 3 transitions mimicking Tesla logs: standby emits `playing` in 1ms, active emits `ended` +26ms late
    for (let step = 0; step < 3; step++) {
      const active = m.player.getCurrentPlayerElement() as unknown as RemoteEl;
      active.duration = 10;
      active.paused = false;
      active.readyState = 4;
      active.buffered = makeTimeRanges([[0, 10]]);
      const nextBlob = m.prebuffer.getPlayableSrc(queue[step + 1].src);
      const standby = findStandbyFor(nextBlob, m.player.getCurrentPlayerElement())!;
      expect(standby).toBeDefined();
      standby.duration = 10;
      standby.readyState = 4;
      standby.ended = false;

      const curLeadMs = m.player.getGaplessDebugState().adaptiveLeads['local:lossless:visible'];
      const remSec = Math.max(0.002, curLeadMs / 1000);
      active.currentTime = 10 - remSec;
      m.player.maybeWarmStartNext();
      expect(m.gapless.isGaplessPrestartedFor(queue[step + 1].src)).toBe(true);

      // Standby starts playing 1ms after prestart
      vi.advanceTimersByTime(1);
      standby.paused = false;
      standby.mockTriggerEvent('playing');
      await flushMicrotasks(10);

      // Active finishes +26ms past expected EOF
      const waitToEndedMs = Math.round(remSec * 1000) + 26 - 1;
      vi.advanceTimersByTime(waitToEndedMs);
      setItemSpy.mockClear();
      active.currentTime = 10;
      active.ended = true;
      active.paused = true;
      active.mockTriggerEvent('ended');
      await flushMicrotasks(30);

      // ZERO synchronous localStorage writes on the `ended`/promotion tick!
      expect(setItemSpy).not.toHaveBeenCalled();
    }

    // Converged cleanly all the way down to 0ms for local:lossless:visible
    const debugState = m.player.getGaplessDebugState();
    expect(debugState.adaptiveLeads['local:lossless:visible']).toBe(0);
    expect(debugState.adaptiveBuckets['local:lossless:visible'].samples).toBe(3);
    expect(debugState.adaptiveActive).toBe(true);
    expect(debugState.lastAdaptiveUpdate?.bucket).toBe('local:lossless:visible');

    // Now verify `lead=0ms` fallback: Track 4 -> Track 5 does NOT prestart at 8ms remaining,
    // DOES prestart cleanly at <= 4ms remaining, and promotes without hanging!
    const el4 = m.player.getCurrentPlayerElement() as unknown as RemoteEl;
    el4.duration = 10;
    el4.paused = false;
    el4.readyState = 4;
    const t5Blob = m.prebuffer.getPlayableSrc(queue[4].src);
    const el5 = findStandbyFor(t5Blob, m.player.getCurrentPlayerElement())!;
    el5.duration = 10;
    el5.readyState = 4;
    el5.ended = false;

    el4.currentTime = 9.992; // 8ms left > 4ms zero-lead window -> NOT prestarted yet
    m.player.maybeWarmStartNext();
    expect(m.gapless.isGaplessPrestarted()).toBe(false);
    expect(m.gapless.isNearEndMonitoring()).toBe(true);

    el4.currentTime = 9.997; // 3ms left <= 4ms zero-lead window -> prestarts with lead=0ms!
    m.player.maybeWarmStartNext();
    expect(m.gapless.isGaplessPrestartedFor(queue[4].src)).toBe(true);
    expect(m.gapless.getPrestartedInfo()?.leadMs).toBe(0);
    vi.advanceTimersByTime(1);
    el5.mockTriggerEvent('playing');
    await flushMicrotasks(10);

    vi.advanceTimersByTime(20);
    el4.currentTime = 10;
    el4.ended = true;
    el4.paused = true;
    el4.mockTriggerEvent('ended');
    await flushMicrotasks(20);
    expect(advances).toEqual([1, 2, 3, 4]);
    expect(m.player.getCurrentPlayerElement()).toBe(el5 as unknown as HTMLAudioElement);

    // Deferred persistence writes ONLY after 3200ms quiet window
    expect(setItemSpy).not.toHaveBeenCalled();
    vi.advanceTimersByTime(m.gapless.GAPLESS_ADAPTIVE_PERSIST_DELAY_MS);
    expect(setItemSpy).toHaveBeenCalledWith(m.gapless.GAPLESS_ADAPTIVE_STORAGE_KEY, expect.any(String));

    // Re-importing modules on next app boot restores persisted adaptive calibration automatically
    vi.resetModules();
    const reloaded = await import('./player.gapless');
    expect(reloaded.getGaplessLeadDetails({ codec: 'flac', isLocalBlob: true, hidden: false })).toMatchObject({
      leadMs: 0,
      samples: 4,
      adaptive: true,
    });
  });

  test('Adaptive lead raises lead when standby starts playing after ended (gap), surviving immediate setNextTrack', async () => {
    const t1 = { src: 'https://music.example.invalid/gap1.flac', codec: 'flac', duration: 10_000 };
    const t2 = { src: 'https://music.example.invalid/gap2.flac', codec: 'flac', duration: 10_000 };
    const t3 = { src: 'https://music.example.invalid/gap3.flac', codec: 'flac', duration: 10_000 };
    const queue = [t1, t2, t3];
    let idx = 0;

    m.player.setTrackEndedCallback(() => {
      idx += 1;
      if (idx < queue.length) {
        m.player.setAdvanceLatchKey(`gap:${idx}`);
        m.player.loadTrack(queue[idx], 0, true);
        m.player.setUpcomingTracks(queue[idx], queue.slice(idx + 1));
      }
    });

    m.player.loadTrack(t1, 0, true);
    const el1 = m.player.getCurrentPlayerElement() as unknown as RemoteEl;
    el1.duration = 10;
    el1.paused = false;
    el1.readyState = 4;
    el1.buffered = makeTimeRanges([[0, 10]]);
    m.player.setUpcomingTracks(t1, [t2, t3]);
    await flushMicrotasks(25);

    const t2Blob = m.prebuffer.getPlayableSrc(t2.src);
    const el2 = findStandbyFor(t2Blob, m.player.getCurrentPlayerElement())!;
    el2.duration = 10;
    el2.readyState = 4;

    // Simulate slow standby startup: play() sets paused=false like Chromium, but resolves & emits `playing` 35ms later
    let resolveDelayedPlay!: () => void;
    vi.spyOn(el2, 'play').mockImplementation(() => {
      el2.paused = false;
      return new Promise<void>((resolve) => {
        resolveDelayedPlay = resolve;
      });
    });

    el1.currentTime = 9.985; // 15ms left
    m.player.maybeWarmStartNext();
    expect(m.gapless.isGaplessPrestartedFor(t2.src)).toBe(true);

    // Active fires `ended` 15ms later BEFORE el2 has emitted `playing` (20ms gap!)
    vi.advanceTimersByTime(15);
    el1.currentTime = 10;
    el1.ended = true;
    el1.paused = true;
    el1.mockTriggerEvent('ended');
    await flushMicrotasks(25);

    // Store immediately called loadTrack(t2) + setUpcomingTracks(t2, [t3]) -> pending post-ended survived!
    expect(m.player.getCurrentPlayerElement()).toBe(el2 as unknown as HTMLAudioElement);
    expect(m.gapless.hasPendingGaplessAdaptiveMeasurement()).toBe(true);

    // 20ms after `ended` (35ms after prestart), promoted el2 finally emits `playing` and play() resolves
    vi.advanceTimersByTime(20);
    el2.mockTriggerEvent('playing');
    resolveDelayedPlay();
    await flushMicrotasks(10);

    // observedOverlapMs = -20ms, targetMargin = 6ms -> ideal = 15 - (-26) = 41 -> 15 + 0.25*(41 - 15) = 21.5ms!
    expect(m.gapless.hasPendingGaplessAdaptiveMeasurement()).toBe(false);
    expect(m.player.getGaplessDebugState().adaptiveLeads['local:lossless:visible']).toBe(21.5);
    expect(m.player.getGaplessDebugState().lastAdaptiveUpdate?.observedOverlapMs).toBe(-20);
  });

  test('Ignores transitions with waiting/stalled at the seam and leaves zero leaked standby listeners across cancel, pause, and promotion', async () => {
    const t1 = { src: 'https://music.example.invalid/clean1.flac', codec: 'flac', duration: 10_000 };
    const t2 = { src: 'https://music.example.invalid/clean2.flac', codec: 'flac', duration: 10_000 };
    const t3 = { src: 'https://music.example.invalid/clean3.flac', codec: 'flac', duration: 10_000 };

    m.player.loadTrack(t1, 0, true);
    const el1 = m.player.getCurrentPlayerElement() as unknown as RemoteEl;
    el1.duration = 10;
    el1.paused = false;
    el1.readyState = 4;
    el1.buffered = makeTimeRanges([[0, 10]]);
    m.player.setUpcomingTracks(t1, [t2, t3]);
    await flushMicrotasks(25);

    const t2Blob = m.prebuffer.getPlayableSrc(t2.src);
    const el2 = findStandbyFor(t2Blob, m.player.getCurrentPlayerElement())!;
    el2.duration = 10;
    el2.readyState = 4;

    const addSpy = vi.spyOn(el2, 'addEventListener');
    const removeSpy = vi.spyOn(el2, 'removeEventListener');

    // Cycle 1: prestart then seek cancel -> all standby prestart listeners removed cleanly
    el1.currentTime = 9.988;
    m.player.maybeWarmStartNext();
    expect(addSpy.mock.calls.length).toBeGreaterThan(0);
    m.player.setProgress(5000);
    expect(removeSpy.mock.calls.length).toBe(addSpy.mock.calls.length);

    // Cycle 2: prestart then user pause -> all standby prestart listeners removed cleanly
    el1.currentTime = 9.988;
    m.player.maybeWarmStartNext();
    m.player.pause('user');
    expect(removeSpy.mock.calls.length).toBe(addSpy.mock.calls.length);

    // Cycle 3: resume, prestart, active hits `stalled` during prestart -> promotes cleanly,
    // removes all listeners, and does NOT calibrate adaptive lead!
    m.player.resume('user-play');
    el1.paused = false;
    el1.currentTime = 9.988;
    m.player.maybeWarmStartNext();
    vi.advanceTimersByTime(1);
    el2.mockTriggerEvent('playing');
    await flushMicrotasks(10);

    el1.mockTriggerEvent('stalled');
    vi.advanceTimersByTime(35);
    el1.currentTime = 10;
    el1.ended = true;
    el1.paused = true;
    el1.mockTriggerEvent('ended');
    await flushMicrotasks(20);

    expect(m.player.getCurrentPlayerElement()).toBe(el2 as unknown as HTMLAudioElement);
    expect(m.player.getGaplessDebugState().adaptiveLeads['local:lossless:visible']).toBe(15);
    expect(m.player.getGaplessDebugState().adaptiveBuckets['local:lossless:visible'].samples).toBe(0);
    expect(removeSpy.mock.calls.length).toBe(addSpy.mock.calls.length);
  });
});
