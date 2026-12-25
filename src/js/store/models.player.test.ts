// Tests generated using AI

import { init } from '@rematch/core';

let capturedInitParams: {
  onLoadStart: () => void;
  onCanPlay: () => void;
  onEnded: () => void;
  onError: (payload: unknown) => void;
} | null = null;

const mockElement = {
  src: 'https://example.com/track.mp3',
  paused: false,
  readyState: 0,
  error: null as unknown,
};

vi.mock('js/components', () => ({
  PlaybackErrorMessage: () => null,
}));

vi.mock('js/services/bridge', () => ({
  logPlaybackPlay: vi.fn(),
  logPlaybackPause: vi.fn(),
  logPlaybackProgress: vi.fn(),
  logPlaybackStop: vi.fn(),
  logPlaybackQuit: vi.fn(),
  getAlbumTracks: vi.fn(async () => undefined),
  getPlaylistTracks: vi.fn(async () => undefined),
}));

vi.mock('js/services/player', () => ({
  init: vi.fn((params) => {
    capturedInitParams = params;
  }),
  hydratePauseLockState: vi.fn(),
  isManualPause: vi.fn(() => false),
  setTrackEndedCallback: vi.fn(),
  setExternalPauseCallback: vi.fn(),
  setNetworkRecoveryHandlers: vi.fn(),
  setSeekCallback: vi.fn(),
  getPlaybackProgressMs: vi.fn(() => 34000),
  getCurrentPlayerElement: vi.fn(() => mockElement),
  clearManualPauseFlag: vi.fn(),
  setManualPause: vi.fn(),
  resume: vi.fn(),
  nudgeActivePlayback: vi.fn(),
  pause: vi.fn(),
  hardStop: vi.fn(),
  unload: vi.fn(),
  restart: vi.fn(),
  loadTrack: vi.fn(() => true),
  setNextTrack: vi.fn(),
  setUpcomingTracks: vi.fn(),
  setGaplessEnabled: vi.fn(),
  hasActiveSource: vi.fn(() => Boolean(mockElement.src && !mockElement.error)),
  isGaplessActive: vi.fn(() => false),
  isBrowserOffline: vi.fn(() => false),
  isNetworkStallActive: vi.fn(() => false),
  probeNetwork: vi.fn(async () => true),
  noteNetworkFailure: vi.fn(),
  setAdvanceLatchKey: vi.fn(),
}));

const storeRef: { current: any } = { current: null };

vi.mock('js/store/store', () => ({
  default: {
    getState: () => storeRef.current?.getState(),
  },
  flushStorePersistence: vi.fn(),
}));

import * as bridge from 'js/services/bridge';
import * as playerX from 'js/services/player';
import { playerModel } from './models.player';

const createPlayerTestStore = (sessionOverrides: Record<string, unknown> = {}) => {
  const store = init({
    models: {
      playerModel,
      sessionModel: {
        state: {
          volumeLevel: 100,
          volumeMuted: false,
          _manualPause: false,
          optionGaplessPlayback: true,
          currentLibrary: { libraryId: 'lib1' },
          currentServer: { serverId: 'srv1' },
          playingRepeatAll: false,
          playingRepeatOnce: false,
          playingTrackIndex: 0,
          playingTrackProgress: 34000,
          playingTrackKeys: [0],
          playingTrackCount: 1,
          playingTrackList: [
            { trackId: 't1', title: 'Baby Come On', artist: '+44', src: 'https://example.com/t1.mp3' },
          ],
          ...sessionOverrides,
        },
        reducers: {
          setSessionState(state: Record<string, unknown>, payload: Record<string, unknown>) {
            return { ...state, ...payload };
          },
          setPlayingTrackProgress(state: Record<string, unknown>, progress: number) {
            return { ...state, playingTrackProgress: progress };
          },
        },
      },
      appModel: {
        state: {
          currentService: 'plex',
          serverBaseUrl: 'https://example.com',
          userToken: 'tok',
          allAlbumTracks: {},
          allPlaylistTracks: {},
          allFolderItems: {},
        },
        reducers: {
          addNotification(state: Record<string, unknown>) {
            return state;
          },
        },
      },
    },
  });
  storeRef.current = store;
  return store as unknown as {
    getState: typeof store.getState;
    dispatch: {
      playerModel: Record<string, (...args: any[]) => any>;
      sessionModel: Record<string, (...args: any[]) => any>;
    };
  };
};

describe('playerModel playerLoading state hygiene', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    capturedInitParams = null;
    mockElement.src = 'https://example.com/track.mp3';
    mockElement.paused = false;
    mockElement.readyState = 0;
    mockElement.error = null;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test('does not set playerLoading when active element is already playing with readyState >= 3', () => {
    const store = createPlayerTestStore();
    store.dispatch.playerModel.playerInit();
    store.dispatch.playerModel.setPlayerState({ playerPlaying: true, playerLoading: false });

    mockElement.paused = false;
    mockElement.readyState = 4;

    capturedInitParams!.onLoadStart();
    vi.advanceTimersByTime(1000);

    expect(store.getState().playerModel.playerLoading).toBe(false);
  });

  test('does not set playerLoading after stop or unload triggers an empty-src loadstart', () => {
    const store = createPlayerTestStore();
    store.dispatch.playerModel.playerInit();
    store.dispatch.playerModel.setPlayerState({ playerPlaying: true, playerLoading: false });

    capturedInitParams!.onLoadStart();
    mockElement.src = '';
    store.dispatch.playerModel.playerStop();
    capturedInitParams!.onLoadStart();
    vi.advanceTimersByTime(1000);

    expect(store.getState().playerModel.playerPlaying).toBe(false);
    expect(store.getState().playerModel.playerLoading).toBe(false);
  });

  test('clears pending loadstart timer and resets playerLoading on pause and resume', () => {
    const store = createPlayerTestStore();
    store.dispatch.playerModel.playerInit();
    store.dispatch.playerModel.setPlayerState({ playerPlaying: true, playerLoading: false });

    // Slow initial load sets playerLoading after 600ms
    mockElement.readyState = 1;
    capturedInitParams!.onLoadStart();
    vi.advanceTimersByTime(650);
    expect(store.getState().playerModel.playerLoading).toBe(true);

    // Pause immediately clears playerLoading and switches playerPlaying to false
    store.dispatch.playerModel.playerPause();
    expect(store.getState().playerModel.playerPlaying).toBe(false);
    expect(store.getState().playerModel.playerLoading).toBe(false);

    // Resume on an intact element immediately switches playerPlaying to true with playerLoading false
    store.dispatch.playerModel.playerResume();
    expect(store.getState().playerModel.playerPlaying).toBe(true);
    expect(store.getState().playerModel.playerLoading).toBe(false);

    // onCanPlay also clears any pending loading state
    capturedInitParams!.onLoadStart();
    capturedInitParams!.onCanPlay();
    vi.advanceTimersByTime(1000);
    expect(store.getState().playerModel.playerLoading).toBe(false);
  });

  test('does not set playerLoading when Web Audio gapless is active', () => {
    const store = createPlayerTestStore();
    store.dispatch.playerModel.playerInit();
    store.dispatch.playerModel.setPlayerState({ playerPlaying: true, playerLoading: false });

    vi.mocked(playerX.isGaplessActive).mockReturnValueOnce(true);
    mockElement.readyState = 0;
    mockElement.paused = true;

    capturedInitParams!.onLoadStart();
    vi.advanceTimersByTime(1000);

    expect(store.getState().playerModel.playerLoading).toBe(false);
  });

  test('playerResume resumes active Web Audio gapless track even when <audio> src is empty', () => {
    const store = createPlayerTestStore();
    store.dispatch.playerModel.playerInit();
    mockElement.src = '';
    vi.mocked(playerX.hasActiveSource).mockReturnValueOnce(true);
    vi.mocked(playerX.resume).mockClear();
    vi.mocked(playerX.loadTrack).mockClear();

    store.dispatch.playerModel.playerResume();

    expect(playerX.resume).toHaveBeenCalledTimes(1);
    expect(playerX.loadTrack).not.toHaveBeenCalled();
    expect(store.getState().playerModel.playerPlaying).toBe(true);
    expect(store.getState().playerModel.playerLoading).toBe(false);
  });

  test('updateNextTrack always forwards exactly 1 upcoming track even with legacy prebufferTrackCount', () => {
    const tracks = [1, 2, 3, 4].map((n) => ({
      trackId: `t${n}`,
      title: `Track ${n}`,
      artist: 'Artist',
      src: `https://example.com/t${n}.flac`,
    }));

    const store = createPlayerTestStore({
      prebufferTrackCount: 3, // legacy value in localStorage must be ignored
      optionGaplessPlayback: true,
      playingTrackIndex: 0,
      playingTrackKeys: [0, 1, 2, 3],
      playingTrackCount: 4,
      playingTrackList: tracks,
    });

    vi.mocked(playerX.setUpcomingTracks).mockClear();
    store.dispatch.playerModel.updateNextTrack();

    expect(playerX.setGaplessEnabled).toHaveBeenLastCalledWith(true);
    expect(playerX.setUpcomingTracks).toHaveBeenLastCalledWith(expect.objectContaining({ src: tracks[0].src }), [
      expect.objectContaining({ src: tracks[1].src }),
    ]);

    // Repeat-1: upcoming window contains only the current track
    store.dispatch.sessionModel.setSessionState({ playingRepeatOnce: true });
    store.dispatch.playerModel.updateNextTrack();
    expect(playerX.setUpcomingTracks).toHaveBeenLastCalledWith(expect.objectContaining({ src: tracks[0].src }), [
      expect.objectContaining({ src: tracks[0].src }),
    ]);

    // Repeat-All at last track wraps around to Track 1 only (fixed 1-track lookahead)
    store.dispatch.sessionModel.setSessionState({
      playingRepeatOnce: false,
      playingRepeatAll: true,
      playingTrackIndex: 3,
      prebufferTrackCount: 2,
      optionGaplessPlayback: false,
    });
    store.dispatch.playerModel.updateNextTrack();
    expect(playerX.setGaplessEnabled).toHaveBeenLastCalledWith(false);
    expect(playerX.setUpcomingTracks).toHaveBeenLastCalledWith(expect.objectContaining({ src: tracks[3].src }), [
      expect.objectContaining({ src: tracks[0].src }),
    ]);
  });

  test('playerLoadAlbum and playerLoadPlaylist stop cleanly instead of infinitely recursing when tracks fail to load', async () => {
    const store = createPlayerTestStore();
    vi.mocked(bridge.getAlbumTracks).mockClear();
    vi.mocked(bridge.getPlaylistTracks).mockClear();

    await store.dispatch.playerModel.playerLoadAlbum({ albumId: 'missing-album' });
    await store.dispatch.playerModel.playerLoadPlaylist({ playlistId: 'missing-playlist' });

    expect(bridge.getAlbumTracks).toHaveBeenCalledTimes(1);
    expect(bridge.getPlaylistTracks).toHaveBeenCalledTimes(1);
  });

  test('stale probeNetwork resolution after switching tracks does not skip the newly selected track', async () => {
    const tracks = [
      { trackId: 't1', title: 'Track 1', artist: 'Artist', src: 'https://example.com/t1.flac' },
      { trackId: 't2', title: 'Track 2', artist: 'Artist', src: 'https://example.com/t2.flac' },
      { trackId: 't3', title: 'Track 3', artist: 'Artist', src: 'https://example.com/t3.flac' },
    ];
    let resolveProbe!: (reachable: boolean) => void;
    vi.mocked(playerX.probeNetwork).mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolveProbe = resolve;
        })
    );

    const store = createPlayerTestStore({
      playingTrackIndex: 0,
      playingTrackKeys: [0, 1, 2],
      playingTrackCount: 3,
      playingTrackList: tracks,
    });
    store.dispatch.playerModel.playerInit();
    store.dispatch.playerModel.setPlayerState({ playerPlaying: true, playerTrackLoaded: true });

    mockElement.src = tracks[0].src;
    mockElement.error = { code: 4, message: 'unsupported' };
    store.dispatch.playerModel.playerError({ event: new Event('error'), playerElement: mockElement });

    // User switches to Track 2 before probeNetwork settles
    mockElement.src = tracks[1].src;
    mockElement.error = null;
    store.dispatch.playerModel.playerLoadIndex({ index: 1, play: true });

    resolveProbe(true);
    await Promise.resolve();
    await Promise.resolve();
    vi.advanceTimersByTime(1000);

    // Must still be on Track 2 without error flag or skipping to Track 3
    expect(store.getState().sessionModel.playingTrackIndex).toBe(1);
    expect(store.getState().playerModel.playerTrackError).toBe(false);
  });

  test('loading another track cancels any pending 700ms playerErrorNext auto-skip timer', () => {
    const tracks = [
      { trackId: 't1', title: 'Track 1', artist: 'Artist', src: 'https://example.com/t1.flac' },
      { trackId: 't2', title: 'Track 2', artist: 'Artist', src: 'https://example.com/t2.flac' },
      { trackId: 't3', title: 'Track 3', artist: 'Artist', src: 'https://example.com/t3.flac' },
    ];
    const store = createPlayerTestStore({
      playingTrackIndex: 0,
      playingTrackKeys: [0, 1, 2],
      playingTrackCount: 3,
      playingTrackList: tracks,
    });
    store.dispatch.playerModel.setPlayerState({ playerPlaying: true, playerTrackLoaded: true });

    store.dispatch.playerModel.playerErrorPlayback(true);
    // User manually selects Track 2 before the 700ms auto-skip fires
    store.dispatch.playerModel.playerLoadIndex({ index: 1, play: true });
    vi.advanceTimersByTime(1000);

    expect(store.getState().sessionModel.playingTrackIndex).toBe(1);
  });
});
