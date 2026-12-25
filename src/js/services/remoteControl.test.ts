import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const dlogMock = vi.fn();
vi.mock('js/debug/audioDebug', () => ({
  dlog: (...args: any[]) => dlogMock(...args),
}));

vi.mock('js/services/player', () => ({
  setProgress: vi.fn(),
}));

import {
  bootstrapRemoteTokenFromHash,
  claimRemotePairingCode,
  createRemoteControlClient,
  createRemoteControlManager,
  executeRemoteCommand,
  getPlayerStateSnapshot,
  getRemoteStatus,
  getRemoteToken,
  isRemoteEnabled,
  normalizePairingCode,
  pickBestSearchResult,
  REMOTE_CONTROL_PATH,
  REMOTE_ENABLED_STORAGE_KEY,
  REMOTE_TOKEN_STORAGE_KEY,
  RemoteControlDeps,
  setRemoteEnabled,
  setRemoteToken,
} from './remoteControl';

const makeMockDeps = (
  overrides?: Partial<any>
): { deps: RemoteControlDeps; state: any; dispatch: any; setProgress: any } => {
  const state = {
    playerModel: {
      playerPlaying: false,
      playerLoading: false,
      ...(overrides?.playerModel || {}),
    },
    sessionModel: {
      currentLibrary: { libraryId: 'lib1' },
      playingShuffle: false,
      playingRepeatOnce: false,
      playingRepeatAll: false,
      playingTrackIndex: 0,
      playingTrackKeys: [0, 1],
      playingTrackCount: 2,
      playingTrackProgress: 12000,
      playingAlbumId: 'alb-1',
      playingTrackList: [
        { trackId: 't1', title: 'Track One', artist: 'Artist A', album: 'Album X', albumId: 'alb-1', duration: 240000 },
        { trackId: 't2', title: 'Track Two', artist: 'Artist A', album: 'Album X', albumId: 'alb-1', duration: 180000 },
      ],
      ...(overrides?.sessionModel || {}),
    },
    appModel: {
      allAlbumTracks: {
        'lib1-alb-99': [
          { trackId: 'tr-10', title: 'Intro' },
          { trackId: 'tr-20', title: 'Target Song' },
        ],
      },
      ...(overrides?.appModel || {}),
    },
  };

  const dispatch = {
    playerModel: {
      playerResume: vi.fn(() => {
        state.playerModel.playerPlaying = true;
      }),
      playerPause: vi.fn(() => {
        state.playerModel.playerPlaying = false;
      }),
      playerNext: vi.fn(() => {
        state.sessionModel.playingTrackIndex = 1;
      }),
      playerPrev: vi.fn(() => {
        state.sessionModel.playingTrackIndex = 0;
      }),
      playerProgress: vi.fn((ms: number) => {
        state.sessionModel.playingTrackProgress = ms;
      }),
      playerShuffleToggle: vi.fn(() => {
        state.sessionModel.playingShuffle = !state.sessionModel.playingShuffle;
      }),
      playerLoadAlbum: vi.fn(),
      playerLoadArtist: vi.fn(),
      playerLoadPlaylist: vi.fn(),
      playerLoadIndex: vi.fn(),
    },
  };

  const setProgress = vi.fn();
  const deps: RemoteControlDeps = {
    getState: () => state,
    dispatch,
    searchLibraryResults: vi.fn(async () => []),
    getAlbumTracks: vi.fn(async () => []),
    setProgress,
  };

  return { deps, state, dispatch, setProgress };
};

describe('remoteControl token storage & hash bootstrap', () => {
  beforeEach(() => {
    localStorage.clear();
    dlogMock.mockReset();
  });

  test('returns null and makes zero requests when no token is stored', () => {
    expect(getRemoteToken()).toBeNull();
    const fetchMock = vi.fn();
    const { deps } = makeMockDeps();
    const client = createRemoteControlClient({
      token: '',
      deps,
      fetchImpl: fetchMock as any,
    });
    client.start();
    expect(fetchMock).not.toHaveBeenCalled();
    client.stop();
  });

  test('bootstrapRemoteTokenFromHash stores token and strips hash via replaceState', () => {
    const replaceState = vi.fn();
    const fakeWin = {
      location: {
        pathname: '/albums',
        search: '?debug=1',
        hash: '#remoteToken=abc123secret',
      },
      history: { replaceState },
    } as unknown as Window;

    const saved = bootstrapRemoteTokenFromHash(fakeWin);
    expect(saved).toBe('abc123secret');
    expect(localStorage.getItem(REMOTE_TOKEN_STORAGE_KEY)).toBe('abc123secret');
    expect(replaceState).toHaveBeenCalledWith(null, '', '/albums?debug=1');
  });

  test('bootstrapRemoteTokenFromHash ignores unrelated hashes', () => {
    const replaceState = vi.fn();
    const fakeWin = {
      location: {
        pathname: '/',
        search: '',
        hash: '#section=2',
      },
      history: { replaceState },
    } as unknown as Window;

    expect(bootstrapRemoteTokenFromHash(fakeWin)).toBeNull();
    expect(replaceState).not.toHaveBeenCalled();
  });

  test('setRemoteToken trims and clears on empty string', () => {
    expect(setRemoteToken('  tok-99  ')).toBe('tok-99');
    expect(getRemoteToken()).toBe('tok-99');
    expect(setRemoteToken('   ')).toBeNull();
    expect(getRemoteToken()).toBeNull();
  });
});

describe('remoteControl command execution', () => {
  test('transport commands: play, pause, toggle, next, prev, seek, shuffle', async () => {
    const { deps, dispatch, setProgress } = makeMockDeps();

    let res = await executeRemoteCommand({ id: 1, command: 'play' }, deps);
    expect(res.ok).toBe(true);
    expect(dispatch.playerModel.playerResume).toHaveBeenCalledTimes(1);
    expect(res.state.playing).toBe(true);

    res = await executeRemoteCommand({ id: 2, command: 'toggle' }, deps);
    expect(res.ok).toBe(true);
    expect(dispatch.playerModel.playerPause).toHaveBeenCalledWith('user');
    expect(res.state.playing).toBe(false);

    res = await executeRemoteCommand({ id: 3, command: 'toggle' }, deps);
    expect(res.ok).toBe(true);
    expect(res.state.playing).toBe(true);

    res = await executeRemoteCommand({ id: 4, command: 'pause' }, deps);
    expect(res.ok).toBe(true);
    expect(res.state.playing).toBe(false);

    res = await executeRemoteCommand({ id: 5, command: 'next' }, deps);
    expect(res.ok).toBe(true);
    expect(dispatch.playerModel.playerNext).toHaveBeenCalledTimes(1);
    expect(res.state.trackId).toBe('t2');

    res = await executeRemoteCommand({ id: 6, command: 'prev' }, deps);
    expect(res.ok).toBe(true);
    expect(dispatch.playerModel.playerPrev).toHaveBeenCalledTimes(1);

    res = await executeRemoteCommand({ id: 7, command: 'seek', position: 45000 }, deps);
    expect(res.ok).toBe(true);
    expect(setProgress).toHaveBeenCalledWith(45000);
    expect(dispatch.playerModel.playerProgress).toHaveBeenCalledWith(45000);

    res = await executeRemoteCommand({ id: 8, command: 'shuffle', shuffle: true }, deps);
    expect(res.ok).toBe(true);
    expect(res.state.shuffle).toBe(true);
    // Setting shuffle: true again should not toggle off
    res = await executeRemoteCommand({ id: 9, command: 'shuffle', shuffle: true }, deps);
    expect(res.state.shuffle).toBe(true);
    expect(dispatch.playerModel.playerShuffleToggle).toHaveBeenCalledTimes(1);
  });

  test('playAlbum, playArtist, playPlaylist by query search and by ID', async () => {
    const { deps, dispatch } = makeMockDeps();
    (deps.searchLibraryResults as any).mockResolvedValue([
      { type: 'artist', artistId: 'ar-7', title: 'Pink Floyd' },
      { type: 'album', albumId: 'al-42', title: 'The Dark Side of the Moon' },
      { type: 'playlist', playlistId: 'pl-9', title: 'Roadtrip Mix' },
    ]);

    let res = await executeRemoteCommand({ id: 10, command: 'playAlbum', query: 'Dark Side of the Moon' }, deps);
    expect(res.ok).toBe(true);
    expect(dispatch.playerModel.playerLoadAlbum).toHaveBeenCalledWith({ albumId: 'al-42', isShuffle: false });

    res = await executeRemoteCommand({ id: 11, command: 'playArtist', query: 'Pink Floyd', shuffle: true }, deps);
    expect(res.ok).toBe(true);
    expect(dispatch.playerModel.playerLoadArtist).toHaveBeenCalledWith({ artistId: 'ar-7', isShuffle: true });

    res = await executeRemoteCommand({ id: 12, command: 'playPlaylist', query: 'Roadtrip' }, deps);
    expect(res.ok).toBe(true);
    expect(dispatch.playerModel.playerLoadPlaylist).toHaveBeenCalledWith({ playlistId: 'pl-9', isShuffle: false });

    res = await executeRemoteCommand({ id: 13, command: 'playAlbum', albumId: 'al-direct' }, deps);
    expect(res.ok).toBe(true);
    expect(dispatch.playerModel.playerLoadAlbum).toHaveBeenLastCalledWith({ albumId: 'al-direct', isShuffle: false });
  });

  test('playTrack searches library, resolves album from link, and plays exact trackIndex', async () => {
    const { deps, dispatch } = makeMockDeps();
    (deps.searchLibraryResults as any).mockResolvedValue([
      { type: 'track', trackId: 'tr-20', title: 'Target Song', link: '/libraries/lib1/albums/alb-99' },
    ]);

    const res = await executeRemoteCommand({ id: 14, command: 'playTrack', query: 'Target Song' }, deps);
    expect(res.ok).toBe(true);
    expect(dispatch.playerModel.playerLoadAlbum).toHaveBeenCalledWith({
      albumId: 'alb-99',
      trackIndex: 1,
      isTrack: true,
      isShuffle: false,
    });
  });

  test('playTrack fallback maps playingTrackList index through playingTrackKeys when shuffled', async () => {
    const { deps, dispatch } = makeMockDeps({
      sessionModel: {
        playingShuffle: true,
        playingTrackKeys: [1, 0], // shuffled order: queue index 0 = list[1] (t2), queue index 1 = list[0] (t1)
        playingTrackIndex: 0,
      },
    });

    const res = await executeRemoteCommand({ id: 16, command: 'playTrack', trackId: 't1' }, deps);
    expect(res.ok).toBe(true);
    // t1 is at playingTrackList[0], which is at playingTrackKeys[1] -> queue index 1
    expect(dispatch.playerModel.playerLoadIndex).toHaveBeenCalledWith({ index: 1, play: true, progress: 0 });
  });

  test('returns ok=false when search finds no matching item', async () => {
    const { deps } = makeMockDeps();
    (deps.searchLibraryResults as any).mockResolvedValue([]);
    const res = await executeRemoteCommand({ id: 15, command: 'playAlbum', query: 'Nonexistent' }, deps);
    expect(res.ok).toBe(false);
    expect(res.message).toContain('Album not found');
  });

  test('pickBestSearchResult prefers exact > startsWith > includes', () => {
    const items = [
      { type: 'album', albumId: '1', title: 'Best of Echoes' },
      { type: 'album', albumId: '2', title: 'Echoes Deluxe' },
      { type: 'album', albumId: '3', title: 'Echoes' },
    ];
    expect(pickBestSearchResult(items, 'album', 'echoes')?.albumId).toBe('3');
    expect(pickBestSearchResult(items.slice(0, 2), 'album', 'echoes')?.albumId).toBe('2');
    expect(pickBestSearchResult(items.slice(0, 1), 'album', 'echoes')?.albumId).toBe('1');
  });

  test('getPlayerStateSnapshot builds clean state object', () => {
    const { state } = makeMockDeps({ playerModel: { playerPlaying: true } });
    const snap = getPlayerStateSnapshot(state);
    expect(snap).toMatchObject({
      playing: true,
      trackId: 't1',
      title: 'Track One',
      artist: 'Artist A',
      album: 'Album X',
      progressMs: 12000,
      durationMs: 240000,
      queueIndex: 0,
      queueCount: 2,
    });
  });
});

describe('remoteControl polling client', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    dlogMock.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test('starts with ?since=init, polls ?since=<lastId>, executes commands, posts ack and state', async () => {
    const { deps, dispatch } = makeMockDeps();
    const calls: Array<{ url: string; method: string; headers: any; body?: any }> = [];

    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      const parsedBody = init?.body ? JSON.parse(String(init.body)) : undefined;
      calls.push({ url, method: init?.method || 'GET', headers: init?.headers, body: parsedBody });

      if (url.includes('since=init')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ commands: [], latestId: 5, serverTime: 1000 }),
        };
      }
      if (url.includes('since=5')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            commands: [{ id: 6, command: 'play' }],
            latestId: 6,
            serverTime: 2000,
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, commands: [], latestId: 6, serverTime: 3000 }),
      };
    });

    const client = createRemoteControlClient({
      token: 'super-secret-token-xyz',
      deps,
      pollIntervalMs: 2500,
      stateThrottleMs: 1000,
      fetchImpl: fetchMock as any,
    });

    client.start();
    await vi.advanceTimersByTimeAsync(10);

    // First poll must be ?since=init with X-Remote-Token header
    expect(calls[0].url).toBe(`${REMOTE_CONTROL_PATH}?since=init`);
    expect(calls[0].headers['X-Remote-Token']).toBe('super-secret-token-xyz');

    // Initial state snapshot posted after init
    expect(calls.some((c) => c.method === 'POST' && c.body?.type === 'state')).toBe(true);

    // Advance 2500ms -> polls ?since=5, executes 'play', posts ack
    await vi.advanceTimersByTimeAsync(2500);
    expect(calls.some((c) => c.url === `${REMOTE_CONTROL_PATH}?since=5`)).toBe(true);
    expect(dispatch.playerModel.playerResume).toHaveBeenCalledTimes(1);

    const ackCall = calls.find((c) => c.method === 'POST' && c.body?.type === 'ack');
    expect(ackCall).toBeDefined();
    expect(ackCall?.body).toMatchObject({
      type: 'ack',
      commandId: 6,
      ok: true,
    });

    // Ensure token is NEVER logged to dlog
    for (const args of dlogMock.mock.calls) {
      expect(String(args[0])).not.toContain('super-secret-token-xyz');
    }

    client.stop();
  });

  test('stops polling cleanly after repeated 401 Unauthorized responses', async () => {
    const { deps } = makeMockDeps();
    const statuses: string[] = [];
    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 401,
      json: async () => ({ error: 'unauthorized' }),
    }));

    const client = createRemoteControlClient({
      token: 'wrong-token',
      deps,
      pollIntervalMs: 1000,
      maxConsecutive401: 3,
      fetchImpl: fetchMock as any,
      onStatusChange: (s) => statuses.push(s),
    });

    client.start();
    await vi.advanceTimersByTimeAsync(10); // 1st 401
    await vi.advanceTimersByTimeAsync(1000); // 2nd 401
    await vi.advanceTimersByTimeAsync(1000); // 3rd 401 -> stops
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(getRemoteStatus()).toBe('unauthorized');
    expect(statuses).toContain('unauthorized');

    // Advancing further produces zero extra requests
    await vi.advanceTimersByTimeAsync(10000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  test('stop() while a 401 poll is in flight keeps status inactive instead of flipping to unauthorized', async () => {
    const { deps } = makeMockDeps();
    let resolveFetch!: (res: any) => void;
    const fetchMock = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveFetch = resolve;
        })
    );

    const client = createRemoteControlClient({
      token: 'wrong-token',
      deps,
      pollIntervalMs: 1000,
      maxConsecutive401: 1,
      fetchImpl: fetchMock as any,
    });

    client.start();
    expect(getRemoteStatus()).toBe('active');

    // Stop before the in-flight 401 resolves
    client.stop();
    expect(getRemoteStatus()).toBe('inactive');

    resolveFetch({ ok: false, status: 401, json: async () => ({ error: 'unauthorized' }) });
    await vi.advanceTimersByTimeAsync(10);

    expect(getRemoteStatus()).toBe('inactive');
  });
});

describe('remoteControl pairing code claim', () => {
  beforeEach(() => {
    localStorage.clear();
    dlogMock.mockReset();
  });

  test('normalizePairingCode strips spaces and dashes', () => {
    expect(normalizePairingCode('123 456')).toBe('123456');
    expect(normalizePairingCode('123-456')).toBe('123456');
    expect(normalizePairingCode(' 12 34-56 ')).toBe('123456');
  });

  test('successful pairing stores the returned token and enables remote control', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, token: 'paired-token-value' }),
    }));
    const res = await claimRemotePairingCode('123 456', fetchMock as any);
    expect(res.ok).toBe(true);
    expect(getRemoteToken()).toBe('paired-token-value');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as any;
    expect(url).toBe(REMOTE_CONTROL_PATH);
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({ type: 'claim_pairing', code: '123456' });
    expect(init.headers['X-Remote-Token']).toBeUndefined();
    for (const args of dlogMock.mock.calls) {
      expect(String(args[0])).not.toContain('paired-token-value');
    }
  });

  test('invalid format returns an error without any network request', async () => {
    const fetchMock = vi.fn();
    for (const bad of ['', '12345', '1234567', 'abcdef', '12a456']) {
      const res = await claimRemotePairingCode(bad, fetchMock as any);
      expect(res.ok).toBe(false);
    }
    expect(fetchMock).not.toHaveBeenCalled();
    expect(getRemoteToken()).toBeNull();
  });

  test('401 response reports invalid or expired code and stores nothing', async () => {
    const fetchMock = vi.fn(async () => ({
      ok: false,
      status: 401,
      json: async () => ({ error: 'invalid_or_expired_code' }),
    }));
    const res = await claimRemotePairingCode('999-999', fetchMock as any);
    expect(res).toEqual({ ok: false, message: 'Invalid or expired code.' });
    expect(getRemoteToken()).toBeNull();
  });

  test('network error is reported cleanly', async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error('offline');
    });
    const res = await claimRemotePairingCode('123456', fetchMock as any);
    expect(res.ok).toBe(false);
    expect(getRemoteToken()).toBeNull();
  });
});

describe('remoteControl opt-in enabled state & lifecycle manager', () => {
  beforeEach(() => {
    localStorage.clear();
    dlogMock.mockReset();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const makeOkFetch = () =>
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, commands: [], latestId: 0, serverTime: 1000 }),
    }));

  test('defaults to disabled without a token and performs no polling', async () => {
    expect(localStorage.getItem(REMOTE_ENABLED_STORAGE_KEY)).toBeNull();
    expect(getRemoteToken()).toBeNull();
    expect(isRemoteEnabled()).toBe(false);

    const { deps } = makeMockDeps();
    const fetchMock = makeOkFetch();
    const manager = createRemoteControlManager({
      deps,
      pollIntervalMs: 1000,
      fetchImpl: fetchMock as any,
    });

    manager.start();
    await vi.advanceTimersByTimeAsync(10000);
    expect(manager.isActive()).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();

    manager.stop();
  });

  test('existing user with token in localStorage and no enabled flag stays active automatically', async () => {
    localStorage.setItem(REMOTE_TOKEN_STORAGE_KEY, 'existing-tok');
    expect(localStorage.getItem(REMOTE_ENABLED_STORAGE_KEY)).toBeNull();
    expect(isRemoteEnabled()).toBe(true);

    const { deps } = makeMockDeps();
    const fetchMock = makeOkFetch();
    const manager = createRemoteControlManager({
      deps,
      pollIntervalMs: 1000,
      fetchImpl: fetchMock as any,
    });

    manager.start();
    await vi.advanceTimersByTimeAsync(10);

    expect(manager.isActive()).toBe(true);
    expect(fetchMock).toHaveBeenCalled();
    const [firstUrl, firstInit] = fetchMock.mock.calls[0] as any;
    expect(firstUrl).toBe(`${REMOTE_CONTROL_PATH}?since=init`);
    expect(firstInit.headers['X-Remote-Token']).toBe('existing-tok');

    manager.stop();
  });

  test('toggling off stops polling without losing token, persists across restarts, and toggling on resumes polling', async () => {
    localStorage.setItem(REMOTE_TOKEN_STORAGE_KEY, 'existing-tok');
    const { deps } = makeMockDeps();
    const fetchMock = makeOkFetch();
    const manager = createRemoteControlManager({
      deps,
      pollIntervalMs: 1000,
      fetchImpl: fetchMock as any,
    });

    manager.start();
    await vi.advanceTimersByTimeAsync(10);
    expect(manager.isActive()).toBe(true);
    expect(fetchMock).toHaveBeenCalled();

    // Disable -> stops immediately while keeping stored token
    setRemoteEnabled(false);
    expect(isRemoteEnabled()).toBe(false);
    expect(getRemoteToken()).toBe('existing-tok');
    expect(getRemoteStatus()).toBe('inactive');
    expect(manager.isActive()).toBe(false);

    const callsAfterStop = fetchMock.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10000);
    expect(fetchMock.mock.calls.length).toBe(callsAfterStop);
    manager.stop();

    // Explicit opt-out persists when a fresh manager starts
    const freshFetchMock = makeOkFetch();
    const freshManager = createRemoteControlManager({
      deps,
      pollIntervalMs: 1000,
      fetchImpl: freshFetchMock as any,
    });
    freshManager.start();
    await vi.advanceTimersByTimeAsync(5000);
    expect(freshManager.isActive()).toBe(false);
    expect(freshFetchMock).not.toHaveBeenCalled();

    // Re-enable -> immediately resumes polling with preserved token
    setRemoteEnabled(true);
    await vi.advanceTimersByTimeAsync(10);
    expect(isRemoteEnabled()).toBe(true);
    expect(freshManager.isActive()).toBe(true);
    expect(freshFetchMock).toHaveBeenCalled();
    const [url, init] = freshFetchMock.mock.calls[0] as any;
    expect(url).toBe(`${REMOTE_CONTROL_PATH}?since=init`);
    expect(init.headers['X-Remote-Token']).toBe('existing-tok');

    freshManager.stop();
  });

  test('hash bootstrap (#remoteToken=...) automatically enables remote control even if previously disabled', async () => {
    setRemoteEnabled(false);
    expect(isRemoteEnabled()).toBe(false);

    const { deps } = makeMockDeps();
    const fetchMock = makeOkFetch();
    const manager = createRemoteControlManager({
      deps,
      pollIntervalMs: 1000,
      fetchImpl: fetchMock as any,
    });
    manager.start();
    await vi.advanceTimersByTimeAsync(10);
    expect(manager.isActive()).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();

    const replaceState = vi.fn();
    const fakeWin = {
      location: {
        pathname: '/',
        search: '',
        hash: '#remoteToken=hash-tok-123',
      },
      history: { replaceState },
    } as unknown as Window;

    const saved = bootstrapRemoteTokenFromHash(fakeWin);
    await vi.advanceTimersByTimeAsync(10);

    expect(saved).toBe('hash-tok-123');
    expect(getRemoteToken()).toBe('hash-tok-123');
    expect(isRemoteEnabled()).toBe(true);
    expect(replaceState).toHaveBeenCalledWith(null, '', '/');
    expect(manager.isActive()).toBe(true);
    expect(fetchMock).toHaveBeenCalled();
    const [, init] = fetchMock.mock.calls[0] as any;
    expect(init.headers['X-Remote-Token']).toBe('hash-tok-123');

    manager.stop();
  });

  test('successful pairing enables remote control even when previously disabled', async () => {
    setRemoteEnabled(false);
    expect(isRemoteEnabled()).toBe(false);

    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, token: 'paired-after-disable' }),
    }));

    const res = await claimRemotePairingCode('654321', fetchMock as any);
    expect(res.ok).toBe(true);
    expect(getRemoteToken()).toBe('paired-after-disable');
    expect(isRemoteEnabled()).toBe(true);
  });
});
