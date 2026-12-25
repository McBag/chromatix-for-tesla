// Tests generated using AI

import {
  adoptScheduledGaplessNext,
  canUseGaplessForEntry,
  GAPLESS_START_LOOKAHEAD_SEC,
  getExactBufferDurationSec,
  getGaplessCurrentTimeSec,
  getGaplessDurationSec,
  getGaplessOutputLatencySec,
  getGaplessSnapshot,
  hasDecodedNextFor,
  hasScheduledNextFor,
  initGapless,
  isGaplessActive,
  isGaplessAlreadyPlayingSrc,
  isGaplessDecodeInFlightFor,
  isGaplessPlaying,
  loadGaplessEntry,
  MAX_GAPLESS_BLOB_BYTES,
  pauseGapless,
  prepareGaplessNextEntry,
  resetGaplessForTest,
  resumeGapless,
  seekGapless,
  setGaplessEnabled,
  setGaplessNextRemoteSrc,
  setGaplessVolume,
  startDecodedNextHandoff,
  stopGapless,
  tickGapless,
} from './player.gapless';
import type { PrebufferEntry } from './trackPrebuffer';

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

const makeEntry = (remoteSrc: string, bytes = 4096, durationHintSec = 3): PrebufferEntry => {
  // Encode duration hint in first 4 bytes so our fake decodeAudioData knows the track duration.
  const buf = new ArrayBuffer(Math.max(8, Math.min(bytes, 16)));
  new DataView(buf).setFloat32(0, durationHintSec, true);
  const blob = new Blob([buf], { type: 'audio/flac' });
  Object.defineProperty(blob, 'size', { value: bytes });
  return {
    remoteSrc,
    blob,
    blobUrl: `blob:http://localhost/${encodeURIComponent(remoteSrc)}`,
    bytes,
    contentType: 'audio/flac',
    createdAt: Date.now(),
  };
};

describe('Testing "player.gapless" Web Audio gapless engine', () => {
  let fakeNowSec = 0;
  let fakeState: AudioContextState = 'running';
  let fakeBaseLatency = 0;
  let fakeOutputLatency = 0;
  let fakeOutputTimestamp: AudioTimestamp | null = null;
  let createdSources: FakeSource[] = [];
  let createdCtxOptions: Array<AudioContextOptions | undefined> = [];
  let gainValues: number[] = [];
  let decodeShouldFail = false;
  let customBufferFactory: ((dur: number) => AudioBuffer) | null = null;

  class FakeAudioContext {
    constructor(options?: AudioContextOptions) {
      createdCtxOptions.push(options);
    }
    get currentTime() {
      return fakeNowSec;
    }
    get state() {
      return fakeState;
    }
    get baseLatency() {
      return fakeBaseLatency;
    }
    get outputLatency() {
      return fakeOutputLatency;
    }
    getOutputTimestamp = vi.fn(() => fakeOutputTimestamp ?? { contextTime: 0, performanceTime: 0 });
    destination = {};
    createGain = vi.fn(() => {
      const node = {
        gain: {
          value: 1,
          setValueAtTime: vi.fn((v: number) => {
            node.gain.value = v;
            gainValues.push(v);
          }),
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
      const dur = new DataView(buf).getFloat32(0, true) || 3;
      if (customBufferFactory) return customBufferFactory(dur);
      return {
        duration: dur,
        length: Math.round(dur * 48000),
        sampleRate: 48000,
        numberOfChannels: 2,
      } as AudioBuffer;
    });
    resume = vi.fn(async () => {
      fakeState = 'running';
    });
    close = vi.fn(async () => {
      fakeState = 'closed';
    });
  }

  beforeEach(() => {
    fakeNowSec = 10.0;
    fakeState = 'running';
    fakeBaseLatency = 0;
    fakeOutputLatency = 0;
    fakeOutputTimestamp = null;
    createdSources = [];
    createdCtxOptions = [];
    gainValues = [];
    decodeShouldFail = false;
    customBufferFactory = null;
    vi.stubGlobal('AudioContext', FakeAudioContext);
    resetGaplessForTest();
  });

  afterEach(() => {
    resetGaplessForTest();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test('Schedules Track +1 at exact hardware endCtxTime (0.000ms gap) using future lookahead and promotes seamlessly', async () => {
    const onTrackPromoted = vi.fn();
    const onTrackEnded = vi.fn();
    initGapless({ onTrackPromoted, onTrackEnded, onError: vi.fn() });

    const entry1 = makeEntry('https://music.example.invalid/t1.flac', 4096, 3.0);
    const entry2 = makeEntry('https://music.example.invalid/t2.flac', 4096, 4.0);

    const ok = await loadGaplessEntry(entry1, { play: true });
    expect(ok).toBe(true);
    expect(isGaplessActive()).toBe(true);
    expect(isGaplessPlaying()).toBe(true);
    expect(getGaplessDurationSec()).toBe(3.0);
    const expectedStart1 = 10.0 + GAPLESS_START_LOOKAHEAD_SEC;
    expect(createdSources[0].startedAt).toBeCloseTo(expectedStart1, 9);

    // Prepare & schedule Track +1 while Track 1 is playing
    setGaplessNextRemoteSrc(entry2.remoteSrc);
    const nextReady = await prepareGaplessNextEntry(entry2);
    expect(nextReady).toBe(true);
    expect(createdSources).toHaveLength(2);
    // Track 2 MUST be scheduled at exact end time of Track 1 (expectedStart1 + 3.0)
    expect(createdSources[1].startedAt).toBeCloseTo(expectedStart1 + 3.0, 9);
    expect(createdSources[1].startedOffset).toBe(0);

    // Advance hardware clock to Track 1 end -> onended fires
    fakeNowSec = expectedStart1 + 3.0;
    createdSources[0].onended?.();

    expect(onTrackPromoted).toHaveBeenCalledWith(entry2.remoteSrc);
    expect(onTrackEnded).not.toHaveBeenCalled();
    expect(isGaplessAlreadyPlayingSrc(entry2.remoteSrc)).toBe(true);
    expect(getGaplessDurationSec()).toBe(4.0);
    expect(getGaplessSnapshot().lastTransitionGapMs).toBe(0);
    expect(getGaplessSnapshot().transitionsCount).toBe(1);

    // Progress advances smoothly on Track 2
    fakeNowSec = expectedStart1 + 4.5;
    expect(getGaplessCurrentTimeSec()).toBeCloseTo(1.5, 4);
  });

  test('Pause, Resume, Seek, and Volume reschedule Track +1 accurately without drift or double playback', async () => {
    initGapless({ onTrackPromoted: vi.fn(), onTrackEnded: vi.fn(), onError: vi.fn() });

    const entry1 = makeEntry('https://music.example.invalid/t1.flac', 4096, 10.0);
    const entry2 = makeEntry('https://music.example.invalid/t2.flac', 4096, 5.0);

    await loadGaplessEntry(entry1, { play: true });
    setGaplessNextRemoteSrc(entry2.remoteSrc);
    await prepareGaplessNextEntry(entry2);

    const start1 = 10.0 + GAPLESS_START_LOOKAHEAD_SEC;
    // Initial schedule: start1 + 10.0
    expect(createdSources[1].startedAt).toBeCloseTo(start1 + 10.0, 9);

    // Pause at start1 + 2.5s (position 2.5s) -> cancels scheduled next immediately (stop + disconnect)
    fakeNowSec = start1 + 2.5;
    const pausedAt = pauseGapless();
    expect(pausedAt).toBeCloseTo(2.5, 4);
    expect(isGaplessPlaying()).toBe(false);
    expect(createdSources[1].stopped).toBe(true);
    expect(createdSources[1].disconnected).toBe(true);

    // Resume at hardware clock 30.0s -> resumes at 2.5s with lookahead, schedules Track +1 at start2 + 7.5s
    fakeNowSec = 30.0;
    expect(await resumeGapless()).toBe(true);
    expect(isGaplessPlaying()).toBe(true);
    const resumedActive = createdSources[2];
    const rescheduledNext = createdSources[3];
    const start2 = 30.0 + GAPLESS_START_LOOKAHEAD_SEC;
    expect(resumedActive.startedAt).toBeCloseTo(start2, 9);
    expect(resumedActive.startedOffset).toBeCloseTo(2.5, 4);
    expect(rescheduledNext.startedAt).toBeCloseTo(start2 + 7.5, 9);

    // Seek to 8.0s at clock 31.0s -> cancels old next and reschedules Track +1 at start3 + 2.0s
    fakeNowSec = 31.0;
    expect(seekGapless(8.0)).toBe(true);
    expect(rescheduledNext.stopped).toBe(true);
    expect(rescheduledNext.disconnected).toBe(true);
    const seekedActive = createdSources[4];
    const seekedNext = createdSources[5];
    const start3 = 31.0 + GAPLESS_START_LOOKAHEAD_SEC;
    expect(seekedActive.startedOffset).toBeCloseTo(8.0, 4);
    expect(seekedNext.startedAt).toBeCloseTo(start3 + 2.0, 9);

    // Volume update writes to GainNode
    setGaplessVolume(0.45);
    expect(gainValues.at(-1)).toBeCloseTo(0.45, 4);
  });

  test('Handles Repeat-1 gaplessly without re-decoding and never clips final samples in tickGapless', async () => {
    const onTrackPromoted = vi.fn();
    initGapless({ onTrackPromoted, onTrackEnded: vi.fn(), onError: vi.fn() });

    const entry1 = makeEntry('https://music.example.invalid/t1.flac', 4096, 4.0);
    await loadGaplessEntry(entry1, { play: true });

    const start1 = 10.0 + GAPLESS_START_LOOKAHEAD_SEC;
    // Repeat-1: next track === active track -> schedules immediately using active.buffer!
    setGaplessNextRemoteSrc(entry1.remoteSrc);
    expect(createdSources).toHaveLength(2);
    expect(createdSources[1].startedAt).toBeCloseTo(start1 + 4.0, 9);

    // 1ms BEFORE endCtxTime: tickGapless MUST NOT prematurely promote or disconnect Track 1!
    fakeNowSec = start1 + 4.0 - 0.001;
    tickGapless();
    expect(onTrackPromoted).not.toHaveBeenCalled();
    expect(createdSources[0].disconnected).toBe(false);

    // Strictly past endCtxTime + 5ms margin: tick-based fallback promotes cleanly
    fakeNowSec = start1 + 4.0 + 0.006;
    tickGapless();
    expect(onTrackPromoted).toHaveBeenCalledWith(entry1.remoteSrc);

    // Cold audio -> pre-decoded Web Audio handoff
    stopGapless();
    const entry2 = makeEntry('https://music.example.invalid/t2.flac', 4096, 5.0);
    setGaplessNextRemoteSrc(entry2.remoteSrc);
    await prepareGaplessNextEntry(entry2);
    expect(hasDecodedNextFor(entry2.remoteSrc)).toBe(true);
    expect(startDecodedNextHandoff(entry2.remoteSrc, 0.05)).toBe(true);
    expect(isGaplessAlreadyPlayingSrc(entry2.remoteSrc)).toBe(true);
  });

  test('Uses sample-exact length/sampleRate duration rather than rounded buffer.duration across multi-track chain', async () => {
    initGapless({ onTrackPromoted: vi.fn(), onTrackEnded: vi.fn(), onError: vi.fn() });
    // Simulate a 44.1kHz -> 48kHz buffer whose exact sample count differs slightly from rounded .duration
    const exactSamples = 144_017; // 144017 / 48000 = 3.000354166666...s
    const exactDur = exactSamples / 48000;
    customBufferFactory = () =>
      ({
        duration: 3.0, // deliberately rounded
        length: exactSamples,
        sampleRate: 48000,
        numberOfChannels: 2,
      }) as AudioBuffer;

    const e1 = makeEntry('https://music.example.invalid/a1.flac', 4096, 3.0);
    const e2 = makeEntry('https://music.example.invalid/a2.flac', 4096, 3.0);
    const e3 = makeEntry('https://music.example.invalid/a3.flac', 4096, 3.0);

    await loadGaplessEntry(e1, { play: true });
    expect(getExactBufferDurationSec(createdSources[0].buffer!)).toBe(exactDur);
    expect(getGaplessDurationSec()).toBe(exactDur);

    setGaplessNextRemoteSrc(e2.remoteSrc);
    await prepareGaplessNextEntry(e2);
    const start1 = createdSources[0].startedAt!;
    expect(createdSources[1].startedAt).toBe(start1 + exactDur);

    // Promote Track 2, then schedule Track 3 -> zero cumulative drift
    fakeNowSec = start1 + exactDur;
    createdSources[0].onended?.();
    setGaplessNextRemoteSrc(e3.remoteSrc);
    await prepareGaplessNextEntry(e3);
    expect(createdSources[2].startedAt).toBe(start1 + exactDur + exactDur);
    expect(getGaplessSnapshot().lastTransitionGapMs).toBe(0);
  });

  test('Compensates Web Audio outputLatency/baseLatency and getOutputTimestamp on Track 1 (<audio>) -> Track 2 handoff', async () => {
    initGapless({ onTrackPromoted: vi.fn(), onTrackEnded: vi.fn(), onError: vi.fn() });

    // Case 1: baseLatency + outputLatency fallback (e.g. latencyHint: 'playback' = 80ms)
    fakeBaseLatency = 0.05;
    fakeOutputLatency = 0.03;
    const entry2 = makeEntry('https://music.example.invalid/t2.flac', 4096, 5.0);
    setGaplessNextRemoteSrc(entry2.remoteSrc);
    await prepareGaplessNextEntry(entry2);
    expect(getGaplessOutputLatencySec()).toBeCloseTo(0.08, 6);

    // Track 1 (<audio>) has 200ms remaining at speakers -> render start must be ctx.currentTime + 120ms
    expect(startDecodedNextHandoff(entry2.remoteSrc, 0.2)).toBe(true);
    expect(createdSources[0].startedAt).toBeCloseTo(10.0 + 0.12, 6);
    expect(getGaplessSnapshot().lastTransitionGapMs).toBe(0);

    // Case 2: getOutputTimestamp() available (measured latency = 95ms)
    stopGapless();
    fakeNowSec = 20.0;
    const perfSpy = vi.spyOn(performance, 'now').mockReturnValue(5000);
    fakeOutputTimestamp = { contextTime: 19.905, performanceTime: 5000 };
    const entry3 = makeEntry('https://music.example.invalid/t3.flac', 4096, 6.0);
    setGaplessNextRemoteSrc(entry3.remoteSrc);
    await prepareGaplessNextEntry(entry3);
    expect(getGaplessOutputLatencySec()).toBeCloseTo(0.095, 6);

    // 220ms remaining at speakers -> render start = 19.905 + 0.220 = 20.125 (125ms render lead)
    expect(startDecodedNextHandoff(entry3.remoteSrc, 0.22)).toBe(true);
    expect(createdSources[1].startedAt).toBeCloseTo(20.125, 6);
    expect(getGaplessSnapshot().lastTransitionGapMs).toBe(0);
    perfSpy.mockRestore();
  });

  test('Adopted imminent scheduledNext is not cancelled when store immediately queues Track N+2', async () => {
    const onTrackPromoted = vi.fn();
    initGapless({ onTrackPromoted, onTrackEnded: vi.fn(), onError: vi.fn() });

    const e1 = makeEntry('https://music.example.invalid/t1.flac', 4096, 3.0);
    const e2 = makeEntry('https://music.example.invalid/t2.flac', 4096, 4.0);
    const e3 = makeEntry('https://music.example.invalid/t3.flac', 4096, 5.0);

    await loadGaplessEntry(e1, { play: true });
    setGaplessNextRemoteSrc(e2.remoteSrc);
    await prepareGaplessNextEntry(e2);
    const start1 = createdSources[0].startedAt!;
    const scheduledT2 = createdSources[1];

    // 80ms before boundary: store adopts Track 2 and immediately sets next track to Track 3
    fakeNowSec = start1 + 2.92;
    expect(adoptScheduledGaplessNext(e2.remoteSrc, 0)).toBe(true);
    setGaplessNextRemoteSrc(e3.remoteSrc);

    // Track 2's scheduled source MUST remain intact (not stopped/disconnected!)
    expect(scheduledT2.stopped).toBe(false);
    expect(scheduledT2.disconnected).toBe(false);

    // Boundary arrives -> Track 2 promotes without double-calling onTrackPromoted
    fakeNowSec = start1 + 3.0;
    createdSources[0].onended?.();
    expect(isGaplessAlreadyPlayingSrc(e2.remoteSrc)).toBe(true);
    expect(onTrackPromoted).not.toHaveBeenCalled();

    // Now Track 3 decodes and schedules seamlessly at Track 2's exact end
    await prepareGaplessNextEntry(e3);
    expect(hasScheduledNextFor(e3.remoteSrc)).toBe(true);
    expect(createdSources[2].startedAt).toBeCloseTo(start1 + 7.0, 9);
  });

  test('Pause during pending resumeGapless aborts resume; loadGaplessEntry stops old track before async decode', async () => {
    let resolveResume!: () => void;
    let resolveDecode!: (buf: AudioBuffer) => void;
    class ControlledAudioContext extends FakeAudioContext {
      override resume = vi.fn(
        () =>
          new Promise<void>((resolve) => {
            resolveResume = () => {
              fakeState = 'running';
              resolve();
            };
          })
      );
      override decodeAudioData = vi.fn((buf: ArrayBuffer) => {
        const dur = new DataView(buf).getFloat32(0, true) || 3;
        if (dur === 9) {
          return new Promise<AudioBuffer>((resolve) => {
            resolveDecode = resolve;
          });
        }
        return Promise.resolve({
          duration: dur,
          length: Math.round(dur * 48000),
          sampleRate: 48000,
          numberOfChannels: 2,
        } as AudioBuffer);
      });
    }
    vi.stubGlobal('AudioContext', ControlledAudioContext);
    resetGaplessForTest();
    initGapless({ onTrackPromoted: vi.fn(), onTrackEnded: vi.fn(), onError: vi.fn() });

    const e1 = makeEntry('https://music.example.invalid/t1.flac', 4096, 5.0);
    const e2 = makeEntry('https://music.example.invalid/t2.flac', 4096, 9.0);
    await loadGaplessEntry(e1, { play: true });
    pauseGapless();
    fakeState = 'suspended';

    // Start resume, then pause again BEFORE AudioContext.resume() resolves
    const resumePromise = resumeGapless();
    pauseGapless();
    resolveResume();
    expect(await resumePromise).toBe(false);
    expect(isGaplessPlaying()).toBe(false);

    // Start playing e1 again, then skip to e2 (slow decode) -> e1 must stop immediately before decode resolves
    fakeState = 'running';
    await loadGaplessEntry(e1, { play: true });
    const oldSource = createdSources.at(-1)!;
    const loadE2 = loadGaplessEntry(e2, { play: true });
    expect(oldSource.stopped).toBe(true);
    expect(oldSource.disconnected).toBe(true);

    // Finish decoding e2
    await vi.waitFor(() => {
      expect(typeof resolveDecode).toBe('function');
    });
    resolveDecode({ duration: 9, length: 9 * 48000, sampleRate: 48000, numberOfChannels: 2 } as AudioBuffer);
    expect(await loadE2).toBe(true);
    expect(isGaplessAlreadyPlayingSrc(e2.remoteSrc)).toBe(true);
  });

  test('Gracefully falls back to HTMLAudioElement for oversized blobs, decode errors, or disabled setting', async () => {
    const onError = vi.fn();
    initGapless({ onTrackPromoted: vi.fn(), onTrackEnded: vi.fn(), onError });

    const hugeEntry = makeEntry('https://music.example.invalid/huge.flac', MAX_GAPLESS_BLOB_BYTES + 1, 300);
    expect(canUseGaplessForEntry(hugeEntry)).toBe(false);
    expect(await loadGaplessEntry(hugeEntry, { play: true })).toBe(false);

    // Decode failure falls back cleanly
    decodeShouldFail = true;
    const normalEntry = makeEntry('https://music.example.invalid/corrupt.flac', 4096, 3.0);
    expect(await loadGaplessEntry(normalEntry, { play: true })).toBe(false);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(isGaplessActive()).toBe(false);

    // Disabled setting refuses Web Audio and cancels scheduled next
    decodeShouldFail = false;
    setGaplessEnabled(false);
    expect(canUseGaplessForEntry(normalEntry)).toBe(false);
  });

  test('Creates AudioContext with latencyHint="playback" and exposes scheduled/in-flight guards', async () => {
    initGapless({ onTrackPromoted: vi.fn(), onTrackEnded: vi.fn(), onError: vi.fn() });

    const entry1 = makeEntry('https://music.example.invalid/t1.flac', 4096, 4.0);
    const entry2 = makeEntry('https://music.example.invalid/t2.flac', 4096, 5.0);

    await loadGaplessEntry(entry1, { play: true });
    expect(createdCtxOptions[0]).toEqual({ latencyHint: 'playback' });

    setGaplessNextRemoteSrc(entry2.remoteSrc);
    expect(hasScheduledNextFor(entry2.remoteSrc)).toBe(false);
    expect(isGaplessDecodeInFlightFor(entry2.remoteSrc)).toBe(false);

    const decodePromise = prepareGaplessNextEntry(entry2);
    expect(isGaplessDecodeInFlightFor(entry2.remoteSrc)).toBe(true);
    await decodePromise;

    expect(isGaplessDecodeInFlightFor(entry2.remoteSrc)).toBe(false);
    expect(hasScheduledNextFor(entry2.remoteSrc)).toBe(true);
  });

  test('Falls back cleanly to default AudioContext constructor if options object throws', async () => {
    let calls = 0;
    class StrictAudioContext extends FakeAudioContext {
      constructor(options?: AudioContextOptions) {
        calls += 1;
        if (options !== undefined) {
          throw new TypeError('options unsupported');
        }
        super(options);
      }
    }
    vi.stubGlobal('AudioContext', StrictAudioContext);
    resetGaplessForTest();
    initGapless({ onTrackPromoted: vi.fn(), onTrackEnded: vi.fn(), onError: vi.fn() });

    const entry = makeEntry('https://music.example.invalid/t1.flac', 4096, 3.0);
    expect(await loadGaplessEntry(entry, { play: true })).toBe(true);
    expect(calls).toBe(2);
  });
});
