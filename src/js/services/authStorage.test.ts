import AES from 'crypto-js/aes';
import Utf8 from 'crypto-js/enc-utf8';

import config from 'js/_config/config';
import {
  AUTH_CLIENT_ID_KEY,
  clearAuthStorage,
  getPlexClientId,
  readAuthValue,
  resetAuthStorageMemory,
  restoreAuthStorage,
  saveAuthToken,
  writeAuthValue,
} from './authStorage';

const enc = (v: string) => AES.encrypt(v, config.encryptionKey).toString();
const plain = (v: string | null) => (v ? AES.decrypt(v, config.encryptionKey).toString(Utf8) : null);

const cookieValue = (key: string) => {
  const m = document.cookie
    .split(';')
    .map((p) => p.trim())
    .find((p) => p.startsWith('cx_' + key + '='));
  return m ? decodeURIComponent(m.slice(('cx_' + key + '=').length)) : null;
};

const clearCookies = () => {
  document.cookie.split(';').forEach((p) => {
    const name = p.split('=')[0].trim();
    if (name) document.cookie = `${name}=; Max-Age=0; Path=/`;
  });
};

describe('authStorage', () => {
  beforeEach(() => {
    localStorage.clear();
    clearCookies();
    resetAuthStorageMemory();
  });

  test('saving a token writes localStorage and a cookie copy', () => {
    saveAuthToken('tok-123', 'plex');
    expect(plain(localStorage.getItem(config.storageTokenKey))).toBe('tok-123');
    expect(plain(cookieValue(config.storageTokenKey))).toBe('tok-123');
    expect(readAuthValue(config.storageServiceKey)).toBe('plex');
  });

  test('a token missing from localStorage is restored from the cookie', () => {
    saveAuthToken('tok-abc', 'plex');
    localStorage.removeItem(config.storageTokenKey);
    expect(readAuthValue(config.storageTokenKey)).toBe('tok-abc');
    expect(localStorage.getItem(config.storageTokenKey)).toBeTruthy();
  });

  test('startup repair restores token and service from cookies and refreshes backups', async () => {
    saveAuthToken('tok-xyz', 'plex');
    localStorage.removeItem(config.storageTokenKey);
    localStorage.removeItem(config.storageServiceKey);
    await restoreAuthStorage();
    expect(readAuthValue(config.storageTokenKey)).toBe('tok-xyz');
    expect(readAuthValue(config.storageServiceKey)).toBe('plex');
  });

  test('logout clears every copy so nothing logs back in', async () => {
    saveAuthToken('tok-1', 'plex');
    clearAuthStorage('test');
    await restoreAuthStorage();
    expect(readAuthValue(config.storageTokenKey)).toBeNull();
    expect(cookieValue(config.storageTokenKey)).toBeNull();
  });

  test('an existing logged-in install keeps the legacy client identifier chromatix.app', () => {
    localStorage.setItem(config.storageTokenKey, enc('old-token'));
    expect(getPlexClientId()).toBe('chromatix.app');
    expect(readAuthValue(AUTH_CLIENT_ID_KEY)).toBe('chromatix.app');
  });

  test('a fresh install gets its own client identifier that stays the same', () => {
    const first = getPlexClientId();
    expect(first).toMatch(/^chromatix-[0-9a-f]{32}$/);
    resetAuthStorageMemory();
    localStorage.removeItem(AUTH_CLIENT_ID_KEY);
    // cookie copy survives
    expect(getPlexClientId()).toBe(first);
  });

  test('a stored client identifier is reused', () => {
    writeAuthValue(AUTH_CLIENT_ID_KEY, 'my-id');
    expect(getPlexClientId()).toBe('my-id');
  });

  test('fast-path skips awaiting IndexedDB when localStorage already has the login token', async () => {
    saveAuthToken('tok-fast', 'plex');
    const openSpy = vi.fn(() => {
      // Simulate a hanging IndexedDB open that never fires onsuccess/onerror
      return {} as IDBOpenDBRequest;
    });
    const origIndexedDB = globalThis.indexedDB;
    Object.defineProperty(globalThis, 'indexedDB', {
      configurable: true,
      value: { open: openSpy },
    });
    try {
      const mode = await restoreAuthStorage();
      expect(mode).toBe('fast');
      expect(readAuthValue(config.storageTokenKey)).toBe('tok-fast');
    } finally {
      Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: origIndexedDB });
    }
  });

  test('slow-path still checks IndexedDB when localStorage and cookies have no token', async () => {
    const mode = await restoreAuthStorage();
    expect(mode).toBe('idb');
  });
});
