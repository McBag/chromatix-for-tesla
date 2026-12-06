/**
 * Dead zone (network stall) and seek-after-resume behaviour of the native player.
 * Each test reimports the modules so module-level state starts fresh.
 */

import { MockHTMLAudioElement } from '../../../__mocks__/HTMLAudioElement';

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

const load = async () => {
  const player = await import('./player.native');
  const stall = await import('./networkStall');
  const pauseLock = await import('./pauseLock');
  return { player, stall, pauseLock };
};

type Mods = Awaited<ReturnType<typeof load>>;

describe('native player: network stall vs. pause lock', () => {
  let m: Mods;
  const el = () => createdElements[0] as MockHTMLAudioElement & { error?: { code: number } | null };

  beforeEach(async () => {
    vi.resetModules();
    localStorage.removeItem('chromatix_pause_lock_v1');
    createdElements = [];
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    m = await load();
    m.player.init({
      volumeLevel: 75,
      volumeMuted: false,
      onLoadStart: vi.fn(),
      onCanPlay: vi.fn(),
      onEnded: vi.fn(),
      onError: vi.fn(),
    });
    m.player.loadTrack('http://example.com/track1.mp3', 0, true, 200000);
    await Promise.resolve();
    el().paused = false;
    el().currentTime = 95;
    el().mockTriggerEvent('timeupdate');
  });

  afterEach(() => {
    m.stall.resetNetworkStallMemory();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  });

  test('a pause after the buffer ran dry is a network stall, not an external pause lock', () => {
    const onExternalPause = vi.fn();
    m.player.setExternalPauseCallback(onExternalPause);

    el().mockTriggerEvent('waiting');
    el().readyState = 2;
    el().paused = true;
    el().mockTriggerEvent('pause');

    expect(onExternalPause).not.toHaveBeenCalled();
    expect(m.player.isManualPause()).toBe(false);
    expect(m.pauseLock.getPauseSource()).toBeNull();
    expect(m.stall.isNetworkStallActive()).toBe(true);
    expect(m.stall.getNetworkStallState().positionSec).toBeCloseTo(95, 1);
  });

  test('a pause while offline never engages the pause lock', () => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    el().paused = true;
    el().mockTriggerEvent('pause');
    expect(m.player.isManualPause()).toBe(false);
    expect(m.stall.isNetworkStallActive()).toBe(true);
  });

  test('a Grok/OS pause with a healthy buffer still locks playback (no auto-resume)', () => {
    const onExternalPause = vi.fn();
    m.player.setExternalPauseCallback(onExternalPause);
    el().readyState = 4;
    el().paused = true;
    el().mockTriggerEvent('pause');
    expect(onExternalPause).toHaveBeenCalledTimes(1);
    expect(m.pauseLock.getPauseSource()).toBe('external');
    expect(m.stall.isNetworkStallActive()).toBe(false);
  });

  test('a fresh external pause is reclassified when the network failure surfaces right after it', () => {
    el().readyState = 4;
    el().paused = true;
    el().mockTriggerEvent('pause');
    expect(m.pauseLock.getPauseSource()).toBe('external');

    expect(m.player.reclassifyRecentExternalPause(5000)).toBe(true);
    expect(m.player.isManualPause()).toBe(false);
    expect(m.pauseLock.getPauseSource()).toBeNull();
  });

  test('user, Tesla-bar and Stop pauses are never reclassified', () => {
    m.player.pause('user');
    expect(m.player.reclassifyRecentExternalPause(5000)).toBe(false);
    expect(m.player.isManualPause()).toBe(true);

    m.player.resume();
    m.player.pause('media-session');
    expect(m.player.reclassifyRecentExternalPause(5000)).toBe(false);

    m.player.hardStop();
    expect(m.player.reclassifyRecentExternalPause(5000)).toBe(false);
    expect(m.player.isManualPause()).toBe(true);
  });

  test('an old external pause is not reclassified', () => {
    el().readyState = 4;
    el().paused = true;
    el().mockTriggerEvent('pause');
    expect(m.player.reclassifyRecentExternalPause(5000, Date.now() + 60000)).toBe(false);
    expect(m.player.isManualPause()).toBe(true);
  });

  test('a manual pause during a stall cancels the auto-resume', () => {
    m.stall.beginNetworkStall('media-error-network', 95);
    m.player.pause('user');
    expect(m.stall.isNetworkStallActive()).toBe(false);
    expect(m.player.isManualPause()).toBe(true);
  });

  test('playing again ends the stall', () => {
    m.stall.beginNetworkStall('media-error-network', 95);
    el().mockTriggerEvent('playing');
    expect(m.stall.isNetworkStallActive()).toBe(false);
  });

  test('polling does not hard-reload a broken element during a stall, a forced recovery does', () => {
    m.stall.beginNetworkStall('media-error-network', 95);
    el().error = { code: 2 };
    const loadSpy = vi.spyOn(el(), 'load');

    m.player.recoverToSavedPosition(true);
    expect(loadSpy).not.toHaveBeenCalled();

    m.player.recoverToSavedPosition(true, { force: true });
    expect(loadSpy).toHaveBeenCalledTimes(1);
    expect(m.player.getPendingSeekSec()).toBeCloseTo(95, 1);
  });

  test('forceReload reloads the same src at the saved position', () => {
    const loadSpy = vi.spyOn(el(), 'load');
    m.player.loadTrack('http://example.com/track1.mp3', 95000, true, 200000, { forceReload: true });
    expect(loadSpy).toHaveBeenCalledTimes(1);
    expect(el().currentTime).toBeCloseTo(95, 1);
  });
});

describe('native player: seek after a mid-song resume', () => {
  let m: Mods;
  const el = () => createdElements[0];

  beforeEach(async () => {
    vi.resetModules();
    localStorage.removeItem('chromatix_pause_lock_v1');
    createdElements = [];
    m = await load();
    m.player.init({
      volumeLevel: 75,
      volumeMuted: false,
      onLoadStart: vi.fn(),
      onCanPlay: vi.fn(),
      onEnded: vi.fn(),
      onError: vi.fn(),
    });
  });

  test('a seek target that playback has passed is retired, so recovery does not jump back', async () => {
    // Paused reload at 120 s, then resume.
    m.player.loadTrack('http://example.com/track1.mp3', 120000, false, 300000);
    m.player.resume();
    await Promise.resolve();
    // Scrub back to 30 s; playback continues to 60 s.
    m.player.setProgress(30000);
    el().currentTime = 60;
    el().mockTriggerEvent('timeupdate');
    expect(m.player.getPendingSeekSec()).toBeNull();

    // Buffer collapse resets the element; recovery must come back at 60 s, not 30 s / 120 s.
    el().currentTime = 0;
    (el() as any).error = { code: 2 };
    m.player.recoverToSavedPosition(true);
    expect(m.player.getPendingSeekSec()).toBeCloseTo(60, 1);
  });

  test('a seek before metadata lands on loadedmetadata', () => {
    m.player.loadTrack('http://example.com/track1.mp3', 120000, false, 300000);
    el().readyState = 0;
    m.player.setProgress(30000);
    el().currentTime = 0; // browser reset while loading
    el().readyState = 1;
    el().mockTriggerEvent('loadedmetadata');
    expect(el().currentTime).toBeCloseTo(30, 1);
  });

  test('a seek inside the buffer clears the pending target on seeked', () => {
    m.player.loadTrack('http://example.com/track1.mp3', 0, true, 300000);
    (el() as any).seeking = true;
    m.player.setProgress(45000);
    expect(m.player.getPendingSeekSec()).toBeCloseTo(45, 1);
    (el() as any).seeking = false;
    el().mockTriggerEvent('seeked');
    expect(m.player.getPendingSeekSec()).toBeNull();
    expect(m.player.getPlaybackProgressMs()).toBeCloseTo(45000, -2);
  });
});
