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

    // Start Track 1 (cold <audio>) and prebuffer Track 2 + Track 3
    m.player.loadTrack(t1, 0, true);
    const audioEl = m.player.getCurrentPlayerElement() as unknown as MockHTMLAudioElement;
    audioEl.duration = 3.0;
    audioEl.paused = false;
    m.player.setUpcomingTracks(t1, [t2, t3]);
    await flushMicrotasks(30);

    expect(m.prebuffer.hasPrebufferedTrack(t2.src)).toBe(true);
    expect(m.prebuffer.hasPrebufferedTrack(t3.src)).toBe(true);
    // Track 1 is short (3s <= 30s), so Track 2 is decoded right away
    expect(m.gapless.hasDecodedNextFor(t2.src)).toBe(true);

    // Track 1 approaches EOF (50ms remaining) -> cold <audio> hands off to Web Audio Track 2
    audioEl.currentTime = 2.95;
    m.player.maybeWarmStartNext();
    await flushMicrotasks(20);

    expect(advances).toEqual([1]);
    expect(m.player.isGaplessActive()).toBe(true);
    expect(m.player.isActiveSourceLocal()).toBe(true);
    expect(m.gapless.getGaplessSnapshot().activeSrc).toBe(t2.src);

    // Track 1's <audio> fires 'ended' 50ms later -> MUST NOT double-advance to Track 3!
    audioEl.ended = true;
    audioEl.mockTriggerEvent('ended');
    expect(advances).toEqual([1]);
    expect(m.gapless.getGaplessSnapshot().activeSrc).toBe(t2.src);

    // Track 3 is already decoded and scheduled at exact Track 2 endCtxTime (0.000ms gap)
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

    // Prebuffer t2 & t3, then jump straight into prebuffered t2 (Fast-path 2: Web Audio)
    m.player.setUpcomingTracks(t1, [t2, t3]);
    await flushMicrotasks(30);
    expect(m.prebuffer.getPrebufferStats().cachedCount).toBe(2);

    m.player.loadTrack(t2, 0, true);
    m.player.setUpcomingTracks(t2, [t3]);
    await flushMicrotasks(20);
    expect(m.player.isGaplessActive()).toBe(true);
    expect(m.player.hasActiveSource()).toBe(true);

    // Advance 1.5s, then pause manually
    fakeCtxTime += 1.5;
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
    fakeCtxTime += 1.0;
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
});
