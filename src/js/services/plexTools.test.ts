// Tests generated using AI

import axios from 'js/services/http';

import { ALBUM_VIEW_LIMIT, getBestConnection, getRandomAlbums, getRecentAlbums, switchUser } from './plexTools';
import { clearLastConnection, getLastConnection, saveLastConnection } from './plexConnectionCache';

// ======================================================================
// MOCKS
// ======================================================================

const env = vi.hoisted(() => ({ isRealElectron: true }));

vi.mock('js/services/http', () => ({ default: { get: vi.fn(), head: vi.fn(), post: vi.fn() } }));

vi.mock('js/utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('js/utils')>()),
  getEnvironment: () => env,
}));

// ======================================================================
// HELPERS
// ======================================================================

const local = {
  uri: 'https://192-168-1-2.abc123.plex.direct:32400',
  address: '192.168.1.2',
  port: 32400,
  local: true,
  relay: false,
};
const remote = {
  uri: 'https://1-2-3-4.abc123.plex.direct:32400',
  address: '1.2.3.4',
  port: 32400,
  local: false,
  relay: false,
};
const relay = {
  uri: 'https://5-6-7-8.abc123.plex.direct:8443',
  address: '5.6.7.8',
  port: 8443,
  local: false,
  relay: true,
};

const directHttps = 'https://192.168.1.2:32400';
const directHttp = 'http://192.168.1.2:32400';

// plain http addresses as Plex itself may list them, e.g. when the server's secure connections setting is "Preferred"
const localHttp = { ...local, uri: directHttp };
const remoteHttp = { ...remote, uri: 'http://1.2.3.4:32400' };

const headMock = vi.mocked(axios.head);

let startTime = 0;
let requestTimes: Record<string, number> = {};

/**
 * Makes only the given URIs respond successfully, then resolves the best connection. Any URI with a response delay
 * (in ms) succeeds or fails after that delay, otherwise immediately.
 */
const resolveWith = async (
  workingUris: string[],
  connections = [local, remote, relay],
  responseDelays: Record<string, number> = {},
  options: { serverId?: string; skipUris?: string[] } = {}
) => {
  headMock.mockImplementation((uri: string) => {
    requestTimes[uri] = Date.now() - startTime;
    const respond = () =>
      workingUris.includes(uri)
        ? Promise.resolve({ data: '', status: 200, statusText: 'OK', headers: new Headers() })
        : Promise.reject(new Error('Unreachable'));
    if (!responseDelays[uri]) return respond();
    return new Promise((resolve) => setTimeout(resolve, responseDelays[uri])).then(respond);
  });
  startTime = Date.now();
  const result = getBestConnection({
    server: { serverId: options.serverId, accessToken: 'token', connections },
    skipUris: options.skipUris,
  });
  const settled = result.then(
    (value) => ({ value }),
    (error) => ({ error })
  );
  await vi.runAllTimersAsync();
  return settled;
};

const requestedUris = () => headMock.mock.calls.map(([uri]) => uri);

const requestSignal = (uri: string) => headMock.mock.calls.find(([calledUri]) => calledUri === uri)?.[1]?.signal;

// ======================================================================
// TESTS
// ======================================================================

describe('Testing "getBestConnection" function', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    headMock.mockReset();
    requestTimes = {};
    localStorage.clear();
    clearLastConnection();
    env.isRealElectron = true;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test('Prefers the local plex.direct connection and never tries http or relay', async () => {
    expect(await resolveWith([local.uri, remote.uri, relay.uri, directHttp])).toEqual({ value: local.uri });
    expect(requestedUris()).not.toContain(directHttp);
    expect(requestedUris()).not.toContain(relay.uri);
  });

  test('Gives local a head start over remote, so a slightly slow local still wins over an instant remote', async () => {
    const result = await resolveWith([local.uri, remote.uri], [local, remote], { [local.uri]: 100 });
    expect(result).toEqual({ value: local.uri });
    expect(requestedUris()).not.toContain(remote.uri);
  });

  test('Skips attempts still waiting on their delay once a connection has succeeded', async () => {
    expect(await resolveWith([local.uri, directHttps])).toEqual({ value: local.uri });
    expect(requestedUris()).not.toContain(directHttps);
  });

  test('Falls back to a direct https IP connection when plex.direct DNS fails', async () => {
    expect(await resolveWith([directHttps, directHttp, relay.uri])).toEqual({ value: directHttps });
    expect(requestedUris()).not.toContain(directHttp);
    expect(requestedUris()).not.toContain(relay.uri);
  });

  test('Only tries plain http once every secure candidate, including relay, has failed', async () => {
    expect(await resolveWith([directHttp])).toEqual({ value: directHttp });
    expect(requestedUris().indexOf(directHttp)).toBeGreaterThan(requestedUris().indexOf(directHttps));
    expect(requestedUris().indexOf(directHttp)).toBeGreaterThan(requestedUris().indexOf(relay.uri));
  });

  test('Prefers relay over plain http', async () => {
    expect(await resolveWith([directHttp, relay.uri])).toEqual({ value: relay.uri });
    expect(requestedUris()).not.toContain(directHttp);
  });

  test('Uses a remote connection rather than relay when local is unreachable', async () => {
    expect(await resolveWith([remote.uri, relay.uri])).toEqual({ value: remote.uri });
    expect(requestedUris()).not.toContain(relay.uri);
  });

  test('Falls back to relay when local and remote all fail', async () => {
    expect(await resolveWith([relay.uri])).toEqual({ value: relay.uri });
    expect(requestedUris().at(-1)).toBe(relay.uri);
  });

  test('Defers a Plex-listed local http address until secure local attempts have failed', async () => {
    env.isRealElectron = false;
    const result = await resolveWith([local.uri, localHttp.uri], [localHttp, local], { [local.uri]: 1000 });
    expect(result).toEqual({ value: local.uri });
    expect(requestedUris()).not.toContain(localHttp.uri);
  });

  test('Defers a Plex-listed remote http address until secure remote attempts have failed', async () => {
    const result = await resolveWith([remote.uri, remoteHttp.uri], [remote, remoteHttp], { [remote.uri]: 1000 });
    expect(result).toEqual({ value: remote.uri });
    expect(requestedUris()).not.toContain(remoteHttp.uri);
  });

  test('Does not try local http while a remote https attempt is still pending', async () => {
    const result = await resolveWith([remote.uri, directHttp], [local, remote], { [remote.uri]: 2500 });
    expect(result).toEqual({ value: remote.uri });
    expect(requestedUris()).not.toContain(directHttp);
  });

  test('An http-only remote group cannot beat a slightly slow local https connection', async () => {
    env.isRealElectron = false;
    const result = await resolveWith([local.uri, remoteHttp.uri], [local, remoteHttp], { [local.uri]: 100 });
    expect(result).toEqual({ value: local.uri });
    expect(requestedUris()).not.toContain(remoteHttp.uri);
  });

  test('Uses a Plex-listed http address once secure attempts have failed', async () => {
    env.isRealElectron = false;
    expect(await resolveWith([localHttp.uri], [local, localHttp])).toEqual({ value: localHttp.uri });
  });

  test('Only tries a local http address once when Plex lists it and it is also built directly', async () => {
    await resolveWith([], [local, localHttp]);
    expect(requestedUris().filter((uri) => uri === directHttp)).toHaveLength(1);
  });

  test('Never tries direct IP connections outside Electron', async () => {
    env.isRealElectron = false;
    expect(await resolveWith([directHttps, directHttp, relay.uri])).toEqual({ value: relay.uri });
    expect(requestedUris()).not.toContain(directHttps);
    expect(requestedUris()).not.toContain(directHttp);
  });

  test('Wraps IPv6 addresses in brackets for direct IP connections', async () => {
    const localIPv6 = { ...local, address: 'fd00::2', IPv6: true };
    expect(await resolveWith(['https://[fd00::2]:32400'], [localIPv6])).toEqual({ value: 'https://[fd00::2]:32400' });
  });

  test('Starts remote immediately once every local attempt has failed', async () => {
    env.isRealElectron = false;
    expect(await resolveWith([remote.uri], [local, remote], { [local.uri]: 500 })).toEqual({ value: remote.uri });
    expect(requestTimes[remote.uri]).toBe(500);
  });

  test('Starts remote after 2 seconds while local is still pending, and lets it win', async () => {
    env.isRealElectron = false;
    const result = await resolveWith([local.uri, remote.uri], [local, remote], { [local.uri]: 5000 });
    expect(result).toEqual({ value: remote.uri });
    expect(requestTimes[remote.uri]).toBe(2000);
  });

  test('Lets a slow local connection win if it responds before remote does', async () => {
    env.isRealElectron = false;
    const result = await resolveWith([local.uri, remote.uri], [local, remote], {
      [local.uri]: 2500,
      [remote.uri]: 1000,
    });
    expect(result).toEqual({ value: local.uri });
  });

  test('Starts relay after 4 seconds while direct attempts are still pending', async () => {
    env.isRealElectron = false;
    const result = await resolveWith([relay.uri], [local, remote, relay], {
      [local.uri]: 6000,
      [remote.uri]: 6000,
    });
    expect(result).toEqual({ value: relay.uri });
    expect(requestTimes[relay.uri]).toBe(4000);
  });

  test('Starts remote immediately when there are no local addresses, keeping relay 2 seconds behind', async () => {
    env.isRealElectron = false;
    const result = await resolveWith([relay.uri], [remote, relay], { [remote.uri]: 6000 });
    expect(result).toEqual({ value: relay.uri });
    expect(requestTimes[remote.uri]).toBe(0);
    expect(requestTimes[relay.uri]).toBe(2000);
  });

  test('Starts relay immediately when it is the only option', async () => {
    env.isRealElectron = false;
    expect(await resolveWith([relay.uri], [relay])).toEqual({ value: relay.uri });
    expect(requestTimes[relay.uri]).toBe(0);
  });

  test('Keeps the stagger between addresses in the first group when it is not local', async () => {
    env.isRealElectron = false;
    const remote2 = { ...remote, uri: 'https://1-2-3-5.abc123.plex.direct:32400', address: '1.2.3.5' };
    const result = await resolveWith([remote2.uri], [remote, remote2], { [remote.uri]: 6000 });
    expect(result).toEqual({ value: remote2.uri });
    expect(requestTimes[remote2.uri]).toBe(300);
  });

  test('Aborts attempts still in progress once a connection succeeds', async () => {
    env.isRealElectron = false;
    await resolveWith([local.uri, remote.uri], [local, remote], { [local.uri]: 5000 });
    expect(requestSignal(local.uri)?.aborted).toBe(true);
  });

  test('Rejects when no connection responds', async () => {
    const { error } = (await resolveWith([])) as { error: Error };
    expect(error.message).toBe('No active connection found');
  });

  // CACHED CONNECTION FAST-PATH (TESLA CELLULAR)

  test('Probes a cached remote HTTPS connection immediately at t=0 without waiting 2s on unreachable LAN', async () => {
    env.isRealElectron = false;
    saveLastConnection('srv-tesla', remote.uri, { local: false, relay: false });

    const result = await resolveWith(
      [remote.uri],
      [local, remote, relay],
      { [local.uri]: 6000, [remote.uri]: 200 },
      { serverId: 'srv-tesla' }
    );
    expect(result).toEqual({ value: remote.uri });
    expect(requestTimes[remote.uri]).toBe(0);
    // Remote responded in 200ms (before the 400ms local fallback delay), so LAN was never even probed.
    expect(requestedUris()).not.toContain(local.uri);
    expect(requestedUris()).not.toContain(relay.uri);
  });

  test('Falls back from a cached local HTTPS URI to remote in 600ms (instead of 2000ms) when LAN is blackholed', async () => {
    env.isRealElectron = false;
    saveLastConnection('srv-tesla', local.uri, { local: true, relay: false });

    const result = await resolveWith(
      [remote.uri],
      [local, remote, relay],
      { [local.uri]: 6000, [remote.uri]: 200 },
      { serverId: 'srv-tesla' }
    );
    expect(result).toEqual({ value: remote.uri });
    expect(requestTimes[local.uri]).toBe(0);
    expect(requestTimes[remote.uri]).toBe(600);
    // Cache is automatically updated to the newly winning remote HTTPS URI.
    expect(getLastConnection('srv-tesla')?.uri).toBe(remote.uri);
  });

  test('Starts a cached relay HTTPS connection at 800ms (instead of 4000ms) while still trying direct first', async () => {
    env.isRealElectron = false;
    saveLastConnection('srv-tesla', relay.uri, { local: false, relay: true });

    const result = await resolveWith(
      [relay.uri],
      [local, remote, relay],
      { [local.uri]: 6000, [remote.uri]: 6000, [relay.uri]: 150 },
      { serverId: 'srv-tesla' }
    );
    expect(result).toEqual({ value: relay.uri });
    expect(requestTimes[local.uri]).toBe(0);
    expect(requestTimes[remote.uri]).toBe(400);
    expect(requestTimes[relay.uri]).toBe(800);
  });

  test('Skips already-failed URIs passed via skipUris and starts the next HTTPS candidate immediately', async () => {
    env.isRealElectron = false;
    saveLastConnection('srv-tesla', local.uri, { local: true, relay: false });

    const result = await resolveWith(
      [remote.uri],
      [local, remote, relay],
      { [remote.uri]: 150 },
      { serverId: 'srv-tesla', skipUris: [local.uri] }
    );
    expect(result).toEqual({ value: remote.uri });
    expect(requestedUris()).not.toContain(local.uri);
    expect(requestTimes[remote.uri]).toBe(0);
  });

  test('Persists a winning HTTPS URI to the connection cache, but never caches plain http://', async () => {
    env.isRealElectron = false;
    await resolveWith([remote.uri], [local, remote], {}, { serverId: 'srv-https' });
    expect(getLastConnection('srv-https')?.uri).toBe(remote.uri);

    await resolveWith([localHttp.uri], [local, localHttp], {}, { serverId: 'srv-http' });
    expect(getLastConnection('srv-http')).toBeNull();
  });
});

describe('Testing "plexTools.switchUser"', () => {
  const postMock = vi.mocked(axios.post);

  beforeEach(() => {
    postMock.mockReset();
  });

  test('Omits empty pin from POST payload and resolves authToken', async () => {
    postMock.mockResolvedValueOnce({
      data: { authToken: 'switched-token-1' },
      status: 201,
      statusText: 'Created',
      headers: new Headers(),
    });

    const token = await switchUser({ uuid: 'user-uuid-1', pin: '' });
    expect(token).toBe('switched-token-1');
    expect(postMock).toHaveBeenCalledWith(
      'https://plex.tv/api/v2/home/users/user-uuid-1/switch',
      {
        includeSubscriptions: 1,
        includeProviders: 1,
        includeSettings: 1,
        includeSharedSettings: 1,
      },
      expect.objectContaining({ headers: expect.any(Object) })
    );
  });

  test('Includes pin when provided for PIN-protected home users', async () => {
    postMock.mockResolvedValueOnce({
      data: { authToken: 'switched-token-pin' },
      status: 201,
      statusText: 'Created',
      headers: new Headers(),
    });

    const token = await switchUser({ uuid: 'user-uuid-2', pin: '1234' });
    expect(token).toBe('switched-token-pin');
    expect(postMock).toHaveBeenCalledWith(
      'https://plex.tv/api/v2/home/users/user-uuid-2/switch',
      expect.objectContaining({ pin: '1234' }),
      expect.any(Object)
    );
  });
});

describe('Testing "plexTools.getRecentAlbums" and "plexTools.getRandomAlbums" 1000-album limit', () => {
  const getMock = vi.mocked(axios.get);

  const makeMetadata = (count: number) =>
    Array.from({ length: count }, (_, i) => ({
      ratingKey: String(i + 1),
      title: `Album ${i + 1}`,
      parentTitle: 'Artist',
      parentRatingKey: '99',
      addedAt: 1_700_000_000 + i,
    }));

  beforeEach(() => {
    getMock.mockReset();
  });

  test('getRecentAlbums passes Plex paging params (0..1000, addedAt:desc) and caps client-side to 1000', async () => {
    getMock.mockResolvedValueOnce({
      data: { MediaContainer: { Metadata: makeMetadata(1250) } },
      status: 200,
      statusText: 'OK',
      headers: new Headers(),
    });

    const albums = await getRecentAlbums({
      accessToken: 'tok',
      libraryId: '1',
      serverBaseUrl: 'https://192-168-1-2.abc123.plex.direct:32400',
    });

    expect(ALBUM_VIEW_LIMIT).toBe(1000);
    expect(albums).toHaveLength(1000);
    expect(getMock).toHaveBeenCalledWith(
      'https://192-168-1-2.abc123.plex.direct:32400/library/sections/1/all',
      expect.objectContaining({
        params: expect.objectContaining({
          type: 9,
          sort: 'addedAt:desc',
          'X-Plex-Container-Start': 0,
          'X-Plex-Container-Size': 1000,
        }),
      })
    );
  });

  test('getRandomAlbums passes Plex paging params (0..1000, sort:random) and caps client-side to 1000', async () => {
    getMock.mockResolvedValueOnce({
      data: { MediaContainer: { Metadata: makeMetadata(1500) } },
      status: 200,
      statusText: 'OK',
      headers: new Headers(),
    });

    const albums = await getRandomAlbums({
      accessToken: 'tok',
      libraryId: '1',
      serverBaseUrl: 'https://192-168-1-2.abc123.plex.direct:32400',
    });

    expect(albums).toHaveLength(1000);
    expect(getMock).toHaveBeenCalledWith(
      'https://192-168-1-2.abc123.plex.direct:32400/library/sections/1/all',
      expect.objectContaining({
        params: expect.objectContaining({
          type: 9,
          sort: 'random',
          'X-Plex-Container-Start': 0,
          'X-Plex-Container-Size': 1000,
        }),
      })
    );
  });
});
