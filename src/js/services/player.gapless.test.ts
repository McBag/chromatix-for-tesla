// Tests generated using AI

import {
  canUseGaplessForEntry,
  getGaplessCurrentTimeSec,
  getGaplessDurationSec,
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
  let createdSources: FakeSource[] = [];
  let createdCtxOptions: Array<AudioContextOptions | undefined> = [];
  let gainValues: number[] = [];
  let decodeShouldFail = false;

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
      return {
        duration: dur,
        length: Math.round(dur * 44100),
        sampleRate: 44100,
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
    createdSources = [];
    createdCtxOptions = [];
    gainValues = [];
    decodeShouldFail = false;
    vi.stubGlobal('AudioContext', FakeAudioContext);
    resetGaplessForTest();
  });

  afterEach(() => {
    resetGaplessForTest();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test('Schedules Track +1 at exact hardware endCtxTime (0.000ms gap) and promotes seamlessly', async () => {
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
    expect(createdSources[0].startedAt).toBe(10.0);

    // Prepare & schedule Track +1 while Track 1 is playing
    setGaplessNextRemoteSrc(entry2.remoteSrc);
    const nextReady = await prepareGaplessNextEntry(entry2);
    expect(nextReady).toBe(true);
    expect(createdSources).toHaveLength(2);
    // Track 2 MUST be scheduled at exact end time of Track 1 (10.0 + 3.0 = 13.0)
    expect(createdSources[1].startedAt).toBe(13.0);
    expect(createdSources[1].startedOffset).toBe(0);

    // Advance hardware clock to Track 1 end -> onended fires
    fakeNowSec = 13.0;
    createdSources[0].onended?.();

    expect(onTrackPromoted).toHaveBeenCalledWith(entry2.remoteSrc);
    expect(onTrackEnded).not.toHaveBeenCalled();
    expect(isGaplessAlreadyPlayingSrc(entry2.remoteSrc)).toBe(true);
    expect(getGaplessDurationSec()).toBe(4.0);
    expect(getGaplessSnapshot().lastTransitionGapMs).toBe(0);
    expect(getGaplessSnapshot().transitionsCount).toBe(1);

    // Progress advances smoothly on Track 2
    fakeNowSec = 14.5;
    expect(getGaplessCurrentTimeSec()).toBeCloseTo(1.5, 4);
  });

  test('Pause, Resume, Seek, and Volume reschedule Track +1 accurately without drift', async () => {
    initGapless({ onTrackPromoted: vi.fn(), onTrackEnded: vi.fn(), onError: vi.fn() });

    const entry1 = makeEntry('https://music.example.invalid/t1.flac', 4096, 10.0);
    const entry2 = makeEntry('https://music.example.invalid/t2.flac', 4096, 5.0);

    await loadGaplessEntry(entry1, { play: true });
    setGaplessNextRemoteSrc(entry2.remoteSrc);
    await prepareGaplessNextEntry(entry2);

    // Initial schedule: 10.0 + 10.0 = 20.0
    expect(createdSources[1].startedAt).toBe(20.0);

    // Pause at 12.5s (position 2.5s) -> cancels scheduled next
    fakeNowSec = 12.5;
    const pausedAt = pauseGapless();
    expect(pausedAt).toBeCloseTo(2.5, 4);
    expect(isGaplessPlaying()).toBe(false);
    expect(createdSources[1].stopped).toBe(true);

    // Resume at hardware clock 30.0s -> resumes at 2.5s, schedules Track +1 at 30.0 + 7.5 = 37.5s
    fakeNowSec = 30.0;
    expect(await resumeGapless()).toBe(true);
    expect(isGaplessPlaying()).toBe(true);
    const resumedActive = createdSources[2];
    const rescheduledNext = createdSources[3];
    expect(resumedActive.startedAt).toBe(30.0);
    expect(resumedActive.startedOffset).toBeCloseTo(2.5, 4);
    expect(rescheduledNext.startedAt).toBeCloseTo(37.5, 4);

    // Seek to 8.0s at clock 31.0s -> reschedules Track +1 at 31.0 + 2.0 = 33.0s
    fakeNowSec = 31.0;
    expect(seekGapless(8.0)).toBe(true);
    expect(rescheduledNext.stopped).toBe(true);
    const seekedActive = createdSources[4];
    const seekedNext = createdSources[5];
    expect(seekedActive.startedOffset).toBeCloseTo(8.0, 4);
    expect(seekedNext.startedAt).toBeCloseTo(33.0, 4);

    // Volume update writes to GainNode
    setGaplessVolume(0.45);
    expect(gainValues.at(-1)).toBeCloseTo(0.45, 4);
  });

  test('Handles Repeat-1 gaplessly without re-decoding and supports cold audio -> Web Audio handoff', async () => {
    const onTrackPromoted = vi.fn();
    initGapless({ onTrackPromoted, onTrackEnded: vi.fn(), onError: vi.fn() });

    const entry1 = makeEntry('https://music.example.invalid/t1.flac', 4096, 4.0);
    await loadGaplessEntry(entry1, { play: true });

    // Repeat-1: next track === active track -> schedules immediately using active.buffer!
    setGaplessNextRemoteSrc(entry1.remoteSrc);
    expect(createdSources).toHaveLength(2);
    expect(createdSources[1].startedAt).toBe(14.0);

    // Tick-based promotion backup (if background tab throttled onended)
    fakeNowSec = 14.0;
    tickGapless();
    expect(onTrackPromoted).toHaveBeenCalledWith(entry1.remoteSrc);

    // Cold audio -> pre-decoded Web Audio handoff
    stopGapless();
    const entry2 = makeEntry('https://music.example.invalid/t2.flac', 4096, 5.0);
    setGaplessNextRemoteSrc(entry2.remoteSrc);
    await prepareGaplessNextEntry(entry2);
    expect(hasDecodedNextFor(entry2.remoteSrc)).toBe(true);
    expect(startDecodedNextHandoff(entry2.remoteSrc, 0.01)).toBe(true);
    expect(isGaplessAlreadyPlayingSrc(entry2.remoteSrc)).toBe(true);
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
