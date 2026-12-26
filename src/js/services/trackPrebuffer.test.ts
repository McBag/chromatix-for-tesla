// Tests generated using AI

import {
  clearPrebuffer,
  configurePrebuffer,
  DEFAULT_PREBUFFER_TRACKS,
  flushDeferredEviction,
  getBudgetBytesForTrackCount,
  getCanonicalSrc,
  getPlayableSrc,
  getPrebufferEntry,
  getPrebufferStats,
  hasPrebufferedTrack,
  isPrebufferedBlobUrl,
  MAX_PREBUFFER_TRACKS,
  MIN_PREBUFFER_TRACKS,
  normalizePrebufferTrackCount,
  pinCurrentTrack,
  PREBUFFER_BLOB_BATCH_BYTES,
  PREBUFFER_BUDGET_BYTES_STANDARD,
  isPrebufferYielded,
  resetPrebufferForTest,
  PREBUFFER_YIELD_MIN_HOLD_MS,
  setPrebufferYielded,
  setQueueWindow,
} from './trackPrebuffer';

const flushMicrotasks = async (rounds = 8) => {
  for (let i = 0; i < rounds; i++) {
    await Promise.resolve();
  }
};

const makeStreamResponse = (
  chunks: Uint8Array[],
  opts: { contentLength?: number; contentType?: string; status?: number } = {}
): Response => {
  let index = 0;
  const headers = new Headers();
  if (opts.contentType) headers.set('content-type', opts.contentType);
  if (opts.contentLength != null) headers.set('content-length', String(opts.contentLength));
  const body = {
    getReader: () => ({
      read: async () => {
        if (index < chunks.length) {
          return { done: false, value: chunks[index++] };
        }
        return { done: true, value: undefined };
      },
      cancel: async () => undefined,
      releaseLock: () => undefined,
    }),
  };
  return {
    ok: (opts.status ?? 200) >= 200 && (opts.status ?? 200) < 300,
    status: opts.status ?? 200,
    headers,
    body,
  } as unknown as Response;
};

describe('Testing "trackPrebuffer" single-track FLAC pre-buffer manager', () => {
  let blobSeq = 0;
  let createObjectURLSpy: ReturnType<typeof vi.fn>;
  let revokeObjectURLSpy: ReturnType<typeof vi.fn>;
  let fetchSpy: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    blobSeq = 0;
    createObjectURLSpy = vi.fn(() => `blob:http://localhost/prebuf-${++blobSeq}`);
    revokeObjectURLSpy = vi.fn();
    vi.stubGlobal(
      'URL',
      Object.assign(URL, { createObjectURL: createObjectURLSpy, revokeObjectURL: revokeObjectURLSpy })
    );
    fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    resetPrebufferForTest();
  });

  afterEach(() => {
    resetPrebufferForTest();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test('Fixes pre-buffer depth to 1 upcoming track / 150 MB budget and normalizes legacy values (2/3) to 1', () => {
    expect(MIN_PREBUFFER_TRACKS).toBe(1);
    expect(DEFAULT_PREBUFFER_TRACKS).toBe(1);
    expect(MAX_PREBUFFER_TRACKS).toBe(1);
    expect(normalizePrebufferTrackCount(1)).toBe(1);
    expect(normalizePrebufferTrackCount(2)).toBe(1);
    expect(normalizePrebufferTrackCount(3)).toBe(1);
    expect(normalizePrebufferTrackCount('3')).toBe(1);
    expect(normalizePrebufferTrackCount(null)).toBe(1);
    expect(normalizePrebufferTrackCount(undefined)).toBe(1);
    expect(normalizePrebufferTrackCount(99)).toBe(1);
    expect(getBudgetBytesForTrackCount(1)).toBe(PREBUFFER_BUDGET_BYTES_STANDARD);
    expect(getBudgetBytesForTrackCount(2)).toBe(PREBUFFER_BUDGET_BYTES_STANDARD);
    expect(getBudgetBytesForTrackCount(3)).toBe(PREBUFFER_BUDGET_BYTES_STANDARD);
  });

  test('Fetches only the next 1 upcoming track (+1) and maps blob URLs', async () => {
    const order: string[] = [];
    let resolveFirst!: (res: Response) => void;

    fetchSpy.mockImplementation((url: string) => {
      order.push(url);
      if (url.endsWith('/t2.flac')) {
        return new Promise<Response>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve(makeStreamResponse([new Uint8Array(1024)], { contentType: 'audio/flac' }));
    });

    const onBuffered = vi.fn();
    setQueueWindow({
      currentSrc: 'https://music.example.invalid/t1.flac',
      upcomingSrcs: [
        'https://music.example.invalid/t2.flac',
        'https://music.example.invalid/t3.flac',
        'https://music.example.invalid/t4.flac',
      ],
      onTrackBuffered: onBuffered,
    });

    await flushMicrotasks();
    // Only Track +1 started
    expect(order).toEqual(['https://music.example.invalid/t2.flac']);

    resolveFirst(makeStreamResponse([new Uint8Array(2048)], { contentType: 'audio/flac' }));
    await flushMicrotasks(20);

    // Fixed maxUpcomingTracks=1 -> ONLY +1 buffered, +2 and +3 NOT fetched
    expect(order).toEqual(['https://music.example.invalid/t2.flac']);
    expect(hasPrebufferedTrack('https://music.example.invalid/t2.flac')).toBe(true);
    expect(hasPrebufferedTrack('https://music.example.invalid/t3.flac')).toBe(false);
    expect(hasPrebufferedTrack('https://music.example.invalid/t4.flac')).toBe(false);
    expect(onBuffered).toHaveBeenCalledTimes(1);

    const blobUrl = getPlayableSrc('https://music.example.invalid/t2.flac');
    expect(isPrebufferedBlobUrl(blobUrl)).toBe(true);
    expect(getCanonicalSrc(blobUrl)).toBe('https://music.example.invalid/t2.flac');
    expect(getPrebufferEntry(blobUrl)?.bytes).toBe(2048);
  });

  test('Always allows Track +1 even when larger than byte budget and never fetches Track +2', async () => {
    configurePrebuffer({ maxUpcomingTracks: 3, budgetBytes: 1000 });

    fetchSpy.mockImplementation((url: string, init?: RequestInit) => {
      if (url.endsWith('/hi-res-1.flac')) {
        return Promise.resolve(
          makeStreamResponse([new Uint8Array(1500)], { contentLength: 1500, contentType: 'audio/flac' })
        );
      }
      if (url.endsWith('/next-2.flac')) {
        return Promise.resolve(
          makeStreamResponse([new Uint8Array(500)], { contentLength: 500, contentType: 'audio/flac' })
        );
      }
      expect(init?.signal).toBeDefined();
      return Promise.resolve(makeStreamResponse([new Uint8Array(100)]));
    });

    setQueueWindow({
      currentSrc: 'https://music.example.invalid/cur.flac',
      upcomingSrcs: ['https://music.example.invalid/hi-res-1.flac', 'https://music.example.invalid/next-2.flac'],
    });

    await flushMicrotasks(20);

    // Track +1 exceeds 1000B budget on its own, yet is still buffered
    expect(hasPrebufferedTrack('https://music.example.invalid/hi-res-1.flac')).toBe(true);
    // Track +2 is never fetched (fixed depth = 1)
    expect(hasPrebufferedTrack('https://music.example.invalid/next-2.flac')).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  test('Aborts in-flight Track +1 fetch on queue change and revokes obsolete blob URLs immediately', async () => {
    const signals: AbortSignal[] = [];

    fetchSpy.mockImplementation((url: string, init?: RequestInit) => {
      if (init?.signal) signals.push(init.signal);
      if (url.endsWith('/t2.flac')) {
        return Promise.resolve(makeStreamResponse([new Uint8Array(500)], { contentType: 'audio/flac' }));
      }
      if (url.endsWith('/t3.flac')) {
        // Hang until aborted
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        });
      }
      return Promise.resolve(makeStreamResponse([new Uint8Array(400)], { contentType: 'audio/flac' }));
    });

    setQueueWindow({
      currentSrc: 'https://music.example.invalid/t1.flac',
      upcomingSrcs: ['https://music.example.invalid/t2.flac'],
    });

    await flushMicrotasks(15);
    expect(hasPrebufferedTrack('https://music.example.invalid/t2.flac')).toBe(true);

    // Advance to t2 so t3 becomes in-flight Track +1 while t2 stays pinned
    setQueueWindow({
      currentSrc: 'https://music.example.invalid/t2.flac',
      upcomingSrcs: ['https://music.example.invalid/t3.flac'],
    });

    await flushMicrotasks(10);
    expect(signals).toHaveLength(2);
    expect(signals[1].aborted).toBe(false);

    // User switches to a different playlist -> t3 fetch aborts immediately, t2 blob revoked immediately
    setQueueWindow({
      currentSrc: 'https://music.example.invalid/other1.flac',
      upcomingSrcs: ['https://music.example.invalid/other2.flac'],
    });

    await flushMicrotasks(15);
    expect(signals[1].aborted).toBe(true);
    expect(hasPrebufferedTrack('https://music.example.invalid/t2.flac')).toBe(false);
    expect(hasPrebufferedTrack('https://music.example.invalid/other2.flac')).toBe(true);
    expect(revokeObjectURLSpy).toHaveBeenCalledTimes(1);
    expect(getPrebufferStats().revokedCount).toBe(1);
  });

  test('Pins active playing track across advance and revokes previous track once finished', async () => {
    fetchSpy.mockImplementation(() =>
      Promise.resolve(makeStreamResponse([new Uint8Array(500)], { contentType: 'audio/flac' }))
    );

    setQueueWindow({
      currentSrc: 'https://music.example.invalid/t1.flac',
      upcomingSrcs: ['https://music.example.invalid/t2.flac', 'https://music.example.invalid/t3.flac'],
    });
    await flushMicrotasks(20);
    expect(getPrebufferStats().cachedCount).toBe(1);
    expect(hasPrebufferedTrack('https://music.example.invalid/t2.flac')).toBe(true);
    expect(hasPrebufferedTrack('https://music.example.invalid/t3.flac')).toBe(false);

    // Advance to t2: t2 stays pinned, t3 becomes +1 (t4 ignored)
    pinCurrentTrack('https://music.example.invalid/t2.flac');
    setQueueWindow({
      currentSrc: 'https://music.example.invalid/t2.flac',
      upcomingSrcs: ['https://music.example.invalid/t3.flac', 'https://music.example.invalid/t4.flac'],
    });
    await flushMicrotasks(20);
    expect(hasPrebufferedTrack('https://music.example.invalid/t2.flac')).toBe(true);
    expect(hasPrebufferedTrack('https://music.example.invalid/t3.flac')).toBe(true);
    expect(hasPrebufferedTrack('https://music.example.invalid/t4.flac')).toBe(false);

    // Advance to t3: t2 is no longer pinned or upcoming -> revoked immediately!
    setQueueWindow({
      currentSrc: 'https://music.example.invalid/t3.flac',
      upcomingSrcs: ['https://music.example.invalid/t4.flac'],
    });
    await flushMicrotasks(20);
    expect(hasPrebufferedTrack('https://music.example.invalid/t2.flac')).toBe(false);
    expect(hasPrebufferedTrack('https://music.example.invalid/t3.flac')).toBe(true);
    expect(hasPrebufferedTrack('https://music.example.invalid/t4.flac')).toBe(true);
    expect(revokeObjectURLSpy).toHaveBeenCalledTimes(1);

    // Clear (Stop / Logout) revokes all remaining blobs
    clearPrebuffer('stop');
    expect(getPrebufferStats().cachedCount).toBe(0);
    expect(getPrebufferStats().totalBytes).toBe(0);
    expect(revokeObjectURLSpy).toHaveBeenCalledTimes(3);
  });

  test('Ignores legacy maxUpcomingTracks > 1 and keeps pre-buffering strictly at 1 song', async () => {
    fetchSpy.mockImplementation(() =>
      Promise.resolve(makeStreamResponse([new Uint8Array(256)], { contentType: 'audio/flac' }))
    );

    configurePrebuffer({ maxUpcomingTracks: 3 });
    expect(getPrebufferStats().maxUpcomingTracks).toBe(1);

    setQueueWindow({
      currentSrc: 'https://music.example.invalid/t1.flac',
      upcomingSrcs: [
        'https://music.example.invalid/t2.flac',
        'https://music.example.invalid/t3.flac',
        'https://music.example.invalid/t4.flac',
      ],
    });
    await flushMicrotasks(30);
    expect(getPrebufferStats().cachedCount).toBe(1);
    expect(hasPrebufferedTrack('https://music.example.invalid/t2.flac')).toBe(true);
    expect(hasPrebufferedTrack('https://music.example.invalid/t3.flac')).toBe(false);
    expect(hasPrebufferedTrack('https://music.example.invalid/t4.flac')).toBe(false);
  });

  test('Yielding for active stream aborts in-flight fetch without backoff and resumes immediately on release', async () => {
    const signals: AbortSignal[] = [];
    const onTrackFailed = vi.fn();
    let callCount = 0;

    fetchSpy.mockImplementation((_url: string, init?: RequestInit) => {
      callCount += 1;
      if (init?.signal) signals.push(init.signal);
      if (callCount === 1) {
        return new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
        });
      }
      return Promise.resolve(makeStreamResponse([new Uint8Array(256)], { contentType: 'audio/flac' }));
    });

    setQueueWindow({
      currentSrc: 'https://music.example.invalid/t1.flac',
      upcomingSrcs: ['https://music.example.invalid/t2.flac', 'https://music.example.invalid/t3.flac'],
      onTrackFailed,
    });
    await flushMicrotasks(5);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(signals[0]?.aborted).toBe(false);

    // Active stream stalls -> yield immediately aborts in-flight fetch without triggering onTrackFailed or backoff
    setPrebufferYielded(true, 'waiting');
    await flushMicrotasks(10);
    expect(isPrebufferYielded()).toBe(true);
    expect(signals[0]?.aborted).toBe(true);
    expect(onTrackFailed).not.toHaveBeenCalled();
    expect(getPrebufferStats().yielded).toBe(true);

    // Releasing yield inside the 4s hold window is deferred to prevent abortInFlight ping-pong
    const baseNow = Date.now();
    setPrebufferYielded(false, 'playing', { now: baseNow + 500 });
    expect(isPrebufferYielded()).toBe(true);

    // Once the minimum hold time has elapsed, yield turns off and buffers Track +1
    setPrebufferYielded(false, 'playing', { now: baseNow + PREBUFFER_YIELD_MIN_HOLD_MS + 100 });
    await flushMicrotasks(30);
    expect(isPrebufferYielded()).toBe(false);
    expect(hasPrebufferedTrack('https://music.example.invalid/t2.flac')).toBe(true);
    expect(hasPrebufferedTrack('https://music.example.invalid/t3.flac')).toBe(false);
  });

  test('Releases yield immediately when the explicit post-switch-settle window finishes', () => {
    const baseNow = Date.now();
    setPrebufferYielded(true, 'load-track', { now: baseNow });
    expect(isPrebufferYielded()).toBe(true);

    // 3s post-switch settle completes inside the 4s general hold window -> releases immediately
    setPrebufferYielded(false, 'post-switch-settle', { now: baseNow + 3_000 });
    expect(isPrebufferYielded()).toBe(false);
  });

  test('Keeps the fixed depth of 1 upcoming track', () => {
    expect(DEFAULT_PREBUFFER_TRACKS).toBe(1);
    expect(getPrebufferStats().maxUpcomingTracks).toBe(1);
  });

  test('Fetches prebuffer tracks with low request priority so the active stream is preferred', async () => {
    fetchSpy.mockImplementation(() =>
      Promise.resolve(makeStreamResponse([new Uint8Array(1024)], { contentType: 'audio/flac' }))
    );
    setQueueWindow({
      currentSrc: 'https://music.example.invalid/t1.flac',
      upcomingSrcs: ['https://music.example.invalid/t2.flac'],
    });
    await flushMicrotasks(20);

    expect(fetchSpy).toHaveBeenCalled();
    const init = fetchSpy.mock.calls[0][1] as RequestInit & { priority?: string };
    expect(init.priority).toBe('low');
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  test('Yielding to the active stream is immediate even inside the hold window, releasing stays held', async () => {
    fetchSpy.mockImplementation(() => new Promise<Response>(() => undefined));
    const baseNow = Date.now();
    setQueueWindow({
      currentSrc: 'https://music.example.invalid/t1.flac',
      upcomingSrcs: ['https://music.example.invalid/t2.flac'],
    });
    await flushMicrotasks(5);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const signal = (fetchSpy.mock.calls[0][1] as RequestInit).signal as AbortSignal;

    setPrebufferYielded(false, 'playing', { now: baseNow });
    // Non-urgent reason right after a state change: still yields immediately
    setPrebufferYielded(true, 'progress', { now: baseNow + 100 });
    expect(isPrebufferYielded()).toBe(true);
    expect(signal.aborted).toBe(true);
  });

  test('Compacts streamed chunks into 2 MB Blob batches without corrupting payload bytes', async () => {
    const chunkA = new Uint8Array(PREBUFFER_BLOB_BATCH_BYTES);
    chunkA[0] = 0x66; // 'f'
    chunkA[chunkA.length - 1] = 0x4c; // 'L'
    const chunkB = new Uint8Array(1024);
    chunkB[0] = 0x61; // 'a'
    chunkB[chunkB.length - 1] = 0x43; // 'C'

    fetchSpy.mockResolvedValue(
      makeStreamResponse([chunkA, chunkB], {
        contentLength: chunkA.byteLength + chunkB.byteLength,
        contentType: 'audio/flac',
      })
    );

    setQueueWindow({
      currentSrc: 'https://music.example.invalid/t1.flac',
      upcomingSrcs: ['https://music.example.invalid/large.flac'],
    });
    // Allow cooperative macrotask yield (if the 2 MB batch exceeded 12ms) to finish
    await new Promise((resolve) => setTimeout(resolve, 25));
    await flushMicrotasks(25);

    const entry = getPrebufferEntry('https://music.example.invalid/large.flac');
    expect(entry).not.toBeNull();
    expect(entry!.bytes).toBe(chunkA.byteLength + chunkB.byteLength);
    const bytes = new Uint8Array(await entry!.blob.arrayBuffer());
    expect(bytes[0]).toBe(0x66);
    expect(bytes[chunkA.byteLength - 1]).toBe(0x4c);
    expect(bytes[chunkA.byteLength]).toBe(0x61);
    expect(bytes[bytes.length - 1]).toBe(0x43);
  });

  test('Defers stale-blob eviction on pinCurrentTrack and setQueueWindow when within budget, then flushes on post-switch-settle', async () => {
    fetchSpy.mockImplementation(() =>
      Promise.resolve(makeStreamResponse([new Uint8Array(500)], { contentType: 'audio/flac' }))
    );

    // Buffer t2 while t1 plays, then advance to t2 and buffer t3
    setQueueWindow({
      currentSrc: 'https://music.example.invalid/t1.flac',
      upcomingSrcs: ['https://music.example.invalid/t2.flac'],
    });
    await flushMicrotasks(20);
    setQueueWindow({
      currentSrc: 'https://music.example.invalid/t2.flac',
      upcomingSrcs: ['https://music.example.invalid/t3.flac'],
    });
    await flushMicrotasks(20);
    expect(hasPrebufferedTrack('https://music.example.invalid/t2.flac')).toBe(true);
    expect(hasPrebufferedTrack('https://music.example.invalid/t3.flac')).toBe(true);
    expect(revokeObjectURLSpy).not.toHaveBeenCalled();

    // Transition t2 -> t3 during settle window (yielded + deferEvict=true, total 1000B <= 150MB budget)
    setPrebufferYielded(true, 'gapless-promote');
    pinCurrentTrack('https://music.example.invalid/t3.flac', { deferEvict: true });
    setQueueWindow({
      currentSrc: 'https://music.example.invalid/t3.flac',
      upcomingSrcs: ['https://music.example.invalid/t4.flac'],
      deferEvict: true,
    });
    await flushMicrotasks(15);

    // Zero eviction at the transition seam!
    expect(hasPrebufferedTrack('https://music.example.invalid/t2.flac')).toBe(true);
    expect(hasPrebufferedTrack('https://music.example.invalid/t3.flac')).toBe(true);
    expect(revokeObjectURLSpy).not.toHaveBeenCalled();
    expect(getPrebufferStats().revokedCount).toBe(0);

    // Settle timer expires -> explicit flush frees t2 cleanly
    const freed = flushDeferredEviction('post-switch-settle');
    expect(freed).toBe(500);
    expect(hasPrebufferedTrack('https://music.example.invalid/t2.flac')).toBe(false);
    expect(hasPrebufferedTrack('https://music.example.invalid/t3.flac')).toBe(true);
    expect(revokeObjectURLSpy).toHaveBeenCalledTimes(1);
    expect(getPrebufferStats().revokedCount).toBe(1);
  });

  test('Evicts stale blobs immediately despite deferEvict when total cached bytes exceed the budget', async () => {
    configurePrebuffer({ budgetBytes: 800 });
    fetchSpy.mockImplementation(() =>
      Promise.resolve(makeStreamResponse([new Uint8Array(500)], { contentType: 'audio/flac' }))
    );

    // Buffer t2 (500B), then advance to t2 and buffer t3 (500B -> priority +1 allowed, total now 1000B > 800B)
    setQueueWindow({
      currentSrc: 'https://music.example.invalid/t1.flac',
      upcomingSrcs: ['https://music.example.invalid/t2.flac'],
    });
    await flushMicrotasks(20);
    setQueueWindow({
      currentSrc: 'https://music.example.invalid/t2.flac',
      upcomingSrcs: ['https://music.example.invalid/t3.flac'],
    });
    await flushMicrotasks(20);
    expect(getPrebufferStats().totalBytes).toBe(1000);

    // Budget exceeded (1000B > 800B) -> pinCurrentTrack(t3, { deferEvict: true }) must evict t2 right away
    pinCurrentTrack('https://music.example.invalid/t3.flac', { deferEvict: true });
    expect(hasPrebufferedTrack('https://music.example.invalid/t2.flac')).toBe(false);
    expect(hasPrebufferedTrack('https://music.example.invalid/t3.flac')).toBe(true);
    expect(getPrebufferStats().totalBytes).toBe(500);
    expect(revokeObjectURLSpy).toHaveBeenCalledTimes(1);
  });
});
