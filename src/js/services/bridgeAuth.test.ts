import { getUserInfo } from './bridge';
import * as plexTools from './plexTools';
import store from 'js/store/store';
import { readCachedAccount, writeCachedAccount } from './authStorage';

vi.mock('./plexTools', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./plexTools')>()),
  getUserInfo: vi.fn(),
  verifyToken: vi.fn(),
  logout: vi.fn(),
}));
vi.mock('./jellyTools', async (importOriginal) => ({
  ...(await importOriginal<typeof import('./jellyTools')>()),
  logout: vi.fn(),
}));

const plex = plexTools as unknown as {
  getUserInfo: ReturnType<typeof vi.fn>;
  verifyToken: ReturnType<typeof vi.fn>;
  logout: ReturnType<typeof vi.fn>;
};

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('bridge.getUserInfo keeps the Plex login on network trouble', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    localStorage.clear();
    store.dispatch.appModel.setAppState({ loggedIn: false, currentAccount: null });
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });

  test('a network error / timeout does not log out and retries later', async () => {
    plex.getUserInfo.mockRejectedValue({ code: 'plex.getUserInfo.1', networkCode: 'ECONNABORTED' });
    getUserInfo('plex');
    await flush();
    expect(plex.logout).not.toHaveBeenCalled();
    expect(plex.verifyToken).not.toHaveBeenCalled();

    plex.getUserInfo.mockResolvedValue({ userId: 7, displayName: 'Jens' });
    await vi.advanceTimersByTimeAsync(3000);
    await flush();
    expect(store.getState().appModel.loggedIn).toBe(true);
    expect(readCachedAccount('plex')).toMatchObject({ userId: 7 });
  });

  test('offline start uses the cached account instead of the login page', async () => {
    writeCachedAccount('plex', { userId: 7, displayName: 'Jens' });
    plex.getUserInfo.mockRejectedValue({ code: 'plex.getUserInfo.1', networkCode: 'ERR_NETWORK' });
    getUserInfo('plex');
    await flush();
    expect(store.getState().appModel.loggedIn).toBe(true);
    expect(store.getState().appModel.currentAccount).toMatchObject({ userId: 7 });
    expect(plex.logout).not.toHaveBeenCalled();
  });

  test('a 401 logs out only when the counter-check against plex.tv also says invalid', async () => {
    plex.getUserInfo.mockRejectedValue({ code: 'plex.getUserInfo.1', status: 401 });
    plex.verifyToken.mockResolvedValueOnce('unknown');
    getUserInfo('plex');
    await flush();
    expect(plex.logout).not.toHaveBeenCalled();

    plex.verifyToken.mockResolvedValueOnce('invalid');
    getUserInfo('plex');
    await flush();
    expect(plex.logout).toHaveBeenCalledTimes(1);
  });
});
