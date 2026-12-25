// Tests generated using AI

import {
  clearPrebuffer,
  configurePrebuffer,
  DEFAULT_PREBUFFER_TRACKS,
  getBudgetBytesForTrackCount,
  getCanonicalSrc,
  getPlayableSrc,
  getPrebufferEntry,
  getPrebufferStats,
  hasPrebufferedTrack,
  isPrebufferedBlobUrl,
  normalizePrebufferTrackCount,
  pinCurrentTrack,
  PREBUFFER_BLOB_BATCH_BYTES,
  PREBUFFER_BUDGET_BYTES_EXTENDED,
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

describe('Testing "trackPrebuffer" multi-track FLAC pre-buffer manager', () => {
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

  test('Uses default 2 tracks / 150 MB budget and 200 MB budget for 3 tracks', () => {
    expect(DEFAULT_PREBUFFER_TRACKS).toBe(2);
    expect(normalizePrebufferTrackCount(1)).toBe(1);
    expect(normalizePrebufferTrackCount(2)).toBe(2);
    expect(normalizePrebufferTrackCount(3)).toBe(3);
    expect(normalizePrebufferTrackCount(99)).toBe(2);
    expect(getBudgetBytesForTrackCount(1)).toBe(PREBUFFER_BUDGET_BYTES_STANDARD);
    expect(getBudgetBytesForTrackCount(2)).toBe(PREBUFFER_BUDGET_BYTES_STANDARD);
    expect(getBudgetBytesForTrackCount(3)).toBe(PREBUFFER_BUDGET_BYTES_EXTENDED);
  });

  test('Fetches upcoming tracks sequentially (+1 completes before +2 starts) and maps blob URLs', async () => {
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
    // Only Track +1 started so far (strict sequential order)
    expect(order).toEqual(['https://music.example.invalid/t2.flac']);

    resolveFirst(makeStreamResponse([new Uint8Array(2048)], { contentType: 'audio/flac' }));
    await flushMicrotasks(20);

    // Default maxUpcomingTracks=2 -> +1 and +2 buffered, +3 NOT fetched
    expect(order).toEqual(['https://music.example.invalid/t2.flac', 'https://music.example.invalid/t3.flac']);
    expect(hasPrebufferedTrack('https://music.example.invalid/t2.flac')).toBe(true);
    expect(hasPrebufferedTrack('https://music.example.invalid/t3.flac')).toBe(true);
    expect(hasPrebufferedTrack('https://music.example.invalid/t4.flac')).toBe(false);
    expect(onBuffered).toHaveBeenCalledTimes(2);

    const blobUrl = getPlayableSrc('https://music.example.invalid/t2.flac');
    expect(isPrebufferedBlobUrl(blobUrl)).toBe(true);
    expect(getCanonicalSrc(blobUrl)).toBe('https://music.example.invalid/t2.flac');
    expect(getPrebufferEntry(blobUrl)?.bytes).toBe(2048);
  });

  test('Always allows Track +1 even when larger than budget, but skips Track +2 when over budget', async () => {
    configurePrebuffer({ maxUpcomingTracks: 2, budgetBytes: 1000 });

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
    // Track +2 is skipped because budget is already exceeded
    expect(hasPrebufferedTrack('https://music.example.invalid/next-2.flac')).toBe(false);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  test('Aborts streaming Track +2 mid-download when chunked response exceeds byte budget', async () => {
    configurePrebuffer({ maxUpcomingTracks: 2, budgetBytes: 1000 });
    let aborted2 = false;

    fetchSpy.mockImplementation((url: string, init?: RequestInit) => {
      if (url.endsWith('/t2.flac')) {
        return Promise.resolve(makeStreamResponse([new Uint8Array(600)], { contentType: 'audio/flac' }));
      }
      init?.signal?.addEventListener('abort', () => {
        aborted2 = true;
      });
      // No Content-Length header, streams two 300B chunks -> 600 + 600 = 1200 > 1000
      return Promise.resolve(
        makeStreamResponse([new Uint8Array(300), new Uint8Array(300)], { contentType: 'audio/flac' })
      );
    });

    setQueueWindow({
      currentSrc: 'https://music.example.invalid/t1.flac',
      upcomingSrcs: ['https://music.example.invalid/t2.flac', 'https://music.example.invalid/t3.flac'],
    });

    await flushMicrotasks(25);

    expect(hasPrebufferedTrack('https://music.example.invalid/t2.flac')).toBe(true);
    expect(hasPrebufferedTrack('https://music.example.invalid/t3.flac')).toBe(false);
    expect(aborted2).toBe(true);
  });

  test('Aborts in-flight fetch on queue change and revokes obsolete blob URLs immediately', async () => {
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
      upcomingSrcs: ['https://music.example.invalid/t2.flac', 'https://music.example.invalid/t3.flac'],
    });

    await flushMicrotasks(15);
    expect(hasPrebufferedTrack('https://music.example.invalid/t2.flac')).toBe(true);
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
    expect(getPrebufferStats().cachedCount).toBe(2);

    // Advance to t2: t2 stays pinned, t3 remains +1, t4 becomes +2
    pinCurrentTrack('https://music.example.invalid/t2.flac');
    setQueueWindow({
      currentSrc: 'https://music.example.invalid/t2.flac',
      upcomingSrcs: ['https://music.example.invalid/t3.flac', 'https://music.example.invalid/t4.flac'],
    });
    await flushMicrotasks(20);
    expect(hasPrebufferedTrack('https://music.example.invalid/t2.flac')).toBe(true);
    expect(hasPrebufferedTrack('https://music.example.invalid/t3.flac')).toBe(true);
    expect(hasPrebufferedTrack('https://music.example.invalid/t4.flac')).toBe(true);

    // Advance to t3: t2 is no longer pinned or upcoming -> revoked immediately!
    setQueueWindow({
      currentSrc: 'https://music.example.invalid/t3.flac',
      upcomingSrcs: ['https://music.example.invalid/t4.flac'],
    });
    expect(hasPrebufferedTrack('https://music.example.invalid/t2.flac')).toBe(false);
    expect(revokeObjectURLSpy).toHaveBeenCalledTimes(1);

    // Clear (Stop / Logout) revokes all remaining blobs
    clearPrebuffer('stop');
    expect(getPrebufferStats().cachedCount).toBe(0);
    expect(getPrebufferStats().totalBytes).toBe(0);
    expect(revokeObjectURLSpy).toHaveBeenCalledTimes(3);
  });

  test('Supports switching setting between 1, 2 and 3 songs dynamically', async () => {
    fetchSpy.mockImplementation(() =>
      Promise.resolve(makeStreamResponse([new Uint8Array(256)], { contentType: 'audio/flac' }))
    );

    configurePrebuffer({ maxUpcomingTracks: 3 });
    setQueueWindow({
      currentSrc: 'https://music.example.invalid/t1.flac',
      upcomingSrcs: [
        'https://music.example.invalid/t2.flac',
        'https://music.example.invalid/t3.flac',
        'https://music.example.invalid/t4.flac',
      ],
    });
    await flushMicrotasks(30);
    expect(getPrebufferStats().cachedCount).toBe(3);

    // Shrink setting to 1 song -> t3 and t4 evicted and revoked immediately
    configurePrebuffer({ maxUpcomingTracks: 1 });
    expect(getPrebufferStats().cachedCount).toBe(1);
    expect(hasPrebufferedTrack('https://music.example.invalid/t2.flac')).toBe(true);
    expect(hasPrebufferedTrack('https://music.example.invalid/t3.flac')).toBe(false);
    expect(hasPrebufferedTrack('https://music.example.invalid/t4.flac')).toBe(false);
    expect(revokeObjectURLSpy).toHaveBeenCalledTimes(2);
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

    // Once the minimum hold time has elapsed, yield turns off and buffers both upcoming tracks
    setPrebufferYielded(false, 'playing', { now: baseNow + PREBUFFER_YIELD_MIN_HOLD_MS + 100 });
    await flushMicrotasks(30);
    expect(isPrebufferYielded()).toBe(false);
    expect(hasPrebufferedTrack('https://music.example.invalid/t2.flac')).toBe(true);
    expect(hasPrebufferedTrack('https://music.example.invalid/t3.flac')).toBe(true);
  });

  test('Keeps the default of 2 upcoming tracks', () => {
    expect(DEFAULT_PREBUFFER_TRACKS).toBe(2);
    expect(getPrebufferStats().maxUpcomingTracks).toBe(2);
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
});
