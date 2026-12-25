// Tests generated using AI

describe('Testing "store" playback persistence hygiene', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.resetModules();
    localStorage.clear();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test('sessionModel.setPlayingTrackProgress returns the same reference when value is unchanged', async () => {
    // Load store first to avoid circular models.session -> bridge -> store init order in tests.
    await import('./store');
    const { sessionModel } = await import('./models.session');
    const initial = { playingTrackProgress: 30000, volumeLevel: 80 };
    const same = sessionModel.reducers.setPlayingTrackProgress(initial, 30000);
    expect(same).toBe(initial);

    const updated = sessionModel.reducers.setPlayingTrackProgress(initial, 60000);
    expect(updated).not.toBe(initial);
    expect(updated.playingTrackProgress).toBe(60000);
  });

  test('isOnlyPlayingTrackProgressChanged identifies progress-only session diffs accurately', async () => {
    const { isOnlyPlayingTrackProgressChanged } = await import('./store');
    const a = { playingTrackProgress: 0, playingTrackIndex: 1, volumeLevel: 80 };
    const b = { playingTrackProgress: 30000, playingTrackIndex: 1, volumeLevel: 80 };
    const c = { playingTrackProgress: 30000, playingTrackIndex: 2, volumeLevel: 80 };

    expect(isOnlyPlayingTrackProgressChanged(a, a)).toBe(false);
    expect(isOnlyPlayingTrackProgressChanged(a, b)).toBe(true);
    expect(isOnlyPlayingTrackProgressChanged(a, c)).toBe(false);
    expect(isOnlyPlayingTrackProgressChanged(null, b)).toBe(false);
  });

  test('skips debounced localStorage.setItem for progress-only updates while playing, but persists on flush or setting change', async () => {
    const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
    const { default: store, flushStorePersistence } = await import('./store');

    store.dispatch.appModel.setAppState({
      loggedIn: true,
      currentAccount: { userId: 'u-123' },
    });
    store.dispatch.playerModel.setPlayerState({ playerPlaying: true });
    store.dispatch.sessionModel.setSessionState({
      playingTrackIndex: 0,
      playingTrackProgress: 0,
    });
    vi.advanceTimersByTime(150);

    const sessionWrites = () => setItemSpy.mock.calls.filter(([k]) => String(k).includes('session'));
    expect(sessionWrites()).toHaveLength(1);

    // Periodic 30s progress ticks during active playback must NOT trigger synchronous localStorage writes
    store.dispatch.sessionModel.setPlayingTrackProgress(30000);
    vi.advanceTimersByTime(150);
    store.dispatch.sessionModel.setPlayingTrackProgress(60000);
    vi.advanceTimersByTime(150);
    expect(sessionWrites()).toHaveLength(1);

    // flushStorePersistence() (called on pause, stop, seek, tab hide, unload) MUST persist the latest progress
    flushStorePersistence();
    expect(sessionWrites()).toHaveLength(2);
    const flushedPayload = JSON.parse(String(sessionWrites().at(-1)?.[1]));
    expect(flushedPayload.playingTrackProgress).toBe(60000);

    // Another progress-only tick while playing is skipped again
    store.dispatch.sessionModel.setPlayingTrackProgress(90000);
    vi.advanceTimersByTime(150);
    expect(sessionWrites()).toHaveLength(2);

    // Changing any non-progress setting (e.g. shuffle) persists immediately after debounce (with latest progress)
    store.dispatch.sessionModel.setSessionState({ playingShuffle: true });
    vi.advanceTimersByTime(150);
    expect(sessionWrites()).toHaveLength(3);
    const updatedPayload = JSON.parse(String(sessionWrites().at(-1)?.[1]));
    expect(updatedPayload.playingShuffle).toBe(true);
    expect(updatedPayload.playingTrackProgress).toBe(90000);
  });
});
