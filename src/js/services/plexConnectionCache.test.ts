// Tests generated using AI

import {
  clearLastConnection,
  describeConnectionKind,
  getLastConnection,
  saveLastConnection,
} from './plexConnectionCache';

describe('Testing "plexConnectionCache" module', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  test('Saves and retrieves a working HTTPS connection for a serverId', () => {
    saveLastConnection('srv-1', 'https://1-2-3-4.abc.plex.direct:32400', { local: false, relay: false });
    const cached = getLastConnection('srv-1');
    expect(cached).toMatchObject({
      uri: 'https://1-2-3-4.abc.plex.direct:32400',
      local: false,
      relay: false,
    });
    expect(cached?.updatedAt).toBeGreaterThan(0);
  });

  test('Never caches plain http:// connections (HTTPS-first security invariant)', () => {
    saveLastConnection('srv-1', 'http://192.168.1.2:32400', { local: true, relay: false });
    expect(getLastConnection('srv-1')).toBeNull();
  });

  test('Rejects a cached URI that is no longer present in server.connections', () => {
    saveLastConnection('srv-1', 'https://old-ip.abc.plex.direct:32400', { local: false, relay: false });
    const connections = [{ uri: 'https://new-ip.abc.plex.direct:32400', local: false, relay: false }];
    expect(getLastConnection('srv-1', connections)).toBeNull();
  });

  test('Returns metadata from the live server.connections list when matched', () => {
    saveLastConnection('srv-1', 'https://1-2-3-4.abc.plex.direct:32400', { local: true, relay: false });
    const connections = [{ uri: 'https://1-2-3-4.abc.plex.direct:32400', local: false, relay: false }];
    expect(getLastConnection('srv-1', connections)).toMatchObject({
      uri: 'https://1-2-3-4.abc.plex.direct:32400',
      local: false,
      relay: false,
    });
  });

  test('Clears a single server or all servers on logout', () => {
    saveLastConnection('srv-1', 'https://1-2-3-4.abc.plex.direct:32400');
    saveLastConnection('srv-2', 'https://5-6-7-8.abc.plex.direct:32400');
    clearLastConnection('srv-1');
    expect(getLastConnection('srv-1')).toBeNull();
    expect(getLastConnection('srv-2')?.uri).toBe('https://5-6-7-8.abc.plex.direct:32400');

    clearLastConnection();
    expect(getLastConnection('srv-2')).toBeNull();
  });

  test('Describes connection kinds without leaking hostnames', () => {
    expect(describeConnectionKind({ local: true, relay: false })).toBe('local');
    expect(describeConnectionKind({ local: false, relay: false })).toBe('remote');
    expect(describeConnectionKind({ local: false, relay: true })).toBe('relay');
    expect(describeConnectionKind(null)).toBe('unknown');
  });
});
