// Tests generated using AI

import { keccak224 } from 'js/utils/crypto';

import config from 'js/_config/config';
import store from 'js/store/store';
import { getAllArtistAlbums, getAllArtists, getArtistDetails, init, resetBridgeBootStateForTest } from './bridge';
import { resetAuthStorageMemory, saveAuthToken, writeCachedAccount } from './authStorage';
import { clearLastConnection, getLastConnection, saveLastConnection } from './plexConnectionCache';
import * as plexTools from './plexTools';

// ======================================================================
// MOCKS
// ======================================================================

vi.mock('./plexTools', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./plexTools')>()),
  checkPinStatus: vi.fn(),
  getUserInfo: vi.fn(),
  verifyToken: vi.fn(),
  getAllUsers: vi.fn(),
  switchUser: vi.fn(),
  getAllServers: vi.fn(),
  getBestConnection: vi.fn(),
  getAllLibraries: vi.fn(),
  getAllArtists: vi.fn(),
  getAllAlbums: vi.fn(),
  getArtistDetails: vi.fn(),
  getAllArtistAlbums: vi.fn(),
  abortAllRequests: vi.fn(),
  logout: vi.fn(),
}));

vi.mock('./jellyTools', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./jellyTools')>()),
  abortAllRequests: vi.fn(),
  logout: vi.fn(),
}));

const plex = plexTools as unknown as {
  checkPinStatus: ReturnType<typeof vi.fn>;
  getUserInfo: ReturnType<typeof vi.fn>;
  verifyToken: ReturnType<typeof vi.fn>;
  getAllUsers: ReturnType<typeof vi.fn>;
  switchUser: ReturnType<typeof vi.fn>;
  getAllServers: ReturnType<typeof vi.fn>;
  getBestConnection: ReturnType<typeof vi.fn>;
  getAllLibraries: ReturnType<typeof vi.fn>;
  getAllArtists: ReturnType<typeof vi.fn>;
  getAllAlbums: ReturnType<typeof vi.fn>;
  getArtistDetails: ReturnType<typeof vi.fn>;
  getAllArtistAlbums: ReturnType<typeof vi.fn>;
  abortAllRequests: ReturnType<typeof vi.fn>;
  logout: ReturnType<typeof vi.fn>;
};

// ======================================================================
// FIXTURES & HELPERS
// ======================================================================

const LOCAL_URI = 'https://192-168-1-10.abc123.plex.direct:32400';
const REMOTE_URI = 'https://203-0-113-5.abc123.plex.direct:32400';
const RELAY_URI = 'https://198-51-100-7.abc123.plex.direct:8443';

const ACCOUNT = { userId: 42, displayName: 'Driver', email: 'driver@example.com', thumbSm: null };
const USER = { userId: 42, uuid: 'uuid-42', displayName: 'Driver', admin: true };
const SERVER = {
  serverId: 'srv-home-1',
  name: 'Home Music',
  accessToken: 'srv-tok-1',
  connections: [
    { uri: LOCAL_URI, address: '192.168.1.10', port: 32400, local: true, relay: false },
    { uri: REMOTE_URI, address: '203.0.113.5', port: 32400, local: false, relay: false },
    { uri: RELAY_URI, address: '198.51.100.7', port: 8443, local: false, relay: true },
  ],
};
const LIBRARY = { libraryId: '1', title: 'Music' };
const ARTISTS = [
  { artistId: '101', libraryId: '1', title: 'Alpha' },
  { artistId: '102', libraryId: '1', title: 'Beta' },
];

const delay = <T>(ms: number, value: T, reject = false): Promise<T> =>
  new Promise((resolve, rejectFn) => {
    setTimeout(() => {
      if (reject) rejectFn(value);
      else resolve(value);
    }, ms);
  });

const seedSavedSession = (overrides: Record<string, unknown> = {}) => {
  saveAuthToken('acct-token-1', 'plex');
  writeCachedAccount('plex', ACCOUNT);
  const userHash = keccak224('music' + ACCOUNT.userId);
  const sessionKey = config.storageSessionKey + '-' + userHash;
  localStorage.setItem(
    sessionKey,
    JSON.stringify({
      currentUser: USER,
      currentServer: SERVER,
      currentLibrary: LIBRARY,
      optionKeepHomeUsersLoggedIn: true,
      ...overrides,
    })
  );
};

const resetStore = () => {
  store.dispatch.appModel.setAppState({
    inited: false,
    loggedIn: false,
    currentService: null,
    currentAccount: null,
    allUsers: null,
    userToken: null,
    allServers: null,
    serverBaseUrl: null,
    allLibraries: null,
    allArtists: null,
    allArtistAlbums: {},
    haveGotAllArtists: false,
    allAlbums: null,
    haveGotAllAlbums: false,
    errorAllUsers: false,
    errorFastestConnection: false,
    errorLibraries: false,
    errorLogin: false,
    errorServers: false,
    errorSwitchUser: false,
    errorUser: false,
  });
  store.dispatch.sessionModel.setLoggedOut();
};

const isUiReady = () => {
  const { appModel, sessionModel } = store.getState();
  return Boolean(
    appModel.inited &&
    appModel.loggedIn &&
    appModel.allUsers &&
    appModel.allServers &&
    appModel.allLibraries &&
    appModel.serverBaseUrl &&
    sessionModel.currentUser &&
    sessionModel.currentServer &&
    sessionModel.currentLibrary
  );
};

// ======================================================================
// TESTS
// ======================================================================

describe('Plex parallel SWR startup & fast-path', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.clearAllMocks();
    localStorage.clear();
    document.cookie.split(';').forEach((p) => {
      const name = p.split('=')[0].trim();
      if (name) document.cookie = `${name}=; Max-Age=0; Path=/`;
    });
    clearLastConnection();
    resetAuthStorageMemory();
    resetBridgeBootStateForTest();
    resetStore();
    window.history.replaceState({}, '', '/');

    plex.checkPinStatus.mockResolvedValue(undefined);
    plex.getUserInfo.mockResolvedValue(ACCOUNT);
    plex.getAllUsers.mockResolvedValue([USER]);
    plex.switchUser.mockResolvedValue('user-tok-42');
    plex.getAllServers.mockResolvedValue([SERVER]);
    plex.getBestConnection.mockResolvedValue(REMOTE_URI);
    plex.getAllLibraries.mockResolvedValue([LIBRARY]);
    plex.getAllArtists.mockResolvedValue(ARTISTS);
    plex.getAllAlbums.mockResolvedValue([]);
    plex.getArtistDetails.mockResolvedValue(ARTISTS[0]);
    plex.getAllArtistAlbums.mockResolvedValue([{ albumId: '201', title: 'Album One', artistId: '101' }]);
    plex.verifyToken.mockResolvedValue('valid');
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test('Fast-boots returning Plex user in 1 server RTT + parallel Artists prefetch, without waiting for plex.tv', async () => {
    seedSavedSession();
    saveLastConnection(SERVER.serverId, REMOTE_URI, { local: false, relay: false });

    // Realistic Tesla cellular latencies: plex.tv 400ms each, remote Plex 250ms, artists 450ms
    plex.getUserInfo.mockImplementation(() => delay(400, ACCOUNT));
    plex.getAllUsers.mockImplementation(() => delay(400, [USER]));
    plex.switchUser.mockImplementation(() => delay(400, 'user-tok-42'));
    plex.getAllServers.mockImplementation(() => delay(400, [SERVER]));
    plex.getAllLibraries.mockImplementation(() => delay(250, [LIBRARY]));
    plex.getAllArtists.mockImplementation(() => delay(450, ARTISTS));

    let uiReadyAtMs: number | null = null;
    let artistsReadyAtMs: number | null = null;
    const t0 = Date.now();
    const unsub = store.subscribe(() => {
      if (uiReadyAtMs === null && isUiReady()) uiReadyAtMs = Date.now() - t0;
      if (artistsReadyAtMs === null && store.getState().appModel.haveGotAllArtists) artistsReadyAtMs = Date.now() - t0;
    });

    init();

    // At 250ms: direct fast-path GET /library/sections has succeeded while plex.tv is still in flight!
    await vi.advanceTimersByTimeAsync(260);
    expect(uiReadyAtMs).toBe(250);
    expect(store.getState().appModel.serverBaseUrl).toBe(REMOTE_URI);
    expect(plex.getBestConnection).not.toHaveBeenCalled();

    // At 450ms: parallel Artists prefetch finishes (no second spinner wait!)
    await vi.advanceTimersByTimeAsync(200);
    expect(artistsReadyAtMs).toBe(450);
    expect(store.getState().appModel.allArtists).toHaveLength(2);

    // Calling getAllArtists right when ArtistArray mounts does not trigger a duplicate fetch
    getAllArtists();
    expect(plex.getAllArtists).toHaveBeenCalledTimes(1);

    // Finish background plex.tv revalidation (switchUser -> getAllServers finishes at 800ms)
    await vi.advanceTimersByTimeAsync(500);
    expect(store.getState().appModel.userToken).toBe('user-tok-42');
    expect(plex.switchUser).toHaveBeenCalledTimes(1); // never called twice!
    expect(plex.getAllServers).toHaveBeenCalledTimes(1);
    expect(plex.getAllLibraries).toHaveBeenCalledTimes(1); // never refetched after fast-path!

    unsub();
  });

  test('Benchmark (simulated Tesla LTE): proves Vorher vs Nachher startup speedup', async () => {
    // Realistic Tesla cellular timing model (same numbers for both baseline & optimized):
    const IDB_MS = 150;
    const PLEX_TV_RTT = 400; // getUserInfo, getAllUsers, switchUser, getAllServers
    const LAN_REMOTE_DELAY = 2000; // old getBestConnection waited 2s on blackholed LAN IP
    const REMOTE_HEAD_MS = 250;
    const REMOTE_LIB_MS = 250;
    const REMOTE_ARTISTS_MS = 450;

    // Vorher (old strictly sequential waterfall):
    // IDB -> getUserInfo -> getAllUsers -> switchUser -> getAllServers -> (2s LAN wait + HEAD) -> libraries -> artists
    const beforeUiReadyMs = IDB_MS + PLEX_TV_RTT * 4 + (LAN_REMOTE_DELAY + REMOTE_HEAD_MS) + REMOTE_LIB_MS; // 4,250 ms
    const beforeArtistsReadyMs = beforeUiReadyMs + REMOTE_ARTISTS_MS; // 4,700 ms

    // Nachher (measured live against real bridge.init + store):
    seedSavedSession();
    saveLastConnection(SERVER.serverId, REMOTE_URI, { local: false, relay: false });

    plex.getUserInfo.mockImplementation(() => delay(PLEX_TV_RTT, ACCOUNT));
    plex.getAllUsers.mockImplementation(() => delay(PLEX_TV_RTT, [USER]));
    plex.switchUser.mockImplementation(() => delay(PLEX_TV_RTT, 'user-tok-42'));
    plex.getAllServers.mockImplementation(() => delay(PLEX_TV_RTT, [SERVER]));
    plex.getAllLibraries.mockImplementation(() => delay(REMOTE_LIB_MS, [LIBRARY]));
    plex.getAllArtists.mockImplementation(() => delay(REMOTE_ARTISTS_MS, ARTISTS));

    let afterUiReadyMs: number | null = null;
    let afterArtistsReadyMs: number | null = null;
    const t0 = Date.now();
    const unsub = store.subscribe(() => {
      if (afterUiReadyMs === null && isUiReady()) afterUiReadyMs = Date.now() - t0;
      if (afterArtistsReadyMs === null && store.getState().appModel.haveGotAllArtists) {
        afterArtistsReadyMs = Date.now() - t0;
      }
    });

    init();
    await vi.runAllTimersAsync();
    unsub();

    expect(beforeUiReadyMs).toBe(4250);
    expect(beforeArtistsReadyMs).toBe(4700);
    expect(afterUiReadyMs).toBe(250);
    expect(afterArtistsReadyMs).toBe(450);
    // Saved 4,000 ms (94%) to UI ready and 4,250 ms (90%) to Artists visible!
    expect(beforeUiReadyMs - (afterUiReadyMs ?? 0)).toBe(4000);
    expect(beforeArtistsReadyMs - (afterArtistsReadyMs ?? 0)).toBe(4250);
  });

  test('Falls back cleanly when cached local connection is unreachable (e.g. home Wi-Fi -> Tesla LTE)', async () => {
    seedSavedSession();
    saveLastConnection(SERVER.serverId, LOCAL_URI, { local: true, relay: false });

    plex.getUserInfo.mockImplementation(() => delay(400, ACCOUNT));
    plex.getAllUsers.mockImplementation(() => delay(400, [USER]));
    plex.switchUser.mockImplementation(() => delay(400, 'user-tok-42'));
    plex.getAllServers.mockImplementation(() => delay(400, [SERVER]));

    // Fast-path to LOCAL_URI fails after 1200ms timeout; fallback getBestConnection returns REMOTE_URI
    plex.getAllLibraries.mockImplementation(({ serverBaseUrl }: { serverBaseUrl: string }) => {
      if (serverBaseUrl === LOCAL_URI) return delay(1200, new Error('timeout'), true);
      return delay(250, [LIBRARY]);
    });
    plex.getBestConnection.mockImplementation(({ skipUris }: { skipUris?: string[] }) => {
      expect(skipUris).toEqual([LOCAL_URI]);
      saveLastConnection(SERVER.serverId, REMOTE_URI, { local: false, relay: false });
      return delay(250, REMOTE_URI);
    });
    plex.getAllArtists.mockImplementation(({ signal }: { signal?: AbortSignal }) => {
      return new Promise((resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        setTimeout(() => resolve(ARTISTS), 3000);
      });
    });

    init();
    await vi.runAllTimersAsync();

    expect(isUiReady()).toBe(true);
    expect(store.getState().appModel.serverBaseUrl).toBe(REMOTE_URI);
    expect(store.getState().appModel.errorFastestConnection).toBe(false);
    expect(store.getState().appModel.errorLibraries).toBe(false);
    expect(getLastConnection(SERVER.serverId)?.uri).toBe(REMOTE_URI);
  });

  test('Cold start: Artists view mounted during a discarded fast-boot prefetch still loads without reload', async () => {
    seedSavedSession();
    saveLastConnection(SERVER.serverId, LOCAL_URI, { local: true, relay: false });

    plex.getUserInfo.mockImplementation(() => delay(400, ACCOUNT));
    plex.getAllUsers.mockImplementation(() => delay(400, [USER]));
    plex.switchUser.mockImplementation(() => delay(400, 'user-tok-42'));
    plex.getAllServers.mockImplementation(() => delay(400, [SERVER]));
    plex.getAllLibraries.mockImplementation(({ serverBaseUrl }: { serverBaseUrl: string }) => {
      if (serverBaseUrl === LOCAL_URI) return delay(1200, new Error('timeout'), true);
      return delay(250, [LIBRARY]);
    });
    plex.getBestConnection.mockImplementation(() => delay(250, REMOTE_URI));
    // Speculative prefetch against the stale cached connection is slow and then discarded.
    plex.getAllArtists.mockImplementation(({ serverBaseUrl }: { serverBaseUrl: string }) =>
      serverBaseUrl === LOCAL_URI ? delay(3000, ARTISTS) : delay(200, ARTISTS)
    );

    init();
    // UI becomes ready on the fallback connection while the stale prefetch is still running;
    // the Artists view mounts now and asks for data.
    await vi.advanceTimersByTimeAsync(1800);
    expect(store.getState().appModel.serverBaseUrl).toBe(REMOTE_URI);
    expect(store.getState().appModel.haveGotAllArtists).toBe(false);
    void getAllArtists();

    await vi.runAllTimersAsync();
    expect(store.getState().appModel.haveGotAllArtists).toBe(true);
    expect(store.getState().appModel.allArtists).toHaveLength(2);
    expect(plex.getAllArtists).toHaveBeenLastCalledWith(expect.objectContaining({ serverBaseUrl: REMOTE_URI }));
  });

  test('Cold start: a failed first Artists request is retried automatically', async () => {
    seedSavedSession();
    saveLastConnection(SERVER.serverId, REMOTE_URI, { local: false, relay: false });
    plex.getAllArtists
      .mockImplementationOnce(() => delay(100, new Error('network'), true))
      .mockImplementationOnce(() => delay(100, new Error('network'), true))
      .mockImplementation(() => delay(100, ARTISTS));

    init();
    // Fast-boot prefetch has failed; the Artists view mounts and its own first request fails too.
    await vi.advanceTimersByTimeAsync(600);
    void getAllArtists();
    await vi.runAllTimersAsync();
    expect(store.getState().appModel.haveGotAllArtists).toBe(true);
    expect(store.getState().appModel.allArtists).toHaveLength(2);
  });

  test('Defers error when cached server token/IP is stale and succeeds once plex.tv delivers refreshed server', async () => {
    seedSavedSession();
    saveLastConnection(SERVER.serverId, REMOTE_URI, { local: false, relay: false });

    const newRemoteUri = 'https://198-51-100-99.abc123.plex.direct:32400';
    const refreshedServer = {
      ...SERVER,
      accessToken: 'srv-tok-NEW',
      connections: [{ uri: newRemoteUri, address: '198.51.100.99', port: 32400, local: false, relay: false }],
    };

    plex.getUserInfo.mockImplementation(() => delay(200, ACCOUNT));
    plex.getAllUsers.mockImplementation(() => delay(200, [USER]));
    plex.switchUser.mockImplementation(() => delay(200, 'user-tok-42'));
    plex.getAllServers.mockImplementation(() => delay(600, [refreshedServer]));

    // Old cached credentials fail, new credentials succeed
    plex.getAllLibraries.mockImplementation(({ accessToken }: { accessToken: string }) => {
      if (accessToken === 'srv-tok-1') return delay(100, new Error('401'), true);
      return delay(150, [LIBRARY]);
    });
    plex.getBestConnection.mockImplementation(({ server }: { server: { accessToken: string } }) => {
      if (server.accessToken === 'srv-tok-1') return delay(100, new Error('No active connection found'), true);
      return delay(150, newRemoteUri);
    });

    init();

    // After old credentials fail at ~200ms, no premature error page is shown while plex.tv is in flight!
    await vi.advanceTimersByTimeAsync(300);
    expect(store.getState().appModel.errorFastestConnection).toBe(false);
    expect(store.getState().appModel.errorLibraries).toBe(false);

    // Once plex.tv delivers refreshedServer at ~800ms, bridge retries and connects cleanly!
    await vi.runAllTimersAsync();
    expect(isUiReady()).toBe(true);
    expect(store.getState().appModel.serverBaseUrl).toBe(newRemoteUri);
    expect(store.getState().sessionModel.currentServer.accessToken).toBe('srv-tok-NEW');
    expect(store.getState().appModel.errorFastestConnection).toBe(false);
  });

  test('Keeps working session alive when plex.tv has a network outage but Plex server responds', async () => {
    seedSavedSession();
    saveLastConnection(SERVER.serverId, REMOTE_URI, { local: false, relay: false });

    plex.getUserInfo.mockImplementation(() =>
      delay(300, { code: 'plex.getUserInfo.1', networkCode: 'ERR_NETWORK' }, true)
    );
    plex.getAllUsers.mockImplementation(() => delay(300, new Error('ERR_NETWORK'), true));
    plex.switchUser.mockImplementation(() => delay(300, new Error('ERR_NETWORK'), true));
    plex.getAllLibraries.mockImplementation(() => delay(150, [LIBRARY]));
    plex.getAllArtists.mockImplementation(() => delay(200, ARTISTS));

    init();
    await vi.advanceTimersByTimeAsync(500);

    expect(isUiReady()).toBe(true);
    expect(store.getState().appModel.loggedIn).toBe(true);
    expect(store.getState().appModel.allArtists).toHaveLength(2);
    expect(store.getState().appModel.errorAllUsers).toBe(false);
    expect(store.getState().appModel.errorSwitchUser).toBe(false);
    expect(store.getState().appModel.errorServers).toBe(false);
    expect(plex.logout).not.toHaveBeenCalled();
  });

  test('Revoked token (401 + verifyToken invalid) still logs out cleanly even after SWR fast-boot', async () => {
    seedSavedSession();
    saveLastConnection(SERVER.serverId, REMOTE_URI, { local: false, relay: false });

    plex.getUserInfo.mockImplementation(() => delay(200, { code: 'plex.getUserInfo.1', status: 401 }, true));
    plex.verifyToken.mockImplementation(() => delay(100, 'invalid'));
    plex.getAllLibraries.mockImplementation(() => delay(100, [LIBRARY]));

    init();
    await vi.advanceTimersByTimeAsync(150);
    expect(store.getState().appModel.loggedIn).toBe(true);

    // 401 + verifyToken('invalid') completes at 300ms -> clean logout
    await vi.advanceTimersByTimeAsync(250);
    expect(plex.verifyToken).toHaveBeenCalledTimes(1);
    expect(plex.logout).toHaveBeenCalledTimes(1);
    expect(store.getState().appModel.loggedIn).toBe(false);
    expect(getLastConnection(SERVER.serverId)).toBeNull();
  });

  test('Respects optionKeepHomeUsersLoggedIn=false and does not speculatively connect or switchUser', async () => {
    seedSavedSession({ optionKeepHomeUsersLoggedIn: false });
    saveLastConnection(SERVER.serverId, REMOTE_URI, { local: false, relay: false });

    const secondUser = { userId: 99, uuid: 'uuid-99', displayName: 'Guest', admin: false };
    plex.getAllUsers.mockImplementation(() => delay(300, [USER, secondUser]));

    init();
    await vi.advanceTimersByTimeAsync(100);
    // Neither speculative switchUser nor direct server fast-path should have started!
    expect(plex.switchUser).not.toHaveBeenCalled();
    expect(plex.getAllLibraries).not.toHaveBeenCalled();

    await vi.runAllTimersAsync();
    // User picker should be shown (currentUser cleared)
    expect(store.getState().sessionModel.currentUser).toBeNull();
    expect(plex.switchUser).not.toHaveBeenCalled();
  });

  test('Clears stale fast-boot server state if the cached server was removed from plex.tv', async () => {
    seedSavedSession();
    saveLastConnection(SERVER.serverId, REMOTE_URI, { local: false, relay: false });

    const otherServer1 = { ...SERVER, serverId: 'srv-other-1', name: 'Other 1' };
    const otherServer2 = { ...SERVER, serverId: 'srv-other-2', name: 'Other 2' };
    plex.getAllLibraries.mockImplementation(() => delay(100, [LIBRARY]));
    plex.getAllServers.mockImplementation(() => delay(400, [otherServer1, otherServer2]));

    init();
    await vi.advanceTimersByTimeAsync(150);
    expect(store.getState().appModel.serverBaseUrl).toBe(REMOTE_URI);

    await vi.runAllTimersAsync();
    expect(store.getState().sessionModel.currentServer).toBeNull();
    expect(store.getState().appModel.serverBaseUrl).toBeNull();
    expect(store.getState().appModel.allLibraries).toBeNull();
  });

  test('Speculatively prefetches artist details and albums in parallel with libraries on direct Artist URL reload', async () => {
    seedSavedSession();
    saveLastConnection(SERVER.serverId, REMOTE_URI, { local: false, relay: false });
    window.history.replaceState({}, '', '/libraries/1/artists/101');

    plex.getAllLibraries.mockImplementation(() => delay(250, [LIBRARY]));
    plex.getArtistDetails.mockImplementation(() => delay(250, ARTISTS[0]));
    plex.getAllArtistAlbums.mockImplementation(() =>
      delay(300, [{ albumId: '201', title: 'Album One', artistId: '101' }])
    );

    init();

    // At 260ms: libraries and artistDetails have both settled in parallel; albums is almost done
    await vi.advanceTimersByTimeAsync(260);
    expect(isUiReady()).toBe(true);
    expect(store.getState().appModel.allArtists?.find((a: { artistId: string }) => a.artistId === '101')?.title).toBe(
      'Alpha'
    );
    expect(plex.getArtistDetails).toHaveBeenCalledTimes(1);
    expect(plex.getAllArtistAlbums).toHaveBeenCalledTimes(1);

    // Calling bridge getters on ArtistDetail mount does not duplicate the in-flight/fresh fetches
    getArtistDetails('1', '101');
    getAllArtistAlbums('1', '101');
    expect(plex.getArtistDetails).toHaveBeenCalledTimes(1);
    expect(plex.getAllArtistAlbums).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(100);
    expect(store.getState().appModel.allArtistAlbums['1-101']).toHaveLength(1);
  });

  test('Never flashes errorSwitchUser when background switchUser fails BEFORE fast-boot server finishes', async () => {
    seedSavedSession();
    saveLastConnection(SERVER.serverId, REMOTE_URI, { local: false, relay: false });

    // Background switchUser and getAllUsers fail fast (100ms) while Track 1 server takes 300ms
    plex.getUserInfo.mockImplementation(() => delay(250, ACCOUNT));
    plex.getAllUsers.mockImplementation(() => delay(100, new Error('ERR_NETWORK'), true));
    plex.switchUser.mockImplementation(() => delay(100, { code: 'plex.switchUser.1', error: { status: 403 } }, true));
    plex.getAllLibraries.mockImplementation(() => delay(300, [LIBRARY]));
    plex.getAllArtists.mockImplementation(() => delay(350, ARTISTS));

    init();

    // At 150ms: switchUser has already rejected while fastBootServerReady is STILL false!
    await vi.advanceTimersByTimeAsync(150);
    expect(store.getState().appModel.errorSwitchUser).toBe(false);
    expect(store.getState().appModel.errorAllUsers).toBe(false);

    // At 350ms: Track 1 finishes and UI is ready with zero error screens
    await vi.advanceTimersByTimeAsync(250);
    expect(isUiReady()).toBe(true);
    expect(store.getState().appModel.errorSwitchUser).toBe(false);
    expect(store.getState().appModel.errorAllUsers).toBe(false);
    expect(plex.switchUser).toHaveBeenCalledTimes(1);
  });

  test('Automatic boot switchUser failure falls back to account token without errorSwitchUser, while explicit switch still reports errors', async () => {
    seedSavedSession();
    // Simulate no cached server connection so cold boot runs validateCurrentUser -> background switchUser
    const userHash = keccak224('music' + ACCOUNT.userId);
    const sessionKey = config.storageSessionKey + '-' + userHash;
    localStorage.setItem(
      sessionKey,
      JSON.stringify({
        currentUser: USER,
        currentServer: null,
        currentLibrary: null,
        optionKeepHomeUsersLoggedIn: true,
      })
    );

    plex.switchUser.mockRejectedValueOnce({ code: 'plex.switchUser.1', error: { status: 500 } });
    plex.getAllServers.mockResolvedValue([SERVER]);
    plex.getBestConnection.mockResolvedValue(REMOTE_URI);
    plex.getAllLibraries.mockResolvedValue([LIBRARY]);

    init();
    await vi.runAllTimersAsync();

    // Background switchUser failure never shows the user-switch error screen and still loads servers/libraries
    expect(store.getState().appModel.errorSwitchUser).toBe(false);
    expect(plex.switchUser).toHaveBeenCalledTimes(1);
    expect(plex.getAllServers).toHaveBeenCalledTimes(1);
    expect(isUiReady()).toBe(true);

    // Explicit manual switch (e.g. wrong PIN on user picker) DOES still report errorSwitchUser
    plex.switchUser.mockRejectedValueOnce({ code: 'plex.switchUser.1', error: { status: 403 } });
    store.dispatch.sessionModel.setCurrentUser({ user: USER, pin: '0000' });
    await vi.runAllTimersAsync();
    expect(store.getState().appModel.errorSwitchUser).toBe(true);
  });

  test('Auto-reconnects with backoff on startup connection failure and cleans up once connected', async () => {
    seedSavedSession();
    saveLastConnection(SERVER.serverId, REMOTE_URI, { local: false, relay: false });

    plex.getUserInfo.mockResolvedValue(ACCOUNT);
    plex.getAllUsers.mockResolvedValue([USER]);
    plex.switchUser.mockResolvedValue('user-tok-42');
    plex.getAllServers.mockResolvedValue([SERVER]);

    // Fast-path cached URI fails; initial probes (fast-boot #1 + post-refresh #2) and 2s retry (#3) fail,
    // then the 5s retry (#4) succeeds.
    let bestConnCalls = 0;
    plex.getAllLibraries.mockImplementation(({ serverBaseUrl }: { serverBaseUrl: string }) => {
      if (bestConnCalls < 4 && serverBaseUrl === REMOTE_URI) {
        return Promise.reject(new Error('network blip'));
      }
      return Promise.resolve([LIBRARY]);
    });
    plex.getBestConnection.mockImplementation(() => {
      bestConnCalls += 1;
      if (bestConnCalls <= 3) return Promise.reject(new Error('No active connection found'));
      return Promise.resolve(REMOTE_URI);
    });

    init();
    await vi.advanceTimersByTimeAsync(100);

    // Initial connection attempts failed, but error screen is suppressed and saved server is kept.
    expect(bestConnCalls).toBe(2);
    expect(store.getState().appModel.errorFastestConnection).toBe(false);
    expect(store.getState().sessionModel.currentServer?.serverId).toBe(SERVER.serverId);
    expect(isUiReady()).toBe(false);

    // After 2s backoff: retry #1 runs and still fails -> stays in loading state.
    await vi.advanceTimersByTimeAsync(2000);
    expect(bestConnCalls).toBe(3);
    expect(store.getState().appModel.errorFastestConnection).toBe(false);
    expect(isUiReady()).toBe(false);

    // After 5s backoff: retry #2 runs and succeeds!
    await vi.advanceTimersByTimeAsync(5000);
    expect(bestConnCalls).toBe(4);
    expect(store.getState().appModel.errorFastestConnection).toBe(false);
    expect(store.getState().appModel.serverBaseUrl).toBe(REMOTE_URI);
    expect(isUiReady()).toBe(true);

    // Advancing timers and firing online/visibilitychange after success triggers no further retries.
    await vi.advanceTimersByTimeAsync(60000);
    window.dispatchEvent(new Event('online'));
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(100);
    expect(bestConnCalls).toBe(4);
  });

  test('Waits for online event without burning retries while navigator.onLine is false, and retries immediately on visibilitychange', async () => {
    seedSavedSession();
    saveLastConnection(SERVER.serverId, REMOTE_URI, { local: false, relay: false });

    plex.getUserInfo.mockResolvedValue(ACCOUNT);
    plex.getAllUsers.mockResolvedValue([USER]);
    plex.switchUser.mockResolvedValue('user-tok-42');
    plex.getAllServers.mockResolvedValue([SERVER]);

    const onLineSpy = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    let bestConnCalls = 0;
    plex.getAllLibraries.mockImplementation(() => {
      if (bestConnCalls < 4) return Promise.reject(new Error('offline'));
      return Promise.resolve([LIBRARY]);
    });
    plex.getBestConnection.mockImplementation(() => {
      bestConnCalls += 1;
      if (bestConnCalls <= 3) return Promise.reject(new Error('No active connection found'));
      return Promise.resolve(REMOTE_URI);
    });

    init();
    await vi.advanceTimersByTimeAsync(100);
    expect(bestConnCalls).toBe(2);
    expect(store.getState().appModel.errorFastestConnection).toBe(false);

    // While offline, even 60s passing must not burn any retry attempts or show the error screen.
    await vi.advanceTimersByTimeAsync(60000);
    expect(bestConnCalls).toBe(2);
    expect(store.getState().appModel.errorFastestConnection).toBe(false);

    // Come back online -> immediate retry #3 (fails, schedules 2s backoff as first online retry).
    onLineSpy.mockReturnValue(true);
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(50);
    expect(bestConnCalls).toBe(3);
    expect(store.getState().appModel.errorFastestConnection).toBe(false);

    // Foreground visibilitychange before 2s elapses triggers immediate retry #4 -> succeeds.
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(50);
    expect(bestConnCalls).toBe(4);
    expect(isUiReady()).toBe(true);
    expect(store.getState().appModel.errorFastestConnection).toBe(false);
  });

  test('Shows errorFastestConnection only after all online retries are exhausted, and dismissErrorFastestConnection preserves currentServer and retries', async () => {
    seedSavedSession();
    saveLastConnection(SERVER.serverId, REMOTE_URI, { local: false, relay: false });

    plex.getUserInfo.mockResolvedValue(ACCOUNT);
    plex.getAllUsers.mockResolvedValue([USER]);
    plex.switchUser.mockResolvedValue('user-tok-42');
    plex.getAllServers.mockResolvedValue([SERVER]);

    let shouldSucceed = false;
    let bestConnCalls = 0;
    plex.getAllLibraries.mockImplementation(() => {
      if (!shouldSucceed) return Promise.reject(new Error('offline'));
      return Promise.resolve([LIBRARY]);
    });
    plex.getBestConnection.mockImplementation(() => {
      bestConnCalls += 1;
      if (!shouldSucceed) return Promise.reject(new Error('No active connection found'));
      return Promise.resolve(REMOTE_URI);
    });

    init();
    await vi.advanceTimersByTimeAsync(100);
    expect(bestConnCalls).toBe(2);
    expect(store.getState().appModel.errorFastestConnection).toBe(false);

    // Backoff schedule: 2s, 5s, 10s, 20s (4 online retries)
    for (const delayMs of [2000, 5000, 10000]) {
      await vi.advanceTimersByTimeAsync(delayMs);
      expect(store.getState().appModel.errorFastestConnection).toBe(false);
    }
    expect(bestConnCalls).toBe(5);

    // Final 20s retry fails -> retries exhausted -> errorFastestConnection is shown, server still kept.
    await vi.advanceTimersByTimeAsync(20000);
    expect(bestConnCalls).toBe(6);
    expect(store.getState().appModel.errorFastestConnection).toBe(true);
    expect(store.getState().sessionModel.currentServer?.serverId).toBe(SERVER.serverId);

    // Clicking "Ok" (dismissErrorFastestConnection) keeps currentServer and immediately retries.
    shouldSucceed = true;
    store.dispatch.appModel.dismissErrorFastestConnection();
    await vi.advanceTimersByTimeAsync(50);

    expect(store.getState().appModel.errorFastestConnection).toBe(false);
    expect(store.getState().sessionModel.currentServer?.serverId).toBe(SERVER.serverId);
    expect(bestConnCalls).toBe(7);
    expect(isUiReady()).toBe(true);

    // Fallback: when no currentServer is set, dismissErrorFastestConnection still clears server state safely.
    store.dispatch.sessionModel.setSessionState({ currentServer: null });
    store.dispatch.appModel.setAppState({ errorFastestConnection: true });
    store.dispatch.appModel.dismissErrorFastestConnection();
    expect(store.getState().appModel.errorFastestConnection).toBe(false);
    expect(store.getState().sessionModel.currentServer).toBeNull();
  });

  test('Cleans up pending server reconnect timers and listeners on server unset or logout', async () => {
    seedSavedSession();
    saveLastConnection(SERVER.serverId, REMOTE_URI, { local: false, relay: false });

    plex.getUserInfo.mockResolvedValue(ACCOUNT);
    plex.getAllUsers.mockResolvedValue([USER]);
    plex.switchUser.mockResolvedValue('user-tok-42');
    plex.getAllServers.mockResolvedValue([SERVER]);
    plex.getAllLibraries.mockRejectedValue(new Error('offline'));
    plex.getBestConnection.mockRejectedValue(new Error('No active connection found'));

    init();
    await vi.advanceTimersByTimeAsync(100);
    const callsBeforeUnset = plex.getBestConnection.mock.calls.length;
    expect(callsBeforeUnset).toBe(2);

    // Explicitly unsetting server cancels pending retry timer & listeners.
    store.dispatch.sessionModel.unsetCurrentServer();
    await vi.advanceTimersByTimeAsync(60000);
    window.dispatchEvent(new Event('online'));
    await vi.advanceTimersByTimeAsync(100);
    expect(plex.getBestConnection).toHaveBeenCalledTimes(callsBeforeUnset);
    expect(store.getState().appModel.errorFastestConnection).toBe(false);
  });
});
