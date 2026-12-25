// Tests generated using AI

/**
 * End-to-end integration tests for Web Audio gapless playback, multi-track
 * pre-buffering, offline border-roaming continuity, pause-lock safety, and
 * stall watchdog interaction across `player.ts`, `player.native.ts`,
 * `player.gapless.ts`, and `trackPrebuffer.ts`.
 */

import { MockHTMLAudioElement } from '../../../__mocks__/HTMLAudioElement';

interface FakeSource {
  buffer: AudioBuffer | null;
  onended: (() => void) | null;
  startedAt: number | null;
  startedOffset: number | null;
  stopped: boolean;
  disconnected: boolean;
  connect: ReturnType<typeof vi.fn>;
  disconnect: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
}

let createdElements: MockHTMLAudioElement[] = [];
const originalCreateElement = document.createElement.bind(document);

global.document.createElement = (tagName: string) => {
  if (tagName.toLowerCase() === 'audio') {
    const el = new MockHTMLAudioElement();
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

const makeAudioResponse = (durationSec: number, byteSize = 4096): Response => {
  const buf = new ArrayBuffer(Math.max(16, byteSize));
  new DataView(buf).setFloat32(0, durationSec, true);
  let sent = false;
  const headers = new Headers({ 'content-type': 'audio/flac', 'content-length': String(buf.byteLength) });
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

describe('Gapless + Multi-Track Prebuffer integration through player.ts', () => {
  let m: Mods;
  let fakeCtxTime = 10;
  let fakeCtxState: AudioContextState = 'running';
  let fakeBaseLatency = 0;
  let fakeOutputLatency = 0;
  let createdSources: FakeSource[] = [];
  let blobSeq = 0;
  let revokeSpy: ReturnType<typeof vi.fn>;
  let fetchSpy: ReturnType<typeof vi.fn>;
  let decodeShouldFail = false;
  let onNetworkRetry: ReturnType<typeof vi.fn<(positionMs?: number) => void>>;

  class FakeAudioContext {
    get currentTime() {
      return fakeCtxTime;
    }
    get state() {
      return fakeCtxState;
    }
    get baseLatency() {
      return fakeBaseLatency;
    }
    get outputLatency() {
      return fakeOutputLatency;
    }
    getOutputTimestamp = vi.fn(() => ({ contextTime: 0, performanceTime: 0 }));
    destination = {};
    createOscillator = vi.fn(() => ({
      frequency: { value: 0 },
      type: 'sine',
      connect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
      disconnect: vi.fn(),
    }));
    createGain = vi.fn(() => {
      const node = {
        gain: {
          value: 1,
          setValueAtTime: vi.fn((v: number) => {
            node.gain.value = v;
          }),
          linearRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn(),
        disconnect: vi.fn(),
      };
      return node;
    });
    createBufferSource = vi.fn(() => {
      const src: FakeSource = {
        buffer: null,
        onended: null,
        startedAt: null,
        startedOffset: null,
        stopped: false,
        disconnected: false,
        connect: vi.fn(),
        disconnect: vi.fn(() => {
          src.disconnected = true;
        }),
        start: vi.fn((when = 0, offset = 0) => {
          src.startedAt = when;
          src.startedOffset = offset;
        }),
        stop: vi.fn(() => {
          src.stopped = true;
        }),
      };
      createdSources.push(src);
      return src;
    });
    decodeAudioData = vi.fn(async (buf: ArrayBuffer) => {
      if (decodeShouldFail) throw new Error('decode failed');
      const dur = new DataView(buf).getFloat32(0, true) || 4;
      return {
        duration: dur,
        length: Math.round(dur * 44100),
        sampleRate: 44100,
        numberOfChannels: 2,
      } as AudioBuffer;
    });
    resume = vi.fn(async () => {
      fakeCtxState = 'running';
    });
    close = vi.fn(async () => {
      fakeCtxState = 'closed';
    });
    addEventListener = vi.fn();
    removeEventListener = vi.fn();
  }

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-18T12:00:00Z'));
    vi.clearAllMocks();
    vi.resetModules();
    localStorage.removeItem('chromatix_pause_lock_v1');

    fakeCtxTime = 10;
    fakeCtxState = 'running';
    fakeBaseLatency = 0;
    fakeOutputLatency = 0;
    createdElements = [];
    createdSources = [];
    blobSeq = 0;
    decodeShouldFail = false;

    const createObjectURLSpy = vi.fn(() => `blob:http://localhost/prebuf-${++blobSeq}`);
    revokeSpy = vi.fn();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: createObjectURLSpy, revokeObjectURL: revokeSpy }));
    fetchSpy = vi.fn(async (url: string) => {
      if (url.includes('t2.flac')) return makeAudioResponse(4.0, 4096);
      if (url.includes('t3.flac')) return makeAudioResponse(5.0, 4096);
      return makeAudioResponse(3.0, 4096);
    });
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
  });

  test('Track 1 (<audio>) -> Track 2 (Web Audio) -> Track 3 (Web Audio 0.000ms) plays offline without double-advance', async () => {
    const t1 = { src: 'https://music.example.invalid/t1.flac', duration: 3000 };
    const t2 = { src: 'https://music.example.invalid/t2.flac', duration: 4000 };
    const t3 = { src: 'https://music.example.invalid/t3.flac', duration: 5000 };
    const queue = [t1, t2, t3];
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

    // Start Track 1 (cold <audio>) and prebuffer ONLY Track +1 (Track 2)
    m.player.loadTrack(t1, 0, true);
    const audioEl = m.player.getCurrentPlayerElement() as unknown as MockHTMLAudioElement;
    audioEl.duration = 3.0;
    audioEl.paused = false;
    // Track 1 is fully buffered -> background pre-buffering of Track 2 may run
    (audioEl as unknown as { buffered: TimeRanges }).buffered = makeTimeRanges([[0, 3]]);
    audioEl.readyState = 4;
    const nowSpyFull = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
    m.player.setUpcomingTracks(t1, [t2, t3]);
    nowSpyFull.mockRestore();
    await flushMicrotasks(30);

    expect(m.prebuffer.hasPrebufferedTrack(t2.src)).toBe(true);
    expect(m.prebuffer.hasPrebufferedTrack(t3.src)).toBe(false);
    // Track 1 is short (3s <= 30s), so Track 2 is decoded right away
    expect(m.gapless.hasDecodedNextFor(t2.src)).toBe(true);

    // Track 1 approaches EOF (50ms remaining) -> cold <audio> hands off to Web Audio Track 2
    audioEl.currentTime = 2.95;
    m.player.maybeWarmStartNext();
    await flushMicrotasks(30);

    expect(advances).toEqual([1]);
    expect(m.player.isGaplessActive()).toBe(true);
    expect(m.player.isActiveSourceLocal()).toBe(true);
    expect(m.gapless.getGaplessSnapshot().activeSrc).toBe(t2.src);

    // Track 1's <audio> fires 'ended' 50ms later -> MUST NOT double-advance to Track 3!
    audioEl.ended = true;
    audioEl.mockTriggerEvent('ended');
    expect(advances).toEqual([1]);
    expect(m.gapless.getGaplessSnapshot().activeSrc).toBe(t2.src);

    // Track 3 pre-buffered immediately after Track 2 became active, decoded, and scheduled at exact Track 2 endCtxTime (0.000ms gap)
    expect(m.prebuffer.hasPrebufferedTrack(t3.src)).toBe(true);
    expect(m.gapless.getGaplessSnapshot().scheduledNextSrc).toBe(t3.src);
    expect(createdSources).toHaveLength(2);
    const t2Start = createdSources[0].startedAt!;
    expect(createdSources[1].startedAt).toBeCloseTo(t2Start + 4.0, 5);

    // Cut network completely (border roaming / dead zone)!
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    window.dispatchEvent(new Event('offline'));
    expect(m.stall.isNetworkStallActive()).toBe(false);

    // Watchdog ticks while Web Audio plays Track 2 offline -> must NOT stall or reload
    fakeCtxTime = t2Start + 1.5;
    vi.advanceTimersByTime(1500);
    m.player.runBackgroundPlaybackTick();
    fakeCtxTime = t2Start + 3.0;
    vi.advanceTimersByTime(1500);
    m.player.runBackgroundPlaybackTick();
    expect(m.player.isStallRecoveryActive()).toBe(false);
    expect(onNetworkRetry).not.toHaveBeenCalled();

    // Track 2 ends -> hardware-clock promotion to Track 3 with 0.000ms gap and ZERO fetches!
    const fetchCountBeforeOfflineAdvance = fetchSpy.mock.calls.length;
    fakeCtxTime = t2Start + 4.0;
    createdSources[0].onended?.();
    await flushMicrotasks(10);

    expect(advances).toEqual([1, 2]);
    expect(m.gapless.getGaplessSnapshot().activeSrc).toBe(t3.src);
    expect(m.gapless.getGaplessSnapshot().lastTransitionGapMs).toBe(0);
    expect(fetchSpy.mock.calls.length).toBe(fetchCountBeforeOfflineAdvance);
  });

  test('Manual pause during Web Audio gapless disarms watchdog and hardStop revokes all prebuffer blobs', async () => {
    const t1 = { src: 'https://music.example.invalid/t1.flac', duration: 3000 };
    const t2 = { src: 'https://music.example.invalid/t2.flac', duration: 4000 };
    const t3 = { src: 'https://music.example.invalid/t3.flac', duration: 5000 };

    // Prebuffer t2 (fixed 1 upcoming track), then jump straight into prebuffered t2 (Fast-path 2: Web Audio)
    m.player.setUpcomingTracks(t1, [t2, t3]);
    await flushMicrotasks(30);
    expect(m.prebuffer.getPrebufferStats().cachedCount).toBe(1);
    expect(m.prebuffer.hasPrebufferedTrack(t2.src)).toBe(true);
    expect(m.prebuffer.hasPrebufferedTrack(t3.src)).toBe(false);

    m.player.loadTrack(t2, 0, true);
    m.player.setUpcomingTracks(t2, [t3]);
    await flushMicrotasks(30);
    expect(m.player.isGaplessActive()).toBe(true);
    expect(m.player.hasActiveSource()).toBe(true);
    expect(m.prebuffer.hasPrebufferedTrack(t3.src)).toBe(true);

    // Advance 1.5s past lookahead, then pause manually
    fakeCtxTime = createdSources[0].startedAt! + 1.5;
    m.player.pause('user');
    expect(m.player.isManualPause()).toBe(true);
    expect(m.gapless.isGaplessPlaying()).toBe(false);
    expect(m.player.getPlaybackProgressMs()).toBeCloseTo(1500, -1);

    // Watchdog never interferes during manual pause
    vi.advanceTimersByTime(30_000);
    m.player.runBackgroundPlaybackTick();
    expect(m.player.isStallRecoveryActive()).toBe(false);
    expect(m.gapless.isGaplessPlaying()).toBe(false);

    // Resume continues cleanly from 1.5s AND immediately reschedules Track 3 at offset 0
    m.player.resume('user-play');
    await flushMicrotasks(10);
    expect(m.gapless.isGaplessPlaying()).toBe(true);
    expect(createdSources.at(-2)?.startedOffset).toBeCloseTo(1.5, 2);
    expect(createdSources.at(-1)?.startedOffset).toBe(0);

    // Hard stop revokes every blob URL, stops Web Audio, and keeps saved position
    fakeCtxTime = createdSources.at(-2)!.startedAt! + 1.0;
    m.player.hardStop();
    expect(m.player.isGaplessActive()).toBe(false);
    expect(m.prebuffer.getPrebufferStats().cachedCount).toBe(0);
    expect(m.prebuffer.getPrebufferStats().totalBytes).toBe(0);
    expect(revokeSpy.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(m.player.getPlaybackProgressMs()).toBeCloseTo(2500, -1);
  });

  test('Transparently falls back to local blob URL on <audio> when decodeAudioData fails or gapless is disabled', async () => {
    const t1 = { src: 'https://music.example.invalid/t1.flac', duration: 3000 };
    const t2 = { src: 'https://music.example.invalid/t2.flac', duration: 4000 };

    m.player.setUpcomingTracks(t1, [t2]);
    await flushMicrotasks(25);
    const localBlobUrl = m.prebuffer.getPlayableSrc(t2.src);
    expect(localBlobUrl.startsWith('blob:')).toBe(true);

    // Simulate decodeAudioData failure -> falls back to <audio> with local blob URL
    decodeShouldFail = true;
    m.player.loadTrack(t2, 0, true);
    await flushMicrotasks(25);

    expect(m.player.isGaplessActive()).toBe(false);
    expect(m.player.getCurrentPlayerElement()?.src).toBe(localBlobUrl);
    expect(m.player.isActiveSourceLocal()).toBe(true);
  });

  const makeTimeRanges = (ranges: Array<[number, number]>): TimeRanges => ({
    length: ranges.length,
    start: (i: number) => ranges[i][0],
    end: (i: number) => ranges[i][1],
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
      return Promise.resolve(makeAudioResponse(180));
    });

    m.player.loadTrack(t1, 0, true);
    const audioEl = m.player.getCurrentPlayerElement() as unknown as MockHTMLAudioElement & { buffered?: TimeRanges };
    audioEl.duration = 180;
    audioEl.currentTime = 5;
    audioEl.readyState = 4;
    audioEl.buffered = makeTimeRanges([[0, 180]]); // fully buffered -> prebuffer may run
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
    // Standby must NOT fall back to remote t2.src on yield abort
    expect(createdElements.some((el) => el !== audioEl && el.src === t2.src)).toBe(false);

    // Active stream recovers and holds stable past min hold window -> prebuffer resumes without 15s failure backoff
    const nowSpy2 = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
    audioEl.readyState = 4;
    audioEl.buffered = makeTimeRanges([[0, 180]]); // fully buffered again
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
    const audioEl = m.player.getCurrentPlayerElement() as unknown as MockHTMLAudioElement & { buffered?: TimeRanges };
    audioEl.duration = 180;
    audioEl.currentTime = 0;
    audioEl.readyState = 1;
    audioEl.buffered = makeTimeRanges([]);
    audioEl.paused = false;

    m.player.setUpcomingTracks(t1, [t2, t3]);
    await flushMicrotasks(15);

    // While actively playing with 0s buffered, prebuffer yields to Track 1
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

  type RemoteEl = MockHTMLAudioElement & { buffered?: TimeRanges; networkState: number };

  test('Initial load race: prebuffer stays yielded right after load() while the remote element is still at readyState 0', async () => {
    const t1 = { src: 'https://music.example.invalid/t1.flac', duration: 180_000 };
    const t2 = { src: 'https://music.example.invalid/t2.flac', duration: 180_000 };

    m.player.loadTrack(t1, 0, true);
    const audioEl = m.player.getCurrentPlayerElement() as unknown as RemoteEl;
    audioEl.duration = 180;
    audioEl.currentTime = 0;
    audioEl.readyState = 0;
    audioEl.networkState = 2;
    // Stale buffered range from a previous source must not release pre-buffering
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
    audioEl.buffered = makeTimeRanges([[0, 200]]); // 190s ahead, but still loading and not at end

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
  });

  test('Long-track fallback: running prebuffer pauses again when the browser resumes loading', async () => {
    const t1 = { src: 'https://music.example.invalid/t1.flac', duration: 3_600_000 };
    const t2 = { src: 'https://music.example.invalid/t2.flac', duration: 180_000 };
    const t3 = { src: 'https://music.example.invalid/t3.flac', duration: 180_000 };

    const signals: AbortSignal[] = [];
    fetchSpy.mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal);
      return new Promise<Response>(() => undefined);
    });

    m.player.loadTrack(t1, 0, true);
    const audioEl = m.player.getCurrentPlayerElement() as unknown as RemoteEl;
    audioEl.duration = 3600;
    audioEl.currentTime = 10;
    audioEl.readyState = 4;
    audioEl.paused = false;
    audioEl.networkState = 1; // NETWORK_IDLE
    audioEl.buffered = makeTimeRanges([[0, 100]]);

    const nowSpyFull = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
    m.player.setUpcomingTracks(t1, [t2, t3]);
    nowSpyFull.mockRestore();
    await flushMicrotasks(10);
    expect(m.prebuffer.isPrebufferYielded()).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Still idle, 40s ahead (>= 30s low-water) -> keeps running
    audioEl.buffered = makeTimeRanges([[0, 50]]);
    audioEl.mockTriggerEvent('progress');
    expect(m.prebuffer.isPrebufferYielded()).toBe(false);

    // Browser starts loading again -> prebuffer pauses and aborts the in-flight fetch
    audioEl.networkState = 2;
    audioEl.mockTriggerEvent('progress');
    await flushMicrotasks(10);
    expect(m.prebuffer.isPrebufferYielded()).toBe(true);
    expect(signals[0]?.aborted).toBe(true);
  });

  test('Long-track fallback: running prebuffer pauses when the forward buffer drops below 30s', async () => {
    const t1 = { src: 'https://music.example.invalid/t1.flac', duration: 3_600_000 };
    const t2 = { src: 'https://music.example.invalid/t2.flac', duration: 180_000 };

    m.player.loadTrack(t1, 0, true);
    const audioEl = m.player.getCurrentPlayerElement() as unknown as RemoteEl;
    audioEl.duration = 3600;
    audioEl.currentTime = 10;
    audioEl.readyState = 4;
    audioEl.paused = false;
    audioEl.networkState = 1;
    audioEl.buffered = makeTimeRanges([[0, 100]]);

    const nowSpyFull = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
    m.player.setUpcomingTracks(t1, [t2]);
    nowSpyFull.mockRestore();
    await flushMicrotasks(30);
    expect(m.prebuffer.isPrebufferYielded()).toBe(false);

    audioEl.currentTime = 75; // 25s ahead
    audioEl.mockTriggerEvent('progress');
    expect(m.prebuffer.isPrebufferYielded()).toBe(true);
  });

  test('Prebuffered track switch never resumes the previous <audio> element while Web Audio decode is in flight', async () => {
    const t1 = { src: 'https://music.example.invalid/t1.flac', duration: 180_000 };
    const t2 = { src: 'https://music.example.invalid/t2.flac', duration: 180_000 };

    // Prebuffer t2 while paused, then play t1 on <audio>
    m.player.setUpcomingTracks(t1, [t2]);
    await flushMicrotasks(25);
    expect(m.prebuffer.hasPrebufferedTrack(t2.src)).toBe(true);

    m.player.loadTrack(t1, 0, true);
    const audioEl = m.player.getCurrentPlayerElement() as unknown as MockHTMLAudioElement;
    audioEl.readyState = 4;
    audioEl.paused = false;

    // Make decodeAudioData stay pending while we simulate nudgeActivePlayback + ticks
    let resolveDecode!: (buf: AudioBuffer) => void;
    const origDecode = FakeAudioContext.prototype;
    expect(origDecode).toBeDefined();
    vi.stubGlobal(
      'AudioContext',
      class SlowDecodeAudioContext extends FakeAudioContext {
        override decodeAudioData = vi.fn(
          () =>
            new Promise<AudioBuffer>((resolve) => {
              resolveDecode = resolve;
            })
        );
      }
    );

    const playSpy = vi.spyOn(audioEl, 'play');
    playSpy.mockClear();

    // User switches to prebuffered t2 -> enters Fast-path 2 async Web Audio decode
    m.player.loadTrack(t2, 0, true);
    expect(audioEl.paused).toBe(true);

    // Immediate nudgeActivePlayback (as models.player.js does) + background ticks MUST NOT play old t1!
    m.player.nudgeActivePlayback();
    m.player.ensureActivePlayback();
    m.player.runBackgroundPlaybackTick();
    expect(playSpy).not.toHaveBeenCalled();
    expect(audioEl.paused).toBe(true);
    expect(m.player.hasActiveSource()).toBe(true);
    expect(m.player.isActiveSourceLocal()).toBe(true);

    // Let blob.arrayBuffer() hand off into pending decodeAudioData, then tick again while still decoding
    await flushMicrotasks(15);
    m.player.nudgeActivePlayback();
    m.player.runBackgroundPlaybackTick();
    expect(playSpy).not.toHaveBeenCalled();
    expect(typeof resolveDecode).toBe('function');

    // Finish decoding -> Web Audio takes over cleanly while <audio> stays paused
    resolveDecode({
      duration: 180,
      length: 180 * 44100,
      sampleRate: 44100,
      numberOfChannels: 2,
    } as AudioBuffer);
    await flushMicrotasks(20);

    expect(m.player.isGaplessActive()).toBe(true);
    expect(audioEl.paused).toBe(true);
    expect(playSpy).not.toHaveBeenCalled();
  });

  test('Defers standby <audio> FLAC decode when Web Audio gapless is enabled and upgrades standby on fallback', async () => {
    const t1 = { src: 'https://music.example.invalid/t1.flac', duration: 180_000 };
    const t2 = { src: 'https://music.example.invalid/t2.flac', duration: 180_000 };

    m.player.loadTrack(t1, 0, true);
    const audioEl = m.player.getCurrentPlayerElement() as unknown as RemoteEl;
    audioEl.duration = 180;
    audioEl.currentTime = 10;
    audioEl.readyState = 4;
    audioEl.paused = false;
    audioEl.buffered = makeTimeRanges([[0, 180]]);

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
    m.player.setUpcomingTracks(t1, [t2]);
    nowSpy.mockRestore();
    await flushMicrotasks(25);

    const t2BlobUrl = m.prebuffer.getPlayableSrc(t2.src);
    const standby = createdElements.find((el) => el !== audioEl && el.src === t2BlobUrl);
    expect(standby).toBeDefined();
    // Deferred so Chromium does not spin up a redundant FFmpeg FLAC decoder mid-song
    expect(standby!.preload).toBe('none');

    // If Web Audio decode fails near end, standby upgrades immediately to preload="auto" for <audio> fallback
    decodeShouldFail = true;
    const loadSpy = vi.spyOn(standby!, 'load');
    audioEl.currentTime = 165; // within 25s decode lead
    m.player.maybeWarmStartNext();
    await flushMicrotasks(20);

    expect(standby!.preload).toBe('auto');
    expect(loadSpy).toHaveBeenCalledTimes(1);
  });

  test('recoverToSavedPosition while Web Audio gapless is active never restarts legacy <audio> Track 1', async () => {
    const t1 = { src: 'https://music.example.invalid/t1.flac', duration: 3000 };
    const t2 = { src: 'https://music.example.invalid/t2.flac', duration: 4000 };

    m.player.loadTrack(t1, 0, true);
    const audioEl = m.player.getCurrentPlayerElement() as unknown as RemoteEl;
    audioEl.duration = 3.0;
    audioEl.paused = false;
    audioEl.readyState = 4;
    audioEl.buffered = makeTimeRanges([[0, 3]]);

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
    m.player.setUpcomingTracks(t1, [t2]);
    nowSpy.mockRestore();
    await flushMicrotasks(25);

    // Hand off Track 1 (<audio>) -> Track 2 (Web Audio)
    audioEl.currentTime = 2.9;
    m.player.maybeWarmStartNext();
    await flushMicrotasks(20);
    expect(m.player.isGaplessActive()).toBe(true);

    // Pause <audio> once fade timer finishes
    vi.advanceTimersByTime(300);
    expect(audioEl.paused).toBe(true);

    const playSpy = vi.spyOn(audioEl, 'play');
    playSpy.mockClear();

    // Calling recoverToSavedPosition (e.g. on 'online' event) MUST NOT wake old Track 1 on <audio>
    m.player.recoverToSavedPosition();
    await flushMicrotasks(10);
    expect(playSpy).not.toHaveBeenCalled();
    expect(audioEl.paused).toBe(true);
    expect(m.player.isGaplessActive()).toBe(true);
  });

  test('Seamless 4-track FLAC album chain: 80ms latency-compensated Track 1->2, 0.000ms Track 2->3->4, 1-track prebuffer, and cancel-on-seek', async () => {
    fakeBaseLatency = 0.02;
    fakeOutputLatency = 0.06; // 80ms combined output latency (typical latencyHint: 'playback')

    const t1 = { src: 'https://music.example.invalid/album-t1.flac', duration: 3000 };
    const t2 = { src: 'https://music.example.invalid/album-t2.flac', duration: 4000 };
    const t3 = { src: 'https://music.example.invalid/album-t3.flac', duration: 5000 };
    const t4 = { src: 'https://music.example.invalid/album-t4.flac', duration: 6000 };
    const queue = [t1, t2, t3, t4];

    fetchSpy.mockImplementation(async (url: string) => {
      if (url.includes('album-t2.flac')) return makeAudioResponse(4.0, 4096);
      if (url.includes('album-t3.flac')) return makeAudioResponse(5.0, 4096);
      if (url.includes('album-t4.flac')) return makeAudioResponse(6.0, 4096);
      return makeAudioResponse(3.0, 4096);
    });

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

    // Track 1 plays via <audio>; only 1 upcoming track (t2) is pre-buffered
    m.player.loadTrack(t1, 0, true);
    const audioEl = m.player.getCurrentPlayerElement() as unknown as RemoteEl;
    audioEl.duration = 3.0;
    audioEl.paused = false;
    audioEl.readyState = 4;
    audioEl.buffered = makeTimeRanges([[0, 3]]);

    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5000);
    m.player.setUpcomingTracks(t1, [t2, t3, t4]);
    nowSpy.mockRestore();
    await flushMicrotasks(30);

    expect(m.prebuffer.hasPrebufferedTrack(t2.src)).toBe(true);
    expect(m.prebuffer.hasPrebufferedTrack(t3.src)).toBe(false);
    expect(m.prebuffer.hasPrebufferedTrack(t4.src)).toBe(false);
    expect(m.gapless.hasDecodedNextFor(t2.src)).toBe(true);

    // Track 1 reaches 180ms before EOF (within dynamic handoff window = max(180, 80 + 120) = 200ms)
    // Output latency (80ms) is subtracted: Track 2 starts at ctx(10.0) + (0.180 - 0.080) = 10.100s
    fakeCtxTime = 10.0;
    audioEl.currentTime = 2.82;
    m.player.maybeWarmStartNext();
    await flushMicrotasks(30);

    expect(advances).toEqual([1]);
    expect(m.player.isGaplessActive()).toBe(true);
    const srcT2 = createdSources[0];
    expect(srcT2.startedAt).toBeCloseTo(10.1, 6);

    // Now Track 3 (and ONLY Track 3, not Track 4) is pre-buffered & pre-scheduled on the exact sample boundary
    expect(m.prebuffer.hasPrebufferedTrack(t3.src)).toBe(true);
    expect(m.prebuffer.hasPrebufferedTrack(t4.src)).toBe(false);
    expect(m.gapless.hasScheduledNextFor(t3.src)).toBe(true);
    const srcT3 = createdSources[1];
    const t2ExactDur = (4 * 44100) / 44100;
    expect(srcT3.startedAt).toBeCloseTo(10.1 + t2ExactDur, 6);

    // Advance past Track 2 -> Track 3 boundary -> hardware transition, UI promotes to Track 3, Track 4 schedules
    fakeCtxTime = 10.1 + t2ExactDur + 0.01;
    srcT2.onended?.();
    await flushMicrotasks(30);

    expect(advances).toEqual([1, 2]);
    expect(m.gapless.getGaplessSnapshot().activeSrc).toBe(t3.src);
    expect(m.prebuffer.hasPrebufferedTrack(t4.src)).toBe(true);
    expect(m.gapless.hasScheduledNextFor(t4.src)).toBe(true);
    const srcT4 = createdSources[2];
    const t3ExactDur = (5 * 44100) / 44100;
    expect(srcT4.startedAt).toBeCloseTo(10.1 + t2ExactDur + t3ExactDur, 6);

    // Seeking inside Track 3 MUST immediately cancel pre-scheduled Track 4 and reschedule at the new boundary
    m.player.setProgress(1500); // 1.5s into Track 3
    expect(srcT4.stopped).toBe(true);
    expect(srcT4.disconnected).toBe(true);
  });
});
