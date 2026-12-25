// ======================================================================
// IMPORTS
// ======================================================================

import config from 'js/_config/config';
import { dlog } from 'js/debug/audioDebug';
import { aesDecrypt, aesEncrypt } from 'js/utils/crypto';

// ======================================================================
// OPTIONS
// ======================================================================

/**
 * Durable copy of the login data (Plex/Jellyfin token, service, cached account, Plex
 * client identifier). Every value is written encrypted (same scheme as
 * getLocalStorage/setLocalStorage) to three places: localStorage, a long-lived cookie
 * and IndexedDB. When one copy is missing (Tesla browser storage eviction), the value
 * is restored from another copy instead of showing the login page.
 */

const encryptionKey = config.encryptionKey;
const COOKIE_PREFIX = 'cx_';
const COOKIE_MAX_AGE_SEC = 10 * 365 * 24 * 60 * 60;
const IDB_NAME = 'chromatix-auth';
const IDB_STORE = 'kv';
const IDB_TIMEOUT_MS = 1500;

export const AUTH_CLIENT_ID_KEY = 'chromatix-plex-client-id';
export const AUTH_ACCOUNT_CACHE_KEY = 'chromatix-auth-account';

/** Keys mirrored across all three stores. */
export const AUTH_KEYS: readonly string[] = [
  config.storageTokenKey,
  config.storageServiceKey,
  AUTH_CLIENT_ID_KEY,
  AUTH_ACCOUNT_CACHE_KEY,
];

// ======================================================================
// HELPERS
// ======================================================================

const encrypt = (value: string): string => aesEncrypt(value, encryptionKey);

const decrypt = (encrypted: string | null): string | null => {
  if (!encrypted) return null;
  const value = aesDecrypt(encrypted, encryptionKey);
  return value || null;
};

// --- localStorage ---

const lsGet = (key: string): string | null => {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
};

const lsSet = (key: string, value: string): boolean => {
  try {
    window.localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
};

const lsRemove = (key: string): void => {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // ignore
  }
};

// --- cookie ---

const cookieName = (key: string): string => COOKIE_PREFIX + key;

const cookieGet = (key: string): string | null => {
  try {
    const name = cookieName(key) + '=';
    const parts = document.cookie ? document.cookie.split(';') : [];
    for (const part of parts) {
      const trimmed = part.trim();
      if (trimmed.startsWith(name)) return decodeURIComponent(trimmed.slice(name.length)) || null;
    }
  } catch {
    // ignore
  }
  return null;
};

const cookieSet = (key: string, value: string | null): void => {
  try {
    const secure = typeof location !== 'undefined' && location.protocol === 'https:' ? '; Secure' : '';
    const maxAge = value == null ? 0 : COOKIE_MAX_AGE_SEC;
    const encoded = value == null ? '' : encodeURIComponent(value);
    document.cookie = `${cookieName(key)}=${encoded}; Max-Age=${maxAge}; Path=/; SameSite=Lax${secure}`;
  } catch {
    // ignore
  }
};

// --- IndexedDB ---

const closeDbSafely = (db: IDBDatabase | null | undefined): void => {
  try {
    db?.close?.();
  } catch {
    // ignore
  }
};

const openDb = (): Promise<IDBDatabase | null> =>
  new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    let done = false;
    const finish = (db: IDBDatabase | null) => {
      if (!done) {
        done = true;
        resolve(db);
      } else if (db) {
        closeDbSafely(db);
      }
    };
    const timer = setTimeout(() => finish(null), IDB_TIMEOUT_MS);
    try {
      const request = indexedDB.open(IDB_NAME, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(IDB_STORE)) request.result.createObjectStore(IDB_STORE);
      };
      request.onsuccess = () => {
        clearTimeout(timer);
        finish(request.result);
      };
      request.onerror = () => {
        clearTimeout(timer);
        finish(null);
      };
      request.onblocked = () => {
        clearTimeout(timer);
        finish(null);
      };
    } catch {
      clearTimeout(timer);
      finish(null);
    }
  });

const idbGetAll = async (): Promise<Record<string, string>> => {
  const db = await openDb();
  if (!db) return {};
  return new Promise((resolve) => {
    const out: Record<string, string> = {};
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      closeDbSafely(db);
      resolve(out);
    };
    const timer = setTimeout(finish, IDB_TIMEOUT_MS);
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      AUTH_KEYS.forEach((key) => {
        const req = store.get(key);
        req.onsuccess = () => {
          if (typeof req.result === 'string') out[key] = req.result;
        };
      });
      tx.oncomplete = finish;
      tx.onerror = finish;
      tx.onabort = finish;
    } catch {
      finish();
    }
  });
};

const idbWrite = async (entries: Record<string, string | null>): Promise<void> => {
  const db = await openDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      closeDbSafely(db);
      resolve();
    };
    const timer = setTimeout(finish, IDB_TIMEOUT_MS);
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      Object.entries(entries).forEach(([key, value]) => {
        if (value == null) store.delete(key);
        else store.put(value, key);
      });
      tx.oncomplete = finish;
      tx.onerror = finish;
      tx.onabort = finish;
    } catch {
      finish();
    }
  });
};

const mirrorLater = (entries: Record<string, string | null>): void => {
  void idbWrite(entries);
};

// ======================================================================
// PUBLIC API
// ======================================================================

/** Read a login value (decrypted). Falls back to the cookie copy and repairs localStorage. */
export const readAuthValue = (key: string): string | null => {
  const fromLs = decrypt(lsGet(key));
  if (fromLs) return fromLs;
  const cookieRaw = cookieGet(key);
  const fromCookie = decrypt(cookieRaw);
  if (fromCookie && cookieRaw) {
    lsSet(key, cookieRaw);
    mirrorLater({ [key]: cookieRaw });
    dlog(`AUTH restored ${key} from cookie copy`);
    return fromCookie;
  }
  return null;
};

/** Write a login value to localStorage, cookie and IndexedDB. */
export const writeAuthValue = (key: string, value: string): void => {
  const encrypted = encrypt(value);
  lsSet(key, encrypted);
  cookieSet(key, encrypted);
  mirrorLater({ [key]: encrypted });
};

/** Remove a login value from all three stores. */
export const removeAuthValue = (key: string): void => {
  lsRemove(key);
  cookieSet(key, null);
  mirrorLater({ [key]: null });
};

/** Store the Plex/Jellyfin token and service durably after a successful login. */
export const saveAuthToken = (token: string, service: 'plex' | 'jellyfin'): void => {
  writeAuthValue(config.storageTokenKey, token);
  writeAuthValue(config.storageServiceKey, service);
  dlog(`AUTH token saved (${service}, localStorage+cookie+IndexedDB)`);
};

/** Explicit logout: drop token, service and cached account from every store. */
export const clearAuthStorage = (reason: string): void => {
  removeAuthValue(config.storageTokenKey);
  removeAuthValue(config.storageServiceKey);
  removeAuthValue(AUTH_ACCOUNT_CACHE_KEY);
  dlog(`AUTH storage cleared (${reason})`);
};

export const readCachedAccount = <T = unknown>(service: string): T | null => {
  const raw = readAuthValue(AUTH_ACCOUNT_CACHE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { service?: string; account?: T };
    return parsed?.service === service && parsed.account ? parsed.account : null;
  } catch {
    return null;
  }
};

export const writeCachedAccount = (service: string, account: unknown): void => {
  try {
    writeAuthValue(AUTH_ACCOUNT_CACHE_KEY, JSON.stringify({ service, account }));
  } catch {
    // ignore
  }
};

const randomId = (): string => {
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return 'chromatix-' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
};

let cachedClientId: string | null = null;

/**
 * Stable Plex client identifier. Existing installs keep the identifier their token was
 * issued with (`chromatix.app`), so nothing changes for a logged-in car; it is only
 * persisted durably. A fresh install without any token gets its own random identifier.
 */
export const getPlexClientId = (): string => {
  if (cachedClientId) return cachedClientId;
  const stored = readAuthValue(AUTH_CLIENT_ID_KEY);
  if (stored) {
    cachedClientId = stored;
    // Make sure every copy exists (older installs only had no copy at all).
    writeAuthValue(AUTH_CLIENT_ID_KEY, stored);
    return stored;
  }
  const hasToken = Boolean(readAuthValue(config.storageTokenKey));
  cachedClientId = hasToken ? 'chromatix.app' : randomId();
  writeAuthValue(AUTH_CLIENT_ID_KEY, cachedClientId);
  dlog(`AUTH client id created (${hasToken ? 'legacy chromatix.app' : 'new per-install id'})`);
  return cachedClientId;
};

/**
 * Startup repair (before the bridge checks the login): restore missing localStorage
 * copies from cookies (sync) or IndexedDB (async), and make sure cookies/IndexedDB hold
 * the current localStorage values. When localStorage/cookies already hold the login data,
 * IndexedDB mirroring runs in the background so boot never blocks waiting on IDB.
 * Never throws.
 */
export const restoreAuthStorage = async (): Promise<'fast' | 'idb'> => {
  try {
    const syncValues: Record<string, string> = {};
    const missingKeys: string[] = [];
    const report: string[] = [];
    let tokenFromLs = false;

    for (const key of AUTH_KEYS) {
      const lsRaw = lsGet(key);
      if (decrypt(lsRaw) && lsRaw) {
        if (key === config.storageTokenKey) tokenFromLs = true;
        if (cookieGet(key) !== lsRaw) cookieSet(key, lsRaw);
        syncValues[key] = lsRaw;
        report.push(`${key.replace('chromatix-', '')}=ls`);
        continue;
      }
      const cookieRaw = cookieGet(key);
      if (decrypt(cookieRaw) && cookieRaw) {
        lsSet(key, cookieRaw);
        syncValues[key] = cookieRaw;
        report.push(`${key.replace('chromatix-', '')}=cookie`);
        continue;
      }
      missingKeys.push(key);
    }

    // Fast-path: we already have a valid token synchronously (and either localStorage was
    // intact or cookies also restored the cached account). Don't stall startup on IndexedDB;
    // mirror any stale IDB entries asynchronously in the background.
    const hasTokenSync = !missingKeys.includes(config.storageTokenKey);
    const hasAccountSync = !missingKeys.includes(AUTH_ACCOUNT_CACHE_KEY);
    if (hasTokenSync && (tokenFromLs || hasAccountSync)) {
      missingKeys.forEach((key) => report.push(`${key.replace('chromatix-', '')}=-`));
      dlog(`AUTH storage check (fast) ${report.join(' ')}`);
      void idbGetAll().then((idb) => {
        const toMirror: Record<string, string> = {};
        for (const [key, raw] of Object.entries(syncValues)) {
          if (idb[key] !== raw) toMirror[key] = raw;
        }
        if (Object.keys(toMirror).length > 0) {
          mirrorLater(toMirror);
        }
      });
      return 'fast';
    }

    // Slow-path: token is missing from localStorage & cookies (eviction or logged-out);
    // await IndexedDB so an evicted login can still be recovered before showing the login page.
    const idb = await idbGetAll();
    const toMirror: Record<string, string> = {};
    for (const [key, raw] of Object.entries(syncValues)) {
      if (idb[key] !== raw) toMirror[key] = raw;
    }
    for (const key of missingKeys) {
      const idbRaw = idb[key];
      if (decrypt(idbRaw) && idbRaw) {
        lsSet(key, idbRaw);
        cookieSet(key, idbRaw);
        report.push(`${key.replace('chromatix-', '')}=idb`);
      } else {
        report.push(`${key.replace('chromatix-', '')}=-`);
      }
    }
    if (Object.keys(toMirror).length > 0) {
      mirrorLater(toMirror);
    }
    dlog(`AUTH storage check (idb) ${report.join(' ')}`);
    return 'idb';
  } catch {
    // storage unavailable: continue with whatever is there
    return 'fast';
  }
};

/** Reset the cached client identifier (unit tests). */
export const resetAuthStorageMemory = (): void => {
  cachedClientId = null;
};
