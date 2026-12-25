// ======================================================================
// IMPORTS
// ======================================================================

import * as plexTools from 'js/services/plexTools';
import { findCachedAlbum, getLocalStorage, sameEntityId } from 'js/utils';
import { stripBasePath } from 'js/utils/basePath';
import { dlog } from 'js/debug/audioDebug';
import { bootLog, resetBootClock } from 'js/debug/bootTiming';
import {
  readAuthValue,
  readCachedAccount,
  restoreAuthStorage,
  writeAuthValue,
  writeCachedAccount,
} from 'js/services/authStorage';
import {
  clearLastConnection,
  describeConnectionKind,
  getLastConnection,
  saveLastConnection,
} from 'js/services/plexConnectionCache';
import config from 'js/_config/config';
import store from 'js/store/store';

// ======================================================================
// OPTIONS
// ======================================================================

const serviceTools = {
  jellyfin: null,
  plex: plexTools,
};

let jellyToolsPromise = null;
const loadJellyTools = () => {
  if (serviceTools.jellyfin) return Promise.resolve(serviceTools.jellyfin);
  if (!jellyToolsPromise) {
    jellyToolsPromise = import('js/services/jellyTools').then((mod) => {
      serviceTools.jellyfin = mod;
      return mod;
    });
  }
  return jellyToolsPromise;
};

const getServiceTools = (service) => (service === 'jellyfin' ? loadJellyTools() : Promise.resolve(plexTools));

const storageServiceKey = config.storageServiceKey;
const storageTokenKey = config.storageTokenKey;

// [NOTE] this is a temporary flag just in case this change
// causes any issues and needs to be reverted
const refetchData = true;

const fastLocalTimeoutMs = 1200;
const fastRemoteTimeoutMs = 3000;
const startupPrefetchFreshMs = 5000;
const libraryCacheFreshMs = 60000;
const searchCacheMaxEntries = 20;
export const ALBUM_VIEW_LIMIT = plexTools.ALBUM_VIEW_LIMIT;

const libraryCacheTimestamps = new Map();
const searchCache = new Map();

const isCacheFresh = (key) => {
  const ts = libraryCacheTimestamps.get(key);
  return ts !== undefined && Date.now() - ts < libraryCacheFreshMs;
};

const markCacheFresh = (key) => {
  libraryCacheTimestamps.set(key, Date.now());
};

const invalidateCacheKey = (key) => {
  libraryCacheTimestamps.delete(key);
};

const clearSearchCache = () => {
  searchCache.clear();
};

const isArtistCacheFresh = isCacheFresh;
const markArtistCacheFresh = markCacheFresh;

/** Clear all library/detail SWR freshness timestamps and search cache (on logout, library switch, or tests). */
export const clearLibraryCache = () => {
  libraryCacheTimestamps.clear();
  searchCache.clear();
  plexTools.clearArtistAppearanceTrackCache?.();
};

/** Alias retained for existing callers/tests. */
export const clearArtistCache = clearLibraryCache;

const isAbortError = (error) =>
  Boolean(error?.error?.name === 'AbortError' || error?.name === 'AbortError' || error?.error?.code === 'ERR_CANCELED');

let bootGeneration = 0;
let fastBootActive = false;
let fastBootServerReady = false;
let fastBootServerInFlight = false;
let allServersSeeded = false;
let allUsersSeeded = false;
let bootSwitchUserUuid = null;
let bootSwitchUserFailed = false;
let bootServersSettled = false;
let retryLibrariesAfterServerRefresh = false;
let lastStartupPrefetch = { kind: null, libraryId: null, at: 0 };

const resetBootState = () => {
  bootGeneration += 1;
  fastBootActive = false;
  fastBootServerReady = false;
  fastBootServerInFlight = false;
  allServersSeeded = false;
  allUsersSeeded = false;
  bootSwitchUserUuid = null;
  bootSwitchUserFailed = false;
  bootServersSettled = false;
  retryLibrariesAfterServerRefresh = false;
  lastStartupPrefetch = { kind: null, libraryId: null, at: 0 };
  if (userInfoRetryTimer) {
    clearTimeout(userInfoRetryTimer);
    userInfoRetryTimer = null;
  }
  userInfoRetryCount = 0;
  userInfoUsingCache = false;
  clearArtistCache();
  resetViewRecoveryState();
  clearServerConnectRetry();
};

/** Reset in-memory boot/retry flags (for unit tests). */
export const resetBridgeBootStateForTest = () => {
  resetBootState();
  runningRequests.clear();
  getUserServersRunning = false;
  getUserLibrariesRunning = false;
  getAllArtistsRunning = false;
  getAllAlbumsRunning = false;
  getRecentAlbumsRunning = false;
  getRandomAlbumsRunning = false;
};

// Fast-boot view prefetches that are still in flight, keyed by view kind. A view that mounts while
// its prefetch runs chains onto it and re-checks afterwards, so a discarded/failed/aborted prefetch
// (e.g. cached connection unreachable -> fallback) can never leave the view without data.
const startupPrefetchPending = new Map();

const trackStartupPrefetch = (kind, promise) => {
  const tracked = promise.finally(() => {
    if (startupPrefetchPending.get(kind) === tracked) startupPrefetchPending.delete(kind);
  });
  startupPrefetchPending.set(kind, tracked);
  return tracked;
};

// Bounded automatic retry for primary library views after a failed cold-start fetch
// (slow first handshake, token refresh, flaky mobile network), so no manual reload is needed.
const viewRetryDelaysMs = [1000, 3000, 8000];
const viewRetryState = new Map();

const clearViewRetry = (key) => {
  const entry = viewRetryState.get(key);
  if (entry?.timer) clearTimeout(entry.timer);
  viewRetryState.delete(key);
};

const scheduleViewRetry = (key, libraryId, retry) => {
  const entry = viewRetryState.get(key) || { count: 0, timer: null };
  if (entry.timer || entry.count >= viewRetryDelaysMs.length) return;
  const delayMs = viewRetryDelaysMs[entry.count];
  entry.count += 1;
  entry.timer = setTimeout(() => {
    entry.timer = null;
    const { appModel, sessionModel } = store.getState();
    if (!appModel.loggedIn || String(sessionModel.currentLibrary?.libraryId) !== String(libraryId)) return;
    dlog('VIEW retry ' + key + ' #' + entry.count);
    retry();
  }, delayMs);
  viewRetryState.set(key, entry);
};

const resetViewRecoveryState = () => {
  startupPrefetchPending.clear();
  viewRetryState.forEach((entry) => entry.timer && clearTimeout(entry.timer));
  viewRetryState.clear();
};

// Bounded automatic reconnect with backoff for startup/reload server connection failures
// (brief cellular dead zones, network handovers). While offline, waits for the `online`
// event instead of burning retry attempts; also retries immediately on `visibilitychange`
// when returning to the foreground while a retry is pending.
const serverConnectRetryDelaysMs = [2000, 5000, 10000, 20000];
let serverConnectRetryCount = 0;
let serverConnectRetryTimer = null;
let serverConnectRetryPending = false;
let serverConnectRetryGen = null;
let serverConnectRetryServerId = null;
let serverConnectListenersAttached = false;

const isBrowserOffline = () => typeof navigator !== 'undefined' && navigator.onLine === false;

const detachServerConnectListeners = () => {
  if (!serverConnectListenersAttached) return;
  serverConnectListenersAttached = false;
  if (typeof window !== 'undefined') {
    window.removeEventListener('online', onServerConnectOnline);
  }
  if (typeof document !== 'undefined') {
    document.removeEventListener('visibilitychange', onServerConnectVisibility);
  }
};

const cancelPendingServerConnectTimer = () => {
  if (serverConnectRetryTimer) {
    clearTimeout(serverConnectRetryTimer);
    serverConnectRetryTimer = null;
  }
  serverConnectRetryPending = false;
  detachServerConnectListeners();
};

export const clearServerConnectRetry = () => {
  cancelPendingServerConnectTimer();
  serverConnectRetryCount = 0;
  serverConnectRetryGen = null;
  serverConnectRetryServerId = null;
};

const triggerPendingServerConnectRetry = (reason) => {
  if (!serverConnectRetryPending) return;
  if (isBrowserOffline()) return;
  if (typeof document !== 'undefined' && reason === 'visibilitychange' && document.hidden) return;

  const gen = serverConnectRetryGen;
  const serverId = serverConnectRetryServerId;
  cancelPendingServerConnectTimer();

  const { appModel, sessionModel } = store.getState();
  if (
    bootGeneration !== gen ||
    !appModel.loggedIn ||
    appModel.allLibraries ||
    !sessionModel.currentServer ||
    String(sessionModel.currentServer.serverId) !== String(serverId)
  ) {
    clearServerConnectRetry();
    return;
  }

  dlog(`SERVER connect retry (${reason}) #${serverConnectRetryCount}`);
  getAllLibraries();
};

function onServerConnectOnline() {
  triggerPendingServerConnectRetry('online');
}

function onServerConnectVisibility() {
  if (typeof document !== 'undefined' && !document.hidden) {
    triggerPendingServerConnectRetry('visibilitychange');
  }
}

const attachServerConnectListeners = () => {
  if (serverConnectListenersAttached) return;
  serverConnectListenersAttached = true;
  if (typeof window !== 'undefined') {
    window.addEventListener('online', onServerConnectOnline);
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onServerConnectVisibility);
  }
};

const scheduleServerConnectRetry = (gen, serverId) => {
  const { appModel, sessionModel } = store.getState();
  if (
    bootGeneration !== gen ||
    !appModel.loggedIn ||
    appModel.allLibraries ||
    !serverId ||
    !sessionModel.currentServer ||
    String(sessionModel.currentServer.serverId) !== String(serverId)
  ) {
    clearServerConnectRetry();
    return false;
  }

  if (isBrowserOffline()) {
    if (serverConnectRetryTimer) {
      clearTimeout(serverConnectRetryTimer);
      serverConnectRetryTimer = null;
    }
    serverConnectRetryPending = true;
    serverConnectRetryGen = gen;
    serverConnectRetryServerId = serverId;
    attachServerConnectListeners();
    dlog('SERVER connect offline -> waiting for online');
    return true;
  }

  if (serverConnectRetryCount >= serverConnectRetryDelaysMs.length) {
    clearServerConnectRetry();
    return false;
  }

  const delayMs = serverConnectRetryDelaysMs[serverConnectRetryCount];
  serverConnectRetryCount += 1;
  serverConnectRetryPending = true;
  serverConnectRetryGen = gen;
  serverConnectRetryServerId = serverId;
  attachServerConnectListeners();

  if (serverConnectRetryTimer) {
    clearTimeout(serverConnectRetryTimer);
  }
  dlog(`SERVER connect retry scheduled #${serverConnectRetryCount} in ${delayMs}ms`);
  serverConnectRetryTimer = setTimeout(() => {
    serverConnectRetryTimer = null;
    if (isBrowserOffline()) {
      dlog('SERVER connect timer fired while offline -> waiting for online');
      return;
    }
    triggerPendingServerConnectRetry('backoff');
  }, delayMs);
  return true;
};

export const retryServerConnection = () => {
  clearServerConnectRetry();
  getAllLibraries();
};

const detectStartupPrefetchTarget = () => {
  if (typeof window === 'undefined') return { kind: 'artists' };
  const path = stripBasePath(window.location.pathname);
  if (path === '/' || path === '/login-jellyfin' || /^\/libraries\/[^/]+(?:\/artists)?\/?$/.test(path)) {
    return { kind: 'artists' };
  }
  if (/^\/libraries\/[^/]+\/albums\/?$/.test(path)) {
    return { kind: 'albums' };
  }
  if (/^\/libraries\/[^/]+\/recently-added\/?$/.test(path)) {
    return { kind: 'recentAlbums' };
  }
  if (/^\/libraries\/[^/]+\/random-albums\/?$/.test(path)) {
    return { kind: 'randomAlbums' };
  }
  const artistMatch = path.match(/^\/libraries\/([^/]+)\/(artists|album-artists)\/([^/]+)\/?$/);
  if (artistMatch) {
    return {
      kind: 'artistDetail',
      libraryId: artistMatch[1],
      variant: artistMatch[2] === 'album-artists' ? 'AlbumArtists' : 'Artists',
      artistId: artistMatch[3],
    };
  }
  return null;
};

// ======================================================================
// ABORT HANDLING
// ======================================================================

export const abortAllRequests = () => {
  clearServerConnectRetry();
  lastStartupPrefetch = { kind: null, libraryId: null, at: 0 };
  serviceTools.jellyfin?.abortAllRequests();
  plexTools.abortAllRequests();
};

// ======================================================================
// INIT - CHECKS IF AN AUTH TOKEN EXISTS
// ======================================================================

export const init = () => {
  console.log('%c--- bridge - init ---', 'color:#f9743b;');
  resetBootClock();
  resetBootState();
  bootLog('init');
  // Repair missing login data from the cookie / IndexedDB copies before checking it.
  restoreAuthStorage()
    .catch(() => 'fast')
    .then((mode) => {
      bootLog('authStorage', mode || 'fast');
      plexTools
        // Check for a Plex login PIN
        .checkPinStatus()
        // Check if the user is (theoretically) logged in
        .then((_response) => {
          return checkIfLoggedIn();
        })
        // Attempt to fetch the logged in user's info
        .then((response) => {
          getUserInfo(response.service);
        })
        .catch((error) => {
          bootLog('loggedOut', error?.code || 'unknown');
          dlog(`AUTH init: not logged in (${error?.code || 'unknown'})`);
          store.dispatch.appModel.setLoggedOut();
          if (error?.code) {
            if (
              ![
                'bridge.checkIfLoggedIn.1',
                // 'plex.checkPinStatus.1'
              ].includes(error.code)
            ) {
              console.error(error);
            }
          } else {
            console.error(error);
          }
        });
    });
};

const checkIfLoggedIn = () => {
  console.log('%c--- bridge - checkIfLoggedIn ---', 'color:#f9743b;');
  return new Promise((resolve, reject) => {
    const accessToken = readAuthValue(storageTokenKey);
    if (accessToken) {
      let service = readAuthValue(storageServiceKey);
      // [NOTE] this is here for backwards compatibility
      if (!service) {
        service = 'plex';
      }
      resolve({ service });
    } else {
      reject({
        code: 'bridge.checkIfLoggedIn.1',
        message: 'No auth token found',
        error: null,
      });
    }
  });
};

// ======================================================================
// LOGIN - JELLYFIN
// ======================================================================

/*
[NOTE]
Jellyfin login is API based and does not redirect you away.
*/

export const jellyLogin = (values) => {
  console.log('%c--- bridge - jellyLogin ---', 'color:#f9743b;');
  return new Promise((resolve, reject) => {
    loadJellyTools()
      .then((jelly) => jelly.login(values))
      .then((_response) => {
        mirrorJellyfinToken();
        getUserInfo('jellyfin');
      })
      .catch((error) => {
        console.error(error);
        reject(error);
      });
  });
};

// ======================================================================
// LOGIN - PLEX
// ======================================================================

/*
[NOTE]
Plex login actually redirects you away to a Plex login page on their site.
On return, a Plex PIN is verified in the init function, and then user data is fetched.
*/

export const plexLogin = () => {
  console.log('%c--- bridge - plexLogin ---', 'color:#f9743b;');
  plexTools
    .login()
    .then((_response) => {
      // [NOTE] this isn't normally reached as Plex login redirects you away
    })
    .catch((error) => {
      console.error(error);
      store.dispatch.appModel.setAppState({ errorLogin: true });
    });
};

/**
 * Finish an in-page Plex login (link code or e-mail/password). The token is already
 * stored durably by plexTools; load the account like a normal start.
 */
export const completePlexLogin = () => {
  console.log('%c--- bridge - completePlexLogin ---', 'color:#f9743b;');
  dlog('AUTH login complete -> loading account');
  getUserInfo('plex');
};

// ======================================================================
// LOGOUT
// ======================================================================

/** Copy the Jellyfin token/service into the durable backups after a Jellyfin login. */
const mirrorJellyfinToken = () => {
  const token = getLocalStorage(storageTokenKey);
  if (token) {
    writeAuthValue(storageTokenKey, token);
    writeAuthValue(storageServiceKey, 'jellyfin');
  }
};

export const logout = () => {
  console.log('%c--- bridge - logout ---', 'color:#f9743b;');
  const currentService = store.getState().appModel.currentService;
  abortAllRequests();
  resetBootState();
  clearLastConnection();
  serviceTools.jellyfin?.logout();
  plexTools.logout();
  const history = store.getState().appModel.history;
  store.dispatch.appModel.setLoggedOut();
  history?.replace('/');
};

// ======================================================================
// GET USER INFO & PLEX PARALLEL FAST-BOOT
// ======================================================================

const userInfoRetryDelaysMs = [3000, 6000, 12000, 30000, 60000];
let userInfoRetryTimer = null;
let userInfoRetryCount = 0;
let userInfoUsingCache = false;

const scheduleUserInfoRetry = (service) => {
  if (userInfoRetryTimer) return;
  const delay = userInfoRetryDelaysMs[Math.min(userInfoRetryCount, userInfoRetryDelaysMs.length - 1)];
  userInfoRetryCount += 1;
  userInfoRetryTimer = setTimeout(() => {
    userInfoRetryTimer = null;
    dlog(`AUTH retry user info #${userInfoRetryCount}`);
    getUserInfo(service);
  }, delay);
};

const enterWithCachedAccount = (service) => {
  const cached = readCachedAccount(service);
  if (!cached || store.getState().appModel.loggedIn) return false;
  userInfoUsingCache = true;
  dlog('AUTH offline start with cached account (token kept)');
  store.dispatch.appModel.setLoggedIn({ currentService: service, currentAccount: cached });
  return true;
};

/**
 * Commit a verified Plex serverBaseUrl + fresh libraries list during fast-boot, seeding
 * allUsers / allServers from the cached session if plex.tv revalidation is still in flight
 * so the full-screen loading spinner can clear immediately.
 */
const commitFastBootLibraries = (serverBaseUrl, libraries, cachedUser, cachedServer) => {
  clearServerConnectRetry();
  const state = store.getState().appModel;
  const patch = { serverBaseUrl };
  if (state.allUsers === null && cachedUser) {
    patch.allUsers = [cachedUser];
    allUsersSeeded = true;
  }
  if (state.allServers === null && cachedServer) {
    patch.allServers = [cachedServer];
    allServersSeeded = true;
  }
  fastBootServerReady = true;
  store.dispatch.appModel.setAppState(patch);
  store.dispatch.appModel.storeAllLibraries(libraries);
};

/**
 * Speculatively prefetch the landing view (Artists, Albums, or a direct ArtistDetail URL)
 * in parallel with the fast-path `/library/sections` check on the last known working HTTPS connection.
 */
const startFastBootViewPrefetch = (gen, cachedServer, cachedLibrary, serverBaseUrl, signal, readyPromise) => {
  const target = detectStartupPrefetchTarget();
  if (!target) return;

  const { accessToken } = cachedServer;
  const { libraryId } = cachedLibrary;

  if (target.kind === 'artists' && !getAllArtistsRunning) {
    getAllArtistsRunning = true;
    trackStartupPrefetch(
      'artists',
      plexTools
        .getAllArtists({ accessToken, libraryId, serverBaseUrl, signal })
        .then(async (response) => {
          const confirmed = await readyPromise;
          if (!confirmed || bootGeneration !== gen) return;
          const { appModel, sessionModel } = store.getState();
          if (!appModel.loggedIn || sessionModel.currentLibrary?.libraryId !== libraryId) return;
          lastStartupPrefetch = { kind: 'artists', libraryId, at: Date.now() };
          markArtistCacheFresh(`allArtists-${libraryId}`);
          bootLog('artists', `prefetch (${response?.length ?? 0})`);
          store.dispatch.appModel.setAppState({
            haveGotAllArtists: true,
            allArtists: response,
          });
        })
        .catch(() => {
          // Ignored: if fast-path failed or aborted, the normal view mount will fetch after fallback.
        })
        .finally(() => {
          getAllArtistsRunning = false;
        })
    );
  } else if (target.kind === 'albums' && !getAllAlbumsRunning) {
    getAllAlbumsRunning = true;
    trackStartupPrefetch(
      'albums',
      plexTools
        .getAllAlbums({ accessToken, libraryId, serverBaseUrl, signal })
        .then(async (response) => {
          const confirmed = await readyPromise;
          if (!confirmed || bootGeneration !== gen) return;
          const { appModel, sessionModel } = store.getState();
          if (!appModel.loggedIn || sessionModel.currentLibrary?.libraryId !== libraryId) return;
          lastStartupPrefetch = { kind: 'albums', libraryId, at: Date.now() };
          markCacheFresh(`allAlbums-${libraryId}`);
          bootLog('albums', `prefetch (${response?.length ?? 0})`);
          store.dispatch.appModel.setAppState({
            haveGotAllAlbums: true,
            allAlbums: response,
          });
        })
        .catch(() => {
          // Ignored: view mount will fetch after fallback.
        })
        .finally(() => {
          getAllAlbumsRunning = false;
        })
    );
  } else if (target.kind === 'recentAlbums' && !getRecentAlbumsRunning) {
    getRecentAlbumsRunning = true;
    trackStartupPrefetch(
      'recentAlbums',
      plexTools
        .getRecentAlbums({ accessToken, libraryId, serverBaseUrl, limit: ALBUM_VIEW_LIMIT, signal })
        .then(async (response) => {
          const confirmed = await readyPromise;
          if (!confirmed || bootGeneration !== gen) return;
          const { appModel, sessionModel } = store.getState();
          if (!appModel.loggedIn || sessionModel.currentLibrary?.libraryId !== libraryId) return;
          const capped = Array.isArray(response) ? response.slice(0, ALBUM_VIEW_LIMIT) : [];
          lastStartupPrefetch = { kind: 'recentAlbums', libraryId, at: Date.now() };
          markCacheFresh(`recentAlbums-${libraryId}`);
          bootLog('recentAlbums', `prefetch (${capped.length})`);
          store.dispatch.appModel.setAppState({
            haveGotRecentAlbums: true,
            recentAlbums: capped,
          });
        })
        .catch(() => {
          // Ignored: view mount will fetch after fallback.
        })
        .finally(() => {
          getRecentAlbumsRunning = false;
        })
    );
  } else if (target.kind === 'randomAlbums' && !getRandomAlbumsRunning) {
    getRandomAlbumsRunning = true;
    trackStartupPrefetch(
      'randomAlbums',
      plexTools
        .getRandomAlbums({ accessToken, libraryId, serverBaseUrl, limit: ALBUM_VIEW_LIMIT, signal })
        .then(async (response) => {
          const confirmed = await readyPromise;
          if (!confirmed || bootGeneration !== gen) return;
          const { appModel, sessionModel } = store.getState();
          if (!appModel.loggedIn || sessionModel.currentLibrary?.libraryId !== libraryId) return;
          const capped = Array.isArray(response) ? response.slice(0, ALBUM_VIEW_LIMIT) : [];
          lastStartupPrefetch = { kind: 'randomAlbums', libraryId, at: Date.now() };
          markCacheFresh(`randomAlbums-${libraryId}`);
          bootLog('randomAlbums', `prefetch (${capped.length})`);
          store.dispatch.appModel.setAppState({
            haveGotRandomAlbums: true,
            randomAlbums: capped,
          });
        })
        .catch(() => {
          // Ignored: view mount will fetch after fallback.
        })
        .finally(() => {
          getRandomAlbumsRunning = false;
        })
    );
  } else if (target.kind === 'artistDetail' && String(target.libraryId) === String(libraryId)) {
    const artistId = target.artistId;
    const detailsKey =
      target.variant === 'AlbumArtists'
        ? `getAlbumArtistDetails-${libraryId}-${artistId}`
        : `getArtistDetails-${libraryId}-${artistId}`;
    const albumsKey = `getAllArtistAlbums-${libraryId}-${artistId}`;

    if (!getRunningFetch(detailsKey)) {
      runFetch(detailsKey, () =>
        plexTools
          .getArtistDetails({ accessToken, artistId, libraryId, serverBaseUrl, signal })
          .then(async (response) => {
            const confirmed = await readyPromise;
            if (!confirmed || bootGeneration !== gen) return;
            const { appModel, sessionModel } = store.getState();
            if (!appModel.loggedIn || String(sessionModel.currentLibrary?.libraryId) !== String(libraryId)) return;
            markArtistCacheFresh(detailsKey);
            bootLog('artistDetails', `prefetch (${artistId})`);
            if (target.variant === 'AlbumArtists') {
              store.dispatch.appModel.storeAlbumArtistDetails(response);
            } else {
              store.dispatch.appModel.storeArtistDetails(response);
            }
          })
          .catch(() => {
            // Ignored: view mount will fetch after fallback.
          })
      );
    }

    if (!getRunningFetch(albumsKey)) {
      runFetch(albumsKey, () =>
        plexTools
          .getAllArtistAlbums({ accessToken, artistId, libraryId, serverBaseUrl, signal })
          .then(async (response) => {
            const confirmed = await readyPromise;
            if (!confirmed || bootGeneration !== gen) return;
            const { appModel, sessionModel } = store.getState();
            if (!appModel.loggedIn || String(sessionModel.currentLibrary?.libraryId) !== String(libraryId)) return;
            markArtistCacheFresh(albumsKey);
            bootLog('artistAlbums', `prefetch (${response?.length ?? 0})`);
            store.dispatch.appModel.storeArtistAlbums({ libraryId, artistId, artistAlbums: response });
          })
          .catch(() => {
            // Ignored: view mount will fetch after fallback.
          })
      );
    }
  }
};

/**
 * Track 1 of Plex parallel fast-boot: talk directly to the cached Plex server at t=0
 * instead of waiting for 4 serial plex.tv requests first.
 */
const startPlexFastServerConnect = async (gen, cachedUser, cachedServer, cachedLibrary) => {
  if (getUserLibrariesRunning) {
    fastBootServerInFlight = false;
    return;
  }
  getUserLibrariesRunning = true;
  fastBootServerInFlight = true;

  const cachedConn = getLastConnection(cachedServer.serverId, cachedServer.connections);
  let failedCachedUri = null;

  if (cachedConn) {
    const connKind = describeConnectionKind(cachedConn);
    bootLog('fastConn', `try ${connKind}`);
    const prefetchController = new AbortController();
    let resolveReady;
    const readyPromise = new Promise((resolve) => {
      resolveReady = resolve;
    });

    startFastBootViewPrefetch(
      gen,
      cachedServer,
      cachedLibrary,
      cachedConn.uri,
      prefetchController.signal,
      readyPromise
    );

    try {
      const libraries = await plexTools.getAllLibraries({
        accessToken: cachedServer.accessToken,
        serverBaseUrl: cachedConn.uri,
        timeout: cachedConn.local ? fastLocalTimeoutMs : fastRemoteTimeoutMs,
      });
      if (bootGeneration !== gen || !store.getState().appModel.loggedIn) {
        prefetchController.abort();
        resolveReady(false);
        getUserLibrariesRunning = false;
        fastBootServerInFlight = false;
        return;
      }
      bootLog('fastConn', `ok ${connKind}`);
      saveLastConnection(cachedServer.serverId, cachedConn.uri, {
        local: cachedConn.local,
        relay: cachedConn.relay,
      });
      getUserLibrariesRunning = false;
      fastBootServerInFlight = false;
      commitFastBootLibraries(cachedConn.uri, libraries, cachedUser, cachedServer);
      resolveReady(true);
      return;
    } catch {
      prefetchController.abort();
      resolveReady(false);
      failedCachedUri = cachedConn.uri;
      if (bootGeneration !== gen || !store.getState().appModel.loggedIn) {
        getUserLibrariesRunning = false;
        fastBootServerInFlight = false;
        return;
      }
      bootLog('fastConn', `fail ${connKind} -> probe`);
    }
  }

  // Fallback: probe the remaining connections of cachedServer in parallel with plex.tv revalidation.
  let serverBaseUrl;
  let failedStage = 'connection';
  try {
    serverBaseUrl = await plexTools.getBestConnection({
      server: cachedServer,
      skipUris: failedCachedUri ? [failedCachedUri] : [],
    });
    if (bootGeneration !== gen || !store.getState().appModel.loggedIn) {
      getUserLibrariesRunning = false;
      fastBootServerInFlight = false;
      return;
    }
    bootLog('connection', 'probe ok');
    failedStage = 'libraries';
    const libraries = await plexTools.getAllLibraries({
      accessToken: cachedServer.accessToken,
      serverBaseUrl,
    });
    if (bootGeneration !== gen || !store.getState().appModel.loggedIn) {
      getUserLibrariesRunning = false;
      fastBootServerInFlight = false;
      return;
    }
    bootLog('libraries', 'ok (probe)');
    getUserLibrariesRunning = false;
    fastBootServerInFlight = false;
    commitFastBootLibraries(serverBaseUrl, libraries, cachedUser, cachedServer);
  } catch (error) {
    getUserLibrariesRunning = false;
    fastBootServerInFlight = false;
    if (bootGeneration !== gen || !store.getState().appModel.loggedIn) return;
    bootLog('fastServer', `fail (${failedStage})`);

    // If plex.tv delivered a refreshed server while we were probing the stale cached one,
    // retry cleanly with the fresh server credentials/connections before showing an error.
    if (retryLibrariesAfterServerRefresh) {
      retryLibrariesAfterServerRefresh = false;
      getAllLibraries();
      return;
    }
    // If background switchUser failed earlier, recover via main account token (or PIN picker if protected).
    if (bootSwitchUserFailed && !bootServersSettled) {
      bootSwitchUserFailed = false;
      if (cachedUser?.pinProtected) {
        store.dispatch.sessionModel.unsetCurrentUser();
      } else {
        store.dispatch.appModel.storeUserToken(null);
      }
      return;
    }
    // If plex.tv getAllServers is still in flight, let validateCurrentServer retry once it arrives.
    if (!bootServersSettled) {
      return;
    }
    if (failedStage === 'connection') {
      const activeServerId = store.getState().sessionModel.currentServer?.serverId;
      if (String(activeServerId) !== String(cachedServer.serverId)) return;
      if (scheduleServerConnectRetry(gen, cachedServer.serverId)) return;
      console.error(error);
      store.dispatch.appModel.setAppState({ errorFastestConnection: true });
    } else {
      console.error(error);
      store.dispatch.appModel.setAppState({ errorLibraries: true });
    }
  }
};

/**
 * Kick off both Plex startup tracks in parallel right after cached session rehydration:
 * - Track 1: direct connection + libraries (+ view prefetch) to the cached Plex server
 * - Track 2: plex.tv background revalidation (getAllUsers + switchUser -> getAllServers)
 */
const startPlexParallelBoot = (gen) => {
  const { currentUser, currentServer, currentLibrary, optionKeepHomeUsersLoggedIn } = store.getState().sessionModel;
  const keepUser = optionKeepHomeUsersLoggedIn !== false;
  const willFastConnect = Boolean(
    keepUser &&
    currentUser &&
    currentServer?.serverId &&
    currentServer?.accessToken &&
    Array.isArray(currentServer.connections) &&
    currentServer.connections.length > 0 &&
    currentLibrary?.libraryId
  );

  // Set in-flight flag before starting Track 2 so a fast Track 2 failure never flashes a premature error screen.
  if (willFastConnect) {
    fastBootServerInFlight = true;
  }

  // Track 2a: always refresh home users from plex.tv in parallel with getUserInfo.
  getAllUsers('plex');

  // Track 2b: when the cached home user stays logged in, start switchUser in parallel too.
  if (keepUser && currentUser?.uuid) {
    bootSwitchUserUuid = currentUser.uuid;
    runSwitchUser({ uuid: currentUser.uuid, pin: '', background: true });
  }

  // Track 1: direct server connection when user + server + library are already known.
  if (willFastConnect) {
    bootLog('fastBoot', 'cached server+library');
    void startPlexFastServerConnect(gen, currentUser, currentServer, currentLibrary);
  }
};

/**
 * Load the account for a stored token.
 * - Returning Plex user with cached account: Stale-While-Revalidate fast-boot — enters
 *   immediately with the cached account and runs plex.tv revalidation + direct server
 *   connection in parallel, while still honouring 401/403 counter-check logout.
 * - Success: cache the account and log in (or refresh the cached account in place).
 * - Network error / timeout / 5xx: never log out. Retry with backoff; if a cached
 *   account exists, start with it right away.
 * - 401/403: counter-check the token against plex.tv/api/v2/user. Only log out when
 *   that check also says the token is invalid; otherwise keep it and retry.
 */
export const getUserInfo = (service) => {
  console.log('%c--- bridge - getUserInfo ---', 'color:#f9743b;');
  const alreadyLoggedIn = store.getState().appModel.loggedIn;
  if (!alreadyLoggedIn) {
    fastBootActive = false;
    fastBootServerReady = false;
    fastBootServerInFlight = false;
    allServersSeeded = false;
    allUsersSeeded = false;
    bootSwitchUserUuid = null;
    bootSwitchUserFailed = false;
    bootServersSettled = false;
    retryLibrariesAfterServerRefresh = false;
  }

  const cachedAccount = service === 'plex' ? readCachedAccount('plex') : null;
  const canSwrStart = service === 'plex' && Boolean(cachedAccount?.userId) && !alreadyLoggedIn;
  const gen = bootGeneration;

  if (canSwrStart) {
    userInfoUsingCache = true;
    fastBootActive = true;
    bootLog('fastBoot', 'cached account');
    store.dispatch.appModel.setLoggedIn({
      currentService: 'plex',
      currentAccount: cachedAccount,
      skipGetAllUsers: true,
    });
    startPlexParallelBoot(gen);
  }

  getServiceTools(service)
    .then((tools) => tools.getUserInfo())
    .then((response) => {
      if (bootGeneration !== gen) return;
      userInfoRetryCount = 0;
      if (userInfoRetryTimer) {
        clearTimeout(userInfoRetryTimer);
        userInfoRetryTimer = null;
      }
      writeCachedAccount(service, response);
      bootLog('userInfo', 'ok');
      if (userInfoUsingCache && store.getState().appModel.loggedIn) {
        userInfoUsingCache = false;
        dlog('AUTH user info refreshed in background');
        store.dispatch.appModel.setAppState({ currentAccount: response });
        return;
      }
      dlog(`AUTH user info ok (${service}) -> logged in`);
      store.dispatch.appModel.setLoggedIn({
        currentService: service,
        currentAccount: response,
      });
    })
    .catch(async (error) => {
      if (bootGeneration !== gen) return;
      console.error(error);
      if (service !== 'plex') {
        logout();
        return;
      }
      const status = error?.status ?? error?.error?.response?.status;
      dlog(`AUTH user info failed status=${status ?? '-'} net=${error?.networkCode ?? error?.error?.code ?? '-'}`);
      if (status === 401 || status === 403) {
        const verdict = await plexTools.verifyToken();
        if (bootGeneration !== gen) return;
        dlog(`AUTH counter-check plex.tv/api/v2/user -> ${verdict}`);
        if (verdict === 'invalid') {
          logout();
          return;
        }
        if (verdict === 'valid') {
          // Token is fine; the failing call was something else. Retry shortly.
          scheduleUserInfoRetry(service);
          return;
        }
      }
      if (!enterWithCachedAccount(service)) {
        dlog('AUTH keeping token, waiting for network');
      }
      scheduleUserInfoRetry(service);
    });
};

// ======================================================================
// GET ALL USERS
// ======================================================================

export const getAllUsers = (service) => {
  console.log('%c--- bridge - getAllUsers ---', 'color:#f9743b;');
  const gen = bootGeneration;
  if (service === 'jellyfin') {
    store.dispatch.appModel.storeAllUsers([]);
  } else {
    serviceTools[service]
      .getAllUsers()
      .then((response) => {
        if (bootGeneration !== gen) return;
        allUsersSeeded = false;
        bootLog('allUsers', `ok (${response?.length ?? 0})`);
        store.dispatch.appModel.storeAllUsers(response);
      })
      .catch((error) => {
        if (bootGeneration !== gen || isAbortError(error)) return;
        console.error(error);
        if (fastBootServerReady || fastBootServerInFlight) {
          dlog('BOOT allUsers bg failed (ignored; fast-boot active)');
          return;
        }
        store.dispatch.appModel.setAppState({ errorAllUsers: true });
      });
  }
};

// ======================================================================
// SWITCH USER
// ======================================================================

const runSwitchUser = ({ uuid, pin, background = false }) => {
  console.log('%c--- bridge - switchUser ---', 'color:#f9743b;');
  const currentService = store.getState().appModel.currentService;
  const gen = bootGeneration;

  serviceTools[currentService]
    .switchUser({
      uuid,
      pin,
    })
    .then((response) => {
      if (bootGeneration !== gen) return;
      bootSwitchUserFailed = false;
      bootLog('switchUser', 'ok');
      store.dispatch.appModel.storeUserToken(response);
    })
    .catch((error) => {
      if (bootGeneration !== gen || isAbortError(error)) return;
      console.error(error);
      if (background) {
        bootSwitchUserFailed = true;
        if (fastBootServerReady || fastBootServerInFlight) {
          dlog('BOOT switchUser bg failed (ignored; fast-boot active)');
          return;
        }
        const currentUser = store.getState().sessionModel.currentUser;
        const status = error?.error?.status ?? error?.error?.response?.status;
        if (currentUser?.pinProtected && !pin && (status === 401 || status === 403 || status === 404)) {
          dlog('BOOT switchUser needs PIN -> user picker');
          store.dispatch.sessionModel.unsetCurrentUser();
          return;
        }
        // Automatic boot revalidation failed: fall back to main account token for server discovery
        // instead of blocking the user with an unexpected "error switching your user" screen.
        dlog('BOOT switchUser bg failed -> fallback to account token');
        store.dispatch.appModel.storeUserToken(null);
        return;
      }
      store.dispatch.appModel.setAppState({ errorSwitchUser: true });
    });
};

export const switchUser = ({ uuid, pin, background = false }) => {
  // Consume the one-shot speculative boot switchUser so validateCurrentUser doesn't call it twice.
  if (fastBootActive && background && uuid && !pin && bootSwitchUserUuid === uuid) {
    bootSwitchUserUuid = null;
    return;
  }
  runSwitchUser({ uuid, pin, background });
};

// ======================================================================
// GET ALL SERVERS
// ======================================================================

let getUserServersRunning;

export const getAllServers = () => {
  if (!getUserServersRunning) {
    const prevAllResources = store.getState().appModel.allServers;
    if (!prevAllResources || allServersSeeded) {
      console.log('%c--- bridge - getAllServers ---', 'color:#f9743b;');
      getUserServersRunning = true;
      const gen = bootGeneration;

      const currentService = store.getState().appModel.currentService;
      const serverBaseUrl =
        currentService === 'jellyfin' ? store.getState().appModel.currentAccount.serverBaseUrl : null;
      const userToken = store.getState().appModel.userToken;

      serviceTools[currentService]
        .getAllServers({
          serverBaseUrl,
          userToken,
        })
        .then((response) => {
          if (bootGeneration !== gen) return;
          allServersSeeded = false;
          bootServersSettled = true;
          bootLog('allServers', `ok (${response?.length ?? 0})`);
          if (getUserLibrariesRunning && !store.getState().appModel.allLibraries) {
            retryLibrariesAfterServerRefresh = true;
          }
          store.dispatch.appModel.storeAllServers(response);
        })
        .catch((error) => {
          if (bootGeneration !== gen || isAbortError(error)) return;
          bootServersSettled = true;
          console.error(error);
          if (fastBootServerReady || fastBootServerInFlight) {
            dlog('BOOT allServers bg failed (ignored; fast-boot active)');
            return;
          }
          store.dispatch.appModel.setAppState({ errorServers: true });
        })
        .finally(() => {
          getUserServersRunning = false;
        });
    }
  }
};

// ======================================================================
// GET BEST SERVER CONNECTION
// ======================================================================

const getBestConnection = async (currentServer, currentService, currentAccount) => {
  let serverBaseUrl;
  if (currentAccount?.serverBaseUrl) {
    serverBaseUrl = currentAccount.serverBaseUrl;
    clearServerConnectRetry();
    store.dispatch.appModel.setAppState({ serverBaseUrl });
  } else {
    console.log('%c--- bridge - getBestConnection ---', 'color:#f9743b;');
    await plexTools.getBestConnection({ server: currentServer }).then((response) => {
      console.log('Established connection', response);
      bootLog('connection', 'ok');
      serverBaseUrl = response;
      clearServerConnectRetry();
      store.dispatch.appModel.setAppState({ serverBaseUrl });
    });
  }
  return serverBaseUrl;
};

// ======================================================================
// GET ALL LIBRARIES
// ======================================================================

let getUserLibrariesRunning;

export const getAllLibraries = async () => {
  if (!getUserLibrariesRunning) {
    const prevAllLibraries = store.getState().appModel.allLibraries;
    if (!prevAllLibraries) {
      const currentServer = store.getState().sessionModel.currentServer;
      if (currentServer) {
        console.log('%c--- bridge - getAllLibraries ---', 'color:#f9743b;');
        getUserLibrariesRunning = true;
        cancelPendingServerConnectTimer();
        const gen = bootGeneration;

        const currentService = store.getState().appModel.currentService;
        const currentAccount = currentService === 'jellyfin' ? store.getState().appModel.currentAccount : null;

        // before getting libraries, get the best server connection
        let serverBaseUrl;
        try {
          serverBaseUrl = await getBestConnection(currentServer, currentService, currentAccount);
        } catch (error) {
          getUserLibrariesRunning = false;
          if (bootGeneration !== gen || !store.getState().appModel.loggedIn) {
            return;
          }
          const activeServerId = store.getState().sessionModel.currentServer?.serverId;
          if (String(activeServerId) !== String(currentServer.serverId)) {
            return;
          }
          if (!scheduleServerConnectRetry(gen, currentServer.serverId)) {
            console.error(error);
            store.dispatch.appModel.setAppState({ errorFastestConnection: true });
          }
          return;
        }
        if (bootGeneration !== gen) {
          getUserLibrariesRunning = false;
          return;
        }

        const accessToken = store.getState().sessionModel.currentServer.accessToken;
        const userId = currentAccount?.userId;

        serviceTools[currentService]
          .getAllLibraries({
            accessToken,
            serverBaseUrl,
            userId,
          })
          .then((response) => {
            if (bootGeneration !== gen) return;
            bootLog('libraries', `ok (${response?.length ?? 0})`);
            if (fastBootActive) {
              const { appModel, sessionModel } = store.getState();
              if (appModel.allUsers === null || appModel.allServers === null) {
                commitFastBootLibraries(serverBaseUrl, response, sessionModel.currentUser, sessionModel.currentServer);
                return;
              }
            }
            store.dispatch.appModel.storeAllLibraries(response);
          })
          .catch((error) => {
            if (bootGeneration !== gen) return;
            console.error(error);
            store.dispatch.appModel.setAppState({ errorLibraries: true });
          })
          .finally(() => {
            getUserLibrariesRunning = false;
          });
      }
    }
  }
};

// ======================================================================
// GET ALL ARTISTS
// ======================================================================

let getAllArtistsRunning;

export const getAllArtists = ({ force = false } = {}) => {
  if (!isStoreReady()) return;
  const serverBaseUrl = store.getState().appModel.serverBaseUrl;
  const { libraryId } = store.getState().sessionModel.currentLibrary || {};
  if (!serverBaseUrl || !libraryId) return;
  const cacheKey = `allArtists-${libraryId}`;
  const runningFetch = getRunningFetch(cacheKey);
  if (runningFetch) {
    return runningFetch;
  }
  const pendingPrefetch = startupPrefetchPending.get('artists');
  if (pendingPrefetch) {
    return pendingPrefetch.then(() => getAllArtists({ force }));
  }
  if (!getAllArtistsRunning) {
    const haveGotAllArtists = store.getState().appModel.haveGotAllArtists;
    if (
      !force &&
      haveGotAllArtists &&
      (isCacheFresh(cacheKey) ||
        (lastStartupPrefetch.kind === 'artists' &&
          lastStartupPrefetch.libraryId === libraryId &&
          Date.now() - lastStartupPrefetch.at < startupPrefetchFreshMs))
    ) {
      return Promise.resolve();
    }
    if (force || refetchData || !haveGotAllArtists) {
      return runFetch(cacheKey, () => {
        console.log('%c--- bridge - getAllArtists ---', 'color:#f9743b;');
        getAllArtistsRunning = true;
        const accessToken = store.getState().sessionModel.currentServer.accessToken;
        const currentService = store.getState().appModel.currentService;

        return serviceTools[currentService]
          .getAllArtists({
            accessToken,
            libraryId,
            serverBaseUrl,
          })
          .then((response) => {
            // console.log(response);
            markCacheFresh(cacheKey);
            clearViewRetry(cacheKey);
            bootLog('artists', `ok (${response?.length ?? 0})`);
            store.dispatch.appModel.setAppState({
              haveGotAllArtists: true,
              allArtists: response,
            });
          })
          .catch((error) => {
            console.error(error);
            scheduleViewRetry(cacheKey, libraryId, () => getAllArtists({ force: true }));
          })
          .finally(() => {
            getAllArtistsRunning = false;
          });
      });
    }
  }
};

// ======================================================================
// GET ALL ALBUM ARTISTS
// ======================================================================

let getAllAlbumArtistsRunning;

export const getAllAlbumArtists = ({ force = false } = {}) => {
  if (!isStoreReady()) return;
  const serverBaseUrl = store.getState().appModel.serverBaseUrl;
  const { libraryId } = store.getState().sessionModel.currentLibrary || {};
  if (!serverBaseUrl || !libraryId) return;
  const cacheKey = `allAlbumArtists-${libraryId}`;
  const runningFetch = getRunningFetch(cacheKey);
  if (runningFetch) {
    return runningFetch;
  }
  if (!getAllAlbumArtistsRunning) {
    const haveGotAllAlbumArtists = store.getState().appModel.haveGotAllAlbumArtists;
    if (!force && haveGotAllAlbumArtists && isCacheFresh(cacheKey)) {
      return Promise.resolve();
    }
    if (force || refetchData || !haveGotAllAlbumArtists) {
      return runFetch(cacheKey, () => {
        console.log('%c--- bridge - getAllAlbumArtists ---', 'color:#f9743b;');
        getAllAlbumArtistsRunning = true;
        const accessToken = store.getState().sessionModel.currentServer.accessToken;
        const currentService = store.getState().appModel.currentService;

        return serviceTools[currentService]
          .getAllAlbumArtists({
            accessToken,
            libraryId,
            serverBaseUrl,
          })
          .then((response) => {
            // console.log(response);
            markCacheFresh(cacheKey);
            store.dispatch.appModel.setAppState({
              haveGotAllAlbumArtists: true,
              allAlbumArtists: response,
            });
          })
          .catch((error) => {
            console.error(error);
          })
          .finally(() => {
            getAllAlbumArtistsRunning = false;
          });
      });
    }
  }
};

// ======================================================================
// GET ARTIST DETAILS
// ======================================================================

export const getArtistDetails = (libraryId, artistId) => {
  if (!isStoreReady()) return;
  const runningKey = `getArtistDetails-${libraryId}-${artistId}`;
  const runningFetch = getRunningFetch(runningKey);
  if (runningFetch) {
    return runningFetch;
  }
  const { appModel } = store.getState();
  const prevArtistDetails = appModel.allArtists?.find((artist) => sameEntityId(artist.artistId, artistId));
  const hasFullCached = Boolean(prevArtistDetails && !prevArtistDetails._isShell && !prevArtistDetails.error404);
  if (hasFullCached && (isArtistCacheFresh(runningKey) || isArtistCacheFresh(`allArtists-${libraryId}`))) {
    return Promise.resolve();
  }
  if (refetchData || !hasFullCached) {
    return runFetch(runningKey, () => {
      console.log('%c--- bridge - getArtistDetails ---', 'color:#f9743b;');
      const accessToken = store.getState().sessionModel.currentServer.accessToken;
      const currentService = store.getState().appModel.currentService;
      const serverBaseUrl = store.getState().appModel.serverBaseUrl;
      const userId = currentService === 'jellyfin' ? store.getState().appModel.currentAccount.userId : null;

      return serviceTools[currentService]
        .getArtistDetails({
          accessToken,
          artistId,
          libraryId,
          serverBaseUrl,
          userId,
        })
        .then((response) => {
          // console.log(response);
          markArtistCacheFresh(runningKey);
          store.dispatch.appModel.storeArtistDetails(response);
        })
        .catch((error) => {
          console.error(error);
          if (error?.error?.status === 400 || error?.error?.status === 404) {
            store.dispatch.appModel.storeArtist404({ artistId });
          }
        });
    });
  }
};

// ======================================================================
// GET ALBUM ARTIST DETAILS
// ======================================================================

export const getAlbumArtistDetails = (libraryId, artistId) => {
  if (!isStoreReady()) return;
  const runningKey = `getAlbumArtistDetails-${libraryId}-${artistId}`;
  const runningFetch = getRunningFetch(runningKey);
  if (runningFetch) {
    return runningFetch;
  }
  const { appModel } = store.getState();
  const prevAlbumArtistDetails = appModel.allAlbumArtists?.find((artist) => sameEntityId(artist.artistId, artistId));
  const hasFullCached = Boolean(
    prevAlbumArtistDetails && !prevAlbumArtistDetails._isShell && !prevAlbumArtistDetails.error404
  );
  if (hasFullCached && (isArtistCacheFresh(runningKey) || isArtistCacheFresh(`allAlbumArtists-${libraryId}`))) {
    return Promise.resolve();
  }
  if (refetchData || !hasFullCached) {
    return runFetch(runningKey, () => {
      console.log('%c--- bridge - getAlbumArtistDetails ---', 'color:#f9743b;');
      const accessToken = store.getState().sessionModel.currentServer.accessToken;
      const currentService = store.getState().appModel.currentService;
      const serverBaseUrl = store.getState().appModel.serverBaseUrl;
      const userId = currentService === 'jellyfin' ? store.getState().appModel.currentAccount.userId : null;

      return serviceTools[currentService]
        .getArtistDetails({
          accessToken,
          artistId,
          libraryId,
          serverBaseUrl,
          userId,
        })
        .then((response) => {
          // console.log(response);
          markArtistCacheFresh(runningKey);
          store.dispatch.appModel.storeAlbumArtistDetails(response);
        })
        .catch((error) => {
          console.error(error);
          if (error?.error?.status === 400 || error?.error?.status === 404) {
            store.dispatch.appModel.storeAlbumArtist404({ artistId });
          }
        });
    });
  }
};

// ======================================================================
// GET ARTIST ALBUMS
// ======================================================================

export const getAllArtistAlbums = (libraryId, artistId) => {
  if (!isStoreReady()) return;
  const runningKey = `getAllArtistAlbums-${libraryId}-${artistId}`;
  const runningFetch = getRunningFetch(runningKey);
  if (runningFetch) {
    return runningFetch;
  }
  const prevAllAlbums = store.getState().appModel.allArtistAlbums[libraryId + '-' + artistId];
  if (prevAllAlbums && isArtistCacheFresh(runningKey)) {
    return Promise.resolve();
  }
  if (refetchData || !prevAllAlbums) {
    return runFetch(runningKey, () => {
      console.log('%c--- bridge - getAllArtistAlbums ---', 'color:#f9743b;');
      const accessToken = store.getState().sessionModel.currentServer.accessToken;
      const currentService = store.getState().appModel.currentService;
      const serverBaseUrl = store.getState().appModel.serverBaseUrl;
      const userId = currentService === 'jellyfin' ? store.getState().appModel.currentAccount.userId : null;

      return serviceTools[currentService]
        .getAllArtistAlbums({
          accessToken,
          artistId,
          libraryId,
          serverBaseUrl,
          userId,
        })
        .then((response) => {
          // console.log(response);
          markArtistCacheFresh(runningKey);
          store.dispatch.appModel.storeArtistAlbums({ libraryId, artistId, artistAlbums: response });
        })
        .catch((error) => {
          console.error(error);
        });
    });
  }
};

// ======================================================================
// GET ARTIST RELATED ALBUMS
// ======================================================================

export const getAllArtistRelatedAlbums = (libraryId, artistId) => {
  if (!isStoreReady()) return;
  const runningKey = `getAllArtistRelatedAlbums-${libraryId}-${artistId}`;
  const runningFetch = getRunningFetch(runningKey);
  if (runningFetch) {
    return runningFetch;
  }
  const prevAllRelated = store.getState().appModel.allArtistRelatedAlbums[libraryId + '-' + artistId];
  if (prevAllRelated && isArtistCacheFresh(runningKey)) {
    return Promise.resolve();
  }
  if (refetchData || !prevAllRelated) {
    return runFetch(runningKey, () => {
      console.log('%c--- bridge - getAllArtistRelatedAlbums ---', 'color:#f9743b;');
      const accessToken = store.getState().sessionModel.currentServer.accessToken;
      const currentService = store.getState().appModel.currentService;
      const serverBaseUrl = store.getState().appModel.serverBaseUrl;

      return serviceTools[currentService]
        .getAllArtistRelatedAlbums({
          accessToken,
          artistId,
          libraryId,
          serverBaseUrl,
        })
        .then((response) => {
          // console.log(response);
          markArtistCacheFresh(runningKey);
          store.dispatch.appModel.storeArtistRelated({ libraryId, artistId, artistRelated: response });
        })
        .catch((error) => {
          console.error(error);
          // Avoid trapping an artist with 0 primary albums in an endless loader if related fails;
          // leave freshness unset so the next visit retries.
          if (!prevAllRelated && !isAbortError(error)) {
            store.dispatch.appModel.storeArtistRelated({ libraryId, artistId, artistRelated: [] });
          }
        });
    });
  }
};

// ======================================================================
// GET ARTIST APPEARANCE ALBUMS
// ======================================================================

export const getAllArtistAppearanceAlbums = (libraryId, artistId, artistName) => {
  if (!isStoreReady()) return;
  const runningKey = `getAllArtistAppearanceAlbums-${libraryId}-${artistId}`;
  const runningFetch = getRunningFetch(runningKey);
  if (runningFetch) {
    return runningFetch;
  }
  const prevAllAppearanceAlbums = store.getState().appModel.allArtistAppearanceAlbums[libraryId + '-' + artistId];
  if (prevAllAppearanceAlbums && isArtistCacheFresh(runningKey)) {
    return Promise.resolve();
  }
  if (refetchData || !prevAllAppearanceAlbums) {
    return runFetch(runningKey, () => {
      console.log('%c--- bridge - getAllArtistAppearanceAlbums ---', 'color:#f9743b;');
      const accessToken = store.getState().sessionModel.currentServer.accessToken;
      const currentService = store.getState().appModel.currentService;
      const serverBaseUrl = store.getState().appModel.serverBaseUrl;
      const userId = currentService === 'jellyfin' ? store.getState().appModel.currentAccount.userId : null;

      return serviceTools[currentService]
        .getAllArtistAppearanceAlbums({
          accessToken,
          artistId,
          artistName,
          libraryId,
          serverBaseUrl,
          store,
          userId,
        })
        .then((response) => {
          // console.log(response);
          markArtistCacheFresh(runningKey);
          store.dispatch.appModel.storeArtistAppearanceAlbums({
            libraryId,
            artistId,
            artistAppearanceAlbums: response,
          });
        })
        .catch((error) => {
          console.error(error);
          if (!prevAllAppearanceAlbums && !isAbortError(error)) {
            store.dispatch.appModel.storeArtistAppearanceAlbums({
              libraryId,
              artistId,
              artistAppearanceAlbums: [],
            });
          }
        });
    });
  }
};

// ======================================================================
// GET ARTIST TRACKS
// ======================================================================

export const getAllArtistTracks = (libraryId, artistId, artistName) => {
  if (!isStoreReady()) return;
  const runningKey = `getAllArtistTracks-${libraryId}-${artistId}`;
  const runningFetch = getRunningFetch(runningKey);
  if (runningFetch) {
    return runningFetch;
  }
  const prevArtistTracks = store.getState().appModel.allArtistTracks[libraryId + '-' + artistId];
  if (prevArtistTracks && isArtistCacheFresh(runningKey)) {
    return Promise.resolve();
  }
  if (refetchData || !prevArtistTracks) {
    return runFetch(runningKey, () => {
      console.log('%c--- bridge - getAllArtistTracks ---', 'color:#f9743b;');
      const accessToken = store.getState().sessionModel.currentServer.accessToken;
      const currentService = store.getState().appModel.currentService;
      const serverBaseUrl = store.getState().appModel.serverBaseUrl;
      const userId = currentService === 'jellyfin' ? store.getState().appModel.currentAccount.userId : null;

      return serviceTools[currentService]
        .getAllArtistTracks({
          accessToken,
          artistId,
          artistName,
          libraryId,
          serverBaseUrl,
          userId,
        })
        .then((response) => {
          // console.log(response);
          markArtistCacheFresh(runningKey);
          store.dispatch.appModel.storeArtistTracks({
            libraryId,
            artistId,
            artistTracks: response,
          });
        })
        .catch((error) => {
          console.error(error);
        });
    });
  }
};

// ======================================================================
// GET ALL ALBUMS
// ======================================================================

let getAllAlbumsRunning;

export const getAllAlbums = ({ force = false } = {}) => {
  if (!isStoreReady()) return;
  const serverBaseUrl = store.getState().appModel.serverBaseUrl;
  const { libraryId } = store.getState().sessionModel.currentLibrary || {};
  if (!serverBaseUrl || !libraryId) return;
  const cacheKey = `allAlbums-${libraryId}`;
  const runningFetch = getRunningFetch(cacheKey);
  if (runningFetch) {
    return runningFetch;
  }
  const pendingPrefetch = startupPrefetchPending.get('albums');
  if (pendingPrefetch) {
    return pendingPrefetch.then(() => getAllAlbums({ force }));
  }
  if (!getAllAlbumsRunning) {
    const haveGotAllAlbums = store.getState().appModel.haveGotAllAlbums;
    if (
      !force &&
      haveGotAllAlbums &&
      (isCacheFresh(cacheKey) ||
        (lastStartupPrefetch.kind === 'albums' &&
          lastStartupPrefetch.libraryId === libraryId &&
          Date.now() - lastStartupPrefetch.at < startupPrefetchFreshMs))
    ) {
      return Promise.resolve();
    }
    if (force || refetchData || !haveGotAllAlbums) {
      return runFetch(cacheKey, () => {
        console.log('%c--- bridge - getAllAlbums ---', 'color:#f9743b;');
        getAllAlbumsRunning = true;
        const accessToken = store.getState().sessionModel.currentServer.accessToken;
        const currentService = store.getState().appModel.currentService;

        return serviceTools[currentService]
          .getAllAlbums({
            accessToken,
            libraryId,
            serverBaseUrl,
          })
          .then((response) => {
            // console.log(response);
            markCacheFresh(cacheKey);
            clearViewRetry(cacheKey);
            bootLog('albums', `ok (${response?.length ?? 0})`);
            store.dispatch.appModel.setAppState({
              haveGotAllAlbums: true,
              allAlbums: response,
            });
          })
          .catch((error) => {
            console.error(error);
            scheduleViewRetry(cacheKey, libraryId, () => getAllAlbums({ force: true }));
          })
          .finally(() => {
            getAllAlbumsRunning = false;
          });
      });
    }
  }
};

// ======================================================================
// GET RECENT ALBUMS (CAPPED AT 1000)
// ======================================================================

let getRecentAlbumsRunning;

export const getRecentAlbums = ({ force = false, limit = ALBUM_VIEW_LIMIT } = {}) => {
  if (!isStoreReady()) return;
  const serverBaseUrl = store.getState().appModel.serverBaseUrl;
  const { libraryId } = store.getState().sessionModel.currentLibrary || {};
  if (!serverBaseUrl || !libraryId) return;
  const effectiveLimit = Math.max(1, Math.min(ALBUM_VIEW_LIMIT, Number(limit) || ALBUM_VIEW_LIMIT));
  const cacheKey = `recentAlbums-${libraryId}`;
  const runningFetch = getRunningFetch(cacheKey);
  if (runningFetch) {
    return runningFetch;
  }
  const pendingPrefetch = startupPrefetchPending.get('recentAlbums');
  if (pendingPrefetch) {
    return pendingPrefetch.then(() => getRecentAlbums({ force, limit }));
  }
  if (!getRecentAlbumsRunning) {
    const haveGotRecentAlbums = store.getState().appModel.haveGotRecentAlbums;
    if (
      !force &&
      haveGotRecentAlbums &&
      (isCacheFresh(cacheKey) ||
        (lastStartupPrefetch.kind === 'recentAlbums' &&
          lastStartupPrefetch.libraryId === libraryId &&
          Date.now() - lastStartupPrefetch.at < startupPrefetchFreshMs))
    ) {
      return Promise.resolve();
    }
    if (force || refetchData || !haveGotRecentAlbums) {
      return runFetch(cacheKey, () => {
        console.log('%c--- bridge - getRecentAlbums ---', 'color:#f9743b;');
        getRecentAlbumsRunning = true;
        const accessToken = store.getState().sessionModel.currentServer.accessToken;
        const currentService = store.getState().appModel.currentService;

        return serviceTools[currentService]
          .getRecentAlbums({
            accessToken,
            libraryId,
            serverBaseUrl,
            limit: effectiveLimit,
          })
          .then((response) => {
            const capped = Array.isArray(response) ? response.slice(0, effectiveLimit) : [];
            markCacheFresh(cacheKey);
            clearViewRetry(cacheKey);
            bootLog('recentAlbums', `ok (${capped.length})`);
            store.dispatch.appModel.setAppState({
              haveGotRecentAlbums: true,
              recentAlbums: capped,
            });
          })
          .catch((error) => {
            console.error(error);
            scheduleViewRetry(cacheKey, libraryId, () => getRecentAlbums({ force: true }));
          })
          .finally(() => {
            getRecentAlbumsRunning = false;
          });
      });
    }
  }
};

// ======================================================================
// GET RANDOM ALBUMS (CAPPED AT 1000)
// ======================================================================

let getRandomAlbumsRunning;

export const getRandomAlbums = ({ force = false, limit = ALBUM_VIEW_LIMIT } = {}) => {
  if (!isStoreReady()) return;
  const serverBaseUrl = store.getState().appModel.serverBaseUrl;
  const { libraryId } = store.getState().sessionModel.currentLibrary || {};
  if (!serverBaseUrl || !libraryId) return;
  const effectiveLimit = Math.max(1, Math.min(ALBUM_VIEW_LIMIT, Number(limit) || ALBUM_VIEW_LIMIT));
  const cacheKey = `randomAlbums-${libraryId}`;
  const runningFetch = getRunningFetch(cacheKey);
  if (runningFetch) {
    return runningFetch;
  }
  const pendingPrefetch = startupPrefetchPending.get('randomAlbums');
  if (pendingPrefetch) {
    return pendingPrefetch.then(() => getRandomAlbums({ force, limit }));
  }
  if (!getRandomAlbumsRunning) {
    const haveGotRandomAlbums = store.getState().appModel.haveGotRandomAlbums;
    if (
      !force &&
      haveGotRandomAlbums &&
      (isCacheFresh(cacheKey) ||
        (lastStartupPrefetch.kind === 'randomAlbums' &&
          lastStartupPrefetch.libraryId === libraryId &&
          Date.now() - lastStartupPrefetch.at < startupPrefetchFreshMs))
    ) {
      return Promise.resolve();
    }
    if (force || refetchData || !haveGotRandomAlbums) {
      return runFetch(cacheKey, () => {
        console.log('%c--- bridge - getRandomAlbums ---', 'color:#f9743b;');
        getRandomAlbumsRunning = true;
        const accessToken = store.getState().sessionModel.currentServer.accessToken;
        const currentService = store.getState().appModel.currentService;

        return serviceTools[currentService]
          .getRandomAlbums({
            accessToken,
            libraryId,
            serverBaseUrl,
            limit: effectiveLimit,
          })
          .then((response) => {
            const capped = Array.isArray(response) ? response.slice(0, effectiveLimit) : [];
            markCacheFresh(cacheKey);
            clearViewRetry(cacheKey);
            bootLog('randomAlbums', `ok (${capped.length})`);
            store.dispatch.appModel.setAppState({
              haveGotRandomAlbums: true,
              randomAlbums: capped,
            });
          })
          .catch((error) => {
            console.error(error);
            scheduleViewRetry(cacheKey, libraryId, () => getRandomAlbums({ force: true }));
          })
          .finally(() => {
            getRandomAlbumsRunning = false;
          });
      });
    }
  }
};

// ======================================================================
// GET ALBUM DETAILS
// ======================================================================

export const getAlbumDetails = (libraryId, albumId, callback, { force = false } = {}) => {
  if (!isStoreReady()) return;
  const runningKey = `getAlbumDetails-${libraryId}-${albumId}`;
  const runningFetch = getRunningFetch(runningKey);
  if (runningFetch) {
    return runningFetch;
  }
  const { appModel } = store.getState();
  const prevAlbumDetails = findCachedAlbum(appModel, albumId);
  const hasFullCached = Boolean(prevAlbumDetails && !prevAlbumDetails.error404);
  if (
    !force &&
    !callback &&
    hasFullCached &&
    (isCacheFresh(runningKey) ||
      isCacheFresh(`allAlbums-${libraryId}`) ||
      isCacheFresh(`recentAlbums-${libraryId}`) ||
      isCacheFresh(`randomAlbums-${libraryId}`))
  ) {
    return Promise.resolve();
  }
  if (force || refetchData || !hasFullCached) {
    return runFetch(runningKey, () => {
      console.log('%c--- bridge - getAlbumDetails ---', 'color:#f9743b;');
      const accessToken = store.getState().sessionModel.currentServer.accessToken;
      const currentService = store.getState().appModel.currentService;
      const serverBaseUrl = store.getState().appModel.serverBaseUrl;

      return serviceTools[currentService]
        .getAlbumDetails({
          accessToken,
          albumId,
          libraryId,
          serverBaseUrl,
        })
        .then((response) => {
          // console.log(response);
          markCacheFresh(runningKey);
          store.dispatch.appModel.storeAlbumDetails(response);
          if (callback) {
            callback();
          }
        })
        .catch((error) => {
          console.error(error);
          if (error?.error?.status === 400 || error?.error?.status === 404) {
            store.dispatch.appModel.storeAlbum404({ albumId });
          }
        });
    });
  }
};

// ======================================================================
// GET ALBUM TRACKS
// ======================================================================

export const getAlbumTracks = (libraryId, albumId, { force = false } = {}) => {
  if (!isStoreReady()) return;
  const runningKey = `getAlbumTracks-${libraryId}-${albumId}`;
  const runningFetch = getRunningFetch(runningKey);
  if (runningFetch) {
    return runningFetch;
  }
  const prevAlbumTracks = store.getState().appModel.allAlbumTracks[libraryId + '-' + albumId];
  if (!force && prevAlbumTracks && isCacheFresh(runningKey)) {
    return Promise.resolve();
  }
  if (force || refetchData || !prevAlbumTracks) {
    return runFetch(runningKey, () => {
      console.log('%c--- bridge - getAlbumTracks ---', 'color:#f9743b;');
      const accessToken = store.getState().sessionModel.currentServer.accessToken;
      const currentService = store.getState().appModel.currentService;
      const serverBaseUrl = store.getState().appModel.serverBaseUrl;
      const userId = currentService === 'jellyfin' ? store.getState().appModel.currentAccount.userId : null;

      return serviceTools[currentService]
        .getAlbumTracks({
          accessToken,
          albumId,
          libraryId,
          serverBaseUrl,
          userId,
        })
        .then((response) => {
          // console.log(response);
          markCacheFresh(runningKey);
          store.dispatch.appModel.storeAlbumTracks({ libraryId, albumId, albumTracks: response });
        })
        .catch((error) => {
          console.error(error);
        });
    });
  }
};

// ======================================================================
// GET FOLDER ITEMS
// ======================================================================

export const getFolderItems = (folderId, { force = false } = {}) => {
  if (!isStoreReady()) return;
  const { libraryId } = store.getState().sessionModel.currentLibrary || {};
  if (!libraryId) return;
  const runningKey = `getFolderItems-${libraryId}-${folderId}`;
  const runningFetch = getRunningFetch(runningKey);
  if (runningFetch) {
    return runningFetch;
  }
  const prevFolderItems = store.getState().appModel.allFolderItems[libraryId + '-' + folderId];
  if (!force && prevFolderItems && isCacheFresh(runningKey)) {
    return Promise.resolve();
  }
  if (force || refetchData || !prevFolderItems) {
    return runFetch(runningKey, () => {
      console.log('%c--- bridge - getFolderItems ---', 'color:#f9743b;');
      const accessToken = store.getState().sessionModel.currentServer.accessToken;
      const currentService = store.getState().appModel.currentService;
      const serverBaseUrl = store.getState().appModel.serverBaseUrl;

      return serviceTools[currentService]
        .getFolderItems({
          accessToken,
          folderId,
          libraryId,
          serverBaseUrl,
        })
        .then((response) => {
          // console.log(response);
          markCacheFresh(runningKey);
          store.dispatch.appModel.storeFolderItems({ libraryId, folderId, folderItems: response });
        })
        .catch((error) => {
          console.error(error);
          if (error?.error?.status === 400 || error?.error?.status === 404) {
            store.dispatch.appModel.storeFolder404({ libraryId, folderId });
          }
        });
    });
  }
};

// ======================================================================
// GET ALL PLAYLISTS
// ======================================================================

export const getAllPlaylists = ({ force = false } = {}) => {
  if (!isStoreReady()) return;
  const { libraryId } = store.getState().sessionModel.currentLibrary || {};
  if (!libraryId) return;
  const cacheKey = `allPlaylists-${libraryId}`;
  const runningFetch = getRunningFetch(cacheKey);
  if (runningFetch && !force) {
    return runningFetch;
  }
  const prevAllPlaylists = store.getState().appModel.allPlaylists;
  if (!force && prevAllPlaylists && isCacheFresh(cacheKey)) {
    return Promise.resolve();
  }
  if (force || refetchData || !prevAllPlaylists) {
    return runFetch(cacheKey, () => {
      console.log('%c--- bridge - getAllPlaylists ---', 'color:#f9743b;');
      const currentService = store.getState().appModel.currentService;
      const accessToken = store.getState().sessionModel.currentServer.accessToken;
      const serverBaseUrl = store.getState().appModel.serverBaseUrl;
      const timeStamp = store.getState().appModel.timeStamp;
      const allPlaylistEdits = store.getState().appModel.allPlaylistEdits;
      const userId = currentService === 'jellyfin' ? store.getState().appModel.currentAccount.userId : null;

      return serviceTools[currentService]
        .getAllPlaylists({
          accessToken,
          libraryId,
          serverBaseUrl,
          timeStamp,
          allPlaylistEdits,
          userId,
        })
        .then((response) => {
          // console.log(response);
          markCacheFresh(cacheKey);
          store.dispatch.appModel.setAppState({ allPlaylists: response });
        })
        .catch((error) => {
          console.error(error);
        });
    });
  }
};

// ======================================================================
// GET PLAYLIST DETAILS
// ======================================================================

export const getPlaylistDetails = (libraryId, playlistId, { force = false } = {}) => {
  if (!isStoreReady()) return;
  const runningKey = `getPlaylistDetails-${libraryId}-${playlistId}`;
  const runningFetch = getRunningFetch(runningKey);
  if (runningFetch && !force) {
    return runningFetch;
  }
  const prevPlaylistDetails = store
    .getState()
    .appModel.allPlaylists?.find((playlist) => sameEntityId(playlist.playlistId, playlistId));
  const hasFullCached = Boolean(prevPlaylistDetails && !prevPlaylistDetails.error404);
  if (!force && hasFullCached && (isCacheFresh(runningKey) || isCacheFresh(`allPlaylists-${libraryId}`))) {
    return Promise.resolve();
  }
  if (force || refetchData || !hasFullCached) {
    return runFetch(runningKey, () => {
      console.log('%c--- bridge - getPlaylistDetails ---', 'color:#f9743b;');
      const currentService = store.getState().appModel.currentService;
      const accessToken = store.getState().sessionModel.currentServer.accessToken;
      const serverBaseUrl = store.getState().appModel.serverBaseUrl;
      const playlistEditCount = store.getState().appModel.allPlaylistEdits[playlistId] || 0;
      const timeStamp = store.getState().appModel.timeStamp + playlistEditCount;
      const userId = currentService === 'jellyfin' ? store.getState().appModel.currentAccount.userId : null;

      return serviceTools[currentService]
        .getPlaylistDetails({
          accessToken,
          libraryId,
          playlistId,
          serverBaseUrl,
          timeStamp,
          userId,
        })
        .then((response) => {
          // console.log(response);
          markCacheFresh(runningKey);
          store.dispatch.appModel.storePlaylistDetails(response);
        })
        .catch((error) => {
          console.error(error);
          if (error?.error?.status === 400 || error?.error?.status === 404) {
            store.dispatch.appModel.storePlaylist404({ playlistId });
          }
        });
    });
  }
};

// ======================================================================
// GET PLAYLIST TRACKS
// ======================================================================

export const getPlaylistTracks = (libraryId, playlistId, { force = false } = {}) => {
  if (!isStoreReady()) return;
  const runningKey = `getPlaylistTracks-${libraryId}-${playlistId}`;
  const runningFetch = getRunningFetch(runningKey);
  if (runningFetch && !force) {
    return runningFetch;
  }
  const prevPlaylistTracks = store.getState().appModel.allPlaylistTracks[libraryId + '-' + playlistId];
  if (!force && prevPlaylistTracks && isCacheFresh(runningKey)) {
    return Promise.resolve();
  }
  if (force || refetchData || !prevPlaylistTracks) {
    return runFetch(runningKey, () => {
      console.log('%c--- bridge - getPlaylistTracks ---', 'color:#f9743b;');
      const accessToken = store.getState().sessionModel.currentServer.accessToken;
      const currentService = store.getState().appModel.currentService;
      const serverBaseUrl = store.getState().appModel.serverBaseUrl;

      return serviceTools[currentService]
        .getPlaylistTracks({
          accessToken,
          libraryId,
          playlistId,
          serverBaseUrl,
        })
        .then((response) => {
          // console.log(response);
          markCacheFresh(runningKey);
          store.dispatch.appModel.storePlaylistTracks({ libraryId, playlistId, playlistTracks: response });
        })
        .catch((error) => {
          console.error(error);
        });
    });
  }
};

// ======================================================================
// CREATE PLAYLIST
// ======================================================================

export const createPlaylist = ({ title, itemIds, navigate = true }) => {
  if (!isStoreReady()) return;
  const currentService = store.getState().appModel.currentService;
  const accessToken = store.getState().sessionModel.currentServer.accessToken;
  const serverId = store.getState().sessionModel.currentServer.serverId;
  const serverBaseUrl = store.getState().appModel.serverBaseUrl;
  const userId = currentService === 'jellyfin' ? store.getState().appModel.currentAccount.userId : null;
  const { libraryId } = store.getState().sessionModel.currentLibrary;
  return serviceTools[currentService]
    .createPlaylist({ accessToken, libraryId, serverId, serverBaseUrl, title, userId, itemIds })
    .then(async (response) => {
      // refresh data
      clearSearchCache();
      await getAllPlaylists({ force: true });
      const newPlaylistId = currentService === 'jellyfin' ? response.Id : response.ratingKey;
      // navigate to the new playlist details page
      if (navigate) {
        store.getState().appModel.history.push(`/libraries/${libraryId}/playlists/${newPlaylistId}`);
      }
      return newPlaylistId;
    })
    .catch((error) => {
      console.error(error);
      throw error;
    });
};

// ======================================================================
// EDIT PLAYLIST
// ======================================================================

export const editPlaylist = ({ playlistId, title }) => {
  if (!isStoreReady()) return;
  const currentService = store.getState().appModel.currentService;
  const accessToken = store.getState().sessionModel.currentServer.accessToken;
  const serverBaseUrl = store.getState().appModel.serverBaseUrl;
  const { libraryId } = store.getState().sessionModel.currentLibrary;
  return serviceTools[currentService]
    .editPlaylist({ accessToken, serverBaseUrl, playlistId, title })
    .then(async () => {
      // refresh data
      clearSearchCache();
      await Promise.all([getAllPlaylists({ force: true }), getPlaylistDetails(libraryId, playlistId, { force: true })]);
    })
    .catch((error) => {
      console.error(error);
      throw error;
    });
};

// ======================================================================
// DELETE PLAYLIST
// ======================================================================

export const deletePlaylist = ({ playlistId }) => {
  if (!isStoreReady()) return;
  const currentService = store.getState().appModel.currentService;
  const accessToken = store.getState().sessionModel.currentServer.accessToken;
  const serverBaseUrl = store.getState().appModel.serverBaseUrl;
  const { libraryId } = store.getState().sessionModel.currentLibrary;
  return serviceTools[currentService]
    .deletePlaylist({ accessToken, serverBaseUrl, playlistId })
    .then(async () => {
      // refresh data
      clearSearchCache();
      invalidateCacheKey(`getPlaylistDetails-${libraryId}-${playlistId}`);
      invalidateCacheKey(`getPlaylistTracks-${libraryId}-${playlistId}`);
      await getAllPlaylists({ force: true });
      // navigate to playlists page
      store.getState().appModel.history.push(`/libraries/${libraryId}/playlists`);
    })
    .catch((error) => {
      console.error(error);
      throw error;
    });
};

// ======================================================================
// ADD TRACK TO PLAYLIST
// ======================================================================

export const addTracksToPlaylist = ({ playlistId, trackIds }) => {
  if (!isStoreReady()) return;
  const currentService = store.getState().appModel.currentService;
  const accessToken = store.getState().sessionModel.currentServer.accessToken;
  const serverId = store.getState().sessionModel.currentServer.serverId;
  const serverBaseUrl = store.getState().appModel.serverBaseUrl;
  const userId = currentService === 'jellyfin' ? store.getState().appModel.currentAccount.userId : null;
  const { libraryId } = store.getState().sessionModel.currentLibrary;
  return serviceTools[currentService]
    .addTracksToPlaylist({ accessToken, serverBaseUrl, playlistId, serverId, trackIds, userId })
    .then(() => {
      // refresh the playlist
      invalidateCacheKey(`allPlaylists-${libraryId}`);
      store.dispatch.appModel.incrementPlaylistEditCount(playlistId);
      getPlaylistDetails(libraryId, playlistId, { force: true });
      getPlaylistTracks(libraryId, playlistId, { force: true });
    })
    .catch((error) => {
      console.error(error);
    });
};

// ======================================================================
// REMOVE TRACK FROM PLAYLIST
// ======================================================================

export const removeTrackFromPlaylist = ({ playlistId, playlistItemId }) => {
  if (!isStoreReady()) return;
  const currentService = store.getState().appModel.currentService;
  const accessToken = store.getState().sessionModel.currentServer.accessToken;
  const serverBaseUrl = store.getState().appModel.serverBaseUrl;
  const { libraryId } = store.getState().sessionModel.currentLibrary;
  return serviceTools[currentService]
    .removeTrackFromPlaylist({ accessToken, serverBaseUrl, playlistId, playlistItemId })
    .then(() => {
      // refresh the playlist
      invalidateCacheKey(`allPlaylists-${libraryId}`);
      store.dispatch.appModel.incrementPlaylistEditCount(playlistId);
      getPlaylistDetails(libraryId, playlistId, { force: true });
      getPlaylistTracks(libraryId, playlistId, { force: true });
    })
    .catch((error) => {
      console.error(error);
    });
};

// ======================================================================
// REMOVE TRACKS FROM PLAYLIST
// ======================================================================

export const removeTracksFromPlaylist = ({ playlistId, playlistItemIds }) => {
  if (!isStoreReady()) return;
  const currentService = store.getState().appModel.currentService;
  const accessToken = store.getState().sessionModel.currentServer.accessToken;
  const serverBaseUrl = store.getState().appModel.serverBaseUrl;
  const { libraryId } = store.getState().sessionModel.currentLibrary;
  return serviceTools[currentService]
    .removeTracksFromPlaylist({ accessToken, serverBaseUrl, playlistId, playlistItemIds })
    .then(() => {
      // refresh the playlist
      invalidateCacheKey(`allPlaylists-${libraryId}`);
      store.dispatch.appModel.incrementPlaylistEditCount(playlistId);
      getPlaylistDetails(libraryId, playlistId, { force: true });
      getPlaylistTracks(libraryId, playlistId, { force: true });
    })
    .catch((error) => {
      console.error(error);
    });
};

// ======================================================================
// MOVE PLAYLIST ITEM
// ======================================================================

export const movePlaylistItem = ({ playlistId, playlistItemId, afterPlaylistItemId }) => {
  if (!isStoreReady()) return;
  const currentService = store.getState().appModel.currentService;
  const accessToken = store.getState().sessionModel.currentServer.accessToken;
  const serverBaseUrl = store.getState().appModel.serverBaseUrl;
  const { libraryId } = store.getState().sessionModel.currentLibrary;
  // Jellyfin's move endpoint needs a target index rather than an "after" id - pass through
  // the currently known playlist order so jellyTools can compute it without an extra request
  const orderedPlaylistItemIds = (store.getState().appModel.allPlaylistTracks[libraryId + '-' + playlistId] || []).map(
    (track) => track.playlistItemID
  );
  return serviceTools[currentService]
    .movePlaylistItem({
      accessToken,
      serverBaseUrl,
      playlistId,
      playlistItemId,
      afterPlaylistItemId,
      orderedPlaylistItemIds,
    })
    .then(async () => {
      // refresh the playlist
      await getPlaylistTracks(libraryId, playlistId, { force: true });
    })
    .catch((error) => {
      console.error(error);
      throw error;
    });
};

// ======================================================================
// GET SHARED MEDIA (i.e. playlists etc shared with you)
// ======================================================================

export const getSharedMedia = () => {
  if (!isStoreReady()) return;
  const accessToken = store.getState().sessionModel.currentServer.accessToken;
  const serverBaseUrl = store.getState().appModel.serverBaseUrl;
  return plexTools
    .getSharedMedia({ accessToken, serverBaseUrl })
    .then((response) => {
      console.log(response);
      return response;
    })
    .catch((error) => {
      console.error(error);
    });
};

// window.bridge.getSharedMedia()

// ======================================================================
// GET ALL COLLECTIONS
// ======================================================================

export const getAllCollections = ({ force = false } = {}) => {
  if (!isStoreReady()) return;
  const { libraryId } = store.getState().sessionModel.currentLibrary || {};
  if (!libraryId) return;
  const cacheKey = `allCollections-${libraryId}`;
  const runningFetch = getRunningFetch(cacheKey);
  if (runningFetch && !force) {
    return runningFetch;
  }
  const prevAllArtistCollections = store.getState().appModel.allArtistCollections;
  const prevAllAlbumCollections = store.getState().appModel.allAlbumCollections;
  if (!force && prevAllArtistCollections && prevAllAlbumCollections && isCacheFresh(cacheKey)) {
    return Promise.resolve();
  }
  if (force || refetchData || !prevAllArtistCollections || !prevAllAlbumCollections) {
    return runFetch(cacheKey, () => {
      console.log('%c--- bridge - getAllCollections ---', 'color:#f9743b;');
      const accessToken = store.getState().sessionModel.currentServer.accessToken;
      const currentService = store.getState().appModel.currentService;
      const serverBaseUrl = store.getState().appModel.serverBaseUrl;

      return serviceTools[currentService]
        .getAllCollections({
          accessToken,
          libraryId,
          serverBaseUrl,
        })
        .then((response) => {
          // console.log(response);
          // allArtistCollections
          // allAlbumCollections
          markCacheFresh(cacheKey);
          store.dispatch.appModel.setAppState(response);
        })
        .catch((error) => {
          console.error(error);
        });
    });
  }
};

// ======================================================================
// GET COLLECTION ITEMS
// ======================================================================

export const getCollectionItems = (libraryId, collectionId, typeKey, { force = false } = {}) => {
  if (!isStoreReady()) return;
  const runningKey = `getCollectionItems-${typeKey}-${libraryId}-${collectionId}`;
  const runningFetch = getRunningFetch(runningKey);
  if (runningFetch && !force) {
    return runningFetch;
  }
  const prevCollectionItems = store.getState().appModel[`all${typeKey}CollectionItems`][libraryId + '-' + collectionId];
  if (!force && prevCollectionItems && isCacheFresh(runningKey)) {
    return Promise.resolve();
  }
  if (force || refetchData || !prevCollectionItems) {
    return runFetch(runningKey, () => {
      console.log('%c--- bridge - getCollectionItems - ' + typeKey + ' ---', 'color:#f9743b;');
      const accessToken = store.getState().sessionModel.currentServer.accessToken;
      const currentService = store.getState().appModel.currentService;
      const serverBaseUrl = store.getState().appModel.serverBaseUrl;

      return serviceTools[currentService]
        .getCollectionItems({
          accessToken,
          collectionId,
          libraryId,
          serverBaseUrl,
          typeKey,
        })
        .then((response) => {
          // console.log(response);
          markCacheFresh(runningKey);
          store.dispatch.appModel[`store${typeKey}CollectionItems`]({
            libraryId,
            collectionId,
            collectionItems: response,
          });
        })
        .catch(async (error) => {
          console.error(error);
          if (error?.error?.status === 400 || error?.error?.status === 404) {
            // Wait for any in-flight parent collection list before recording a 404 entry
            const parentFetch = getRunningFetch(`allCollections-${libraryId}`);
            if (parentFetch) await parentFetch;
            store.dispatch.appModel[`store${typeKey}Collection404`]({ collectionId });
          }
        });
    });
  }
};

// ======================================================================
// CREATE COLLECTION
// ======================================================================

export const createCollection = ({ title, type, itemIds }) => {
  if (!isStoreReady()) return;
  const currentService = store.getState().appModel.currentService;
  const accessToken = store.getState().sessionModel.currentServer.accessToken;
  const serverId = store.getState().sessionModel.currentServer.serverId;
  const serverBaseUrl = store.getState().appModel.serverBaseUrl;
  const { libraryId } = store.getState().sessionModel.currentLibrary;
  return serviceTools[currentService]
    .createCollection({ accessToken, libraryId, serverId, serverBaseUrl, title, type, itemIds })
    .then(async () => {
      // refresh data
      clearSearchCache();
      await getAllCollections({ force: true });
    })
    .catch((error) => {
      console.error(error);
      throw error;
    });
};

// ======================================================================
// EDIT COLLECTION
// ======================================================================

export const editCollection = ({ collectionId, title, sortTitle }) => {
  if (!isStoreReady()) return;
  const currentService = store.getState().appModel.currentService;
  const accessToken = store.getState().sessionModel.currentServer.accessToken;
  const serverBaseUrl = store.getState().appModel.serverBaseUrl;
  return serviceTools[currentService]
    .editCollection({ accessToken, serverBaseUrl, collectionId, title, sortTitle })
    .then(async () => {
      // refresh data
      clearSearchCache();
      await getAllCollections({ force: true });
    })
    .catch((error) => {
      console.error(error);
      throw error;
    });
};

// ======================================================================
// DELETE COLLECTION
// ======================================================================

export const deleteCollection = ({ collectionId, type }) => {
  if (!isStoreReady()) return;
  const currentService = store.getState().appModel.currentService;
  const accessToken = store.getState().sessionModel.currentServer.accessToken;
  const serverBaseUrl = store.getState().appModel.serverBaseUrl;
  const { libraryId } = store.getState().sessionModel.currentLibrary;
  return serviceTools[currentService]
    .deleteCollection({ accessToken, serverBaseUrl, collectionId })
    .then(async () => {
      // refresh data
      clearSearchCache();
      invalidateCacheKey(`getCollectionItems-${type === 'artist' ? 'Artist' : 'Album'}-${libraryId}-${collectionId}`);
      await getAllCollections({ force: true });
      // navigate to the collections list page
      const collectionPath = type === 'artist' ? 'artist-collections' : 'album-collections';
      store.getState().appModel.history.push(`/libraries/${libraryId}/${collectionPath}`);
    })
    .catch((error) => {
      console.error(error);
      throw error;
    });
};

// ======================================================================
// ADD ITEMS TO COLLECTION
// ======================================================================

export const addItemsToCollection = ({ collectionId, libraryId, typeKey, itemIds }) => {
  if (!isStoreReady()) return;
  const currentService = store.getState().appModel.currentService;
  const accessToken = store.getState().sessionModel.currentServer.accessToken;
  const serverId = store.getState().sessionModel.currentServer.serverId;
  const serverBaseUrl = store.getState().appModel.serverBaseUrl;
  return serviceTools[currentService]
    .addItemsToCollection({ accessToken, serverBaseUrl, collectionId, serverId, itemIds })
    .then(() => {
      // refresh the collection
      getAllCollections({ force: true });
      getCollectionItems(libraryId, collectionId, typeKey, { force: true });
    })
    .catch((error) => {
      console.error(error);
    });
};

// ======================================================================
// REMOVE ITEM FROM COLLECTION
// ======================================================================

export const removeItemFromCollection = ({ collectionId, libraryId, typeKey, itemId }) => {
  if (!isStoreReady()) return;
  const currentService = store.getState().appModel.currentService;
  const accessToken = store.getState().sessionModel.currentServer.accessToken;
  const serverBaseUrl = store.getState().appModel.serverBaseUrl;
  return serviceTools[currentService]
    .removeItemFromCollection({ accessToken, serverBaseUrl, collectionId, itemId })
    .then(() => {
      // refresh the collection
      getAllCollections({ force: true });
      getCollectionItems(libraryId, collectionId, typeKey, { force: true });
    })
    .catch((error) => {
      console.error(error);
    });
};

// ======================================================================
// GET ALL TAGS
// ======================================================================

export const getAllTags = (typeKey, { force = false } = {}) => {
  const currentService = store.getState().appModel.currentService;
  if (currentService === 'plex') {
    return getAllPlexTags(typeKey, { force });
  } else if (currentService === 'jellyfin') {
    return getAllJellyfinTags({ force });
  }
};

const getAllPlexTags = (typeKey, { force = false } = {}) => {
  if (!isStoreReady()) return;
  const { libraryId } = store.getState().sessionModel.currentLibrary || {};
  if (!libraryId) return;
  const cacheKey = `allTags-${libraryId}-${typeKey}`;
  const runningFetch = getRunningFetch(cacheKey);
  if (runningFetch && !force) {
    return runningFetch;
  }
  const prevAllTags = store.getState().appModel[`all${typeKey}`];
  if (!force && prevAllTags && isCacheFresh(cacheKey)) {
    return Promise.resolve();
  }
  if (force || refetchData || !prevAllTags) {
    return runFetch(cacheKey, () => {
      console.log('%c--- bridge - getAllTags - ' + typeKey + ' ---', 'color:#f9743b;');
      const accessToken = store.getState().sessionModel.currentServer.accessToken;
      const serverBaseUrl = store.getState().appModel.serverBaseUrl;

      return plexTools
        .getAllTags({
          accessToken,
          libraryId,
          serverBaseUrl,
          typeKey,
        })
        .then((response) => {
          // console.log(response);
          markCacheFresh(cacheKey);
          store.dispatch.appModel.setAppState({ [`all${typeKey}`]: response });
        })
        .catch((error) => {
          console.error(error);
        });
    });
  }
};

const getAllJellyfinTags = ({ force = false } = {}) => {
  if (!isStoreReady()) return;
  const { libraryId } = store.getState().sessionModel.currentLibrary || {};
  if (!libraryId) return;
  const cacheKey = `allJellyfinTags-${libraryId}`;
  const runningFetch = getRunningFetch(cacheKey);
  if (runningFetch && !force) {
    return runningFetch;
  }
  const prevAllArtistGenres = store.getState().appModel.allArtistGenres;
  const prevAllAlbumGenres = store.getState().appModel.allAlbumGenres;
  const prevAllArtistTags = store.getState().appModel.allArtistTags;
  const prevAllAlbumTags = store.getState().appModel.allAlbumTags;
  const hasAll = Boolean(prevAllArtistGenres && prevAllAlbumGenres && prevAllArtistTags && prevAllAlbumTags);
  if (!force && hasAll && isCacheFresh(cacheKey)) {
    return Promise.resolve();
  }
  if (force || refetchData || !hasAll) {
    return runFetch(cacheKey, () => {
      console.log('%c--- bridge - getAllJellyfinTags ---', 'color:#f9743b;');
      const accessToken = store.getState().sessionModel.currentServer.accessToken;
      const serverBaseUrl = store.getState().appModel.serverBaseUrl;
      const userId = store.getState().appModel.currentAccount.userId;

      return loadJellyTools()
        .then((jelly) =>
          jelly.getAllTags({
            accessToken,
            libraryId,
            serverBaseUrl,
            userId,
          })
        )
        .then((response) => {
          markCacheFresh(cacheKey);
          store.dispatch.appModel.setAppState(response);
        })
        .catch((error) => {
          console.error(error);
        });
    });
  }
};

// ======================================================================
// GET TAG ITEMS
// ======================================================================

export const getTagItems = (libraryId, tagId, typeKey, { force = false } = {}) => {
  if (!isStoreReady()) return;
  const currentService = store.getState().appModel.currentService;
  const runningKey = `getTagItems-${typeKey}-${libraryId}-${tagId}`;
  const runningFetch = getRunningFetch(runningKey);
  if (runningFetch && !force) {
    return runningFetch;
  }
  const prevTagItems = store.getState().appModel[`all${typeKey}`][libraryId + '-' + tagId];
  if (!force && prevTagItems && isCacheFresh(runningKey)) {
    return Promise.resolve();
  }
  if (force || refetchData || !prevTagItems) {
    return runFetch(runningKey, () => {
      console.log('%c--- bridge - getTagItems ---', 'color:#f9743b;');
      const accessToken = store.getState().sessionModel.currentServer.accessToken;
      const serverBaseUrl = store.getState().appModel.serverBaseUrl;
      const parentFetchKey =
        currentService === 'plex'
          ? `allTags-${libraryId}-${typeKey.replace('Item', '')}`
          : `allJellyfinTags-${libraryId}`;

      return serviceTools[currentService]
        .getTagItems({
          accessToken,
          libraryId,
          serverBaseUrl,
          tagId,
          typeKey,
        })
        .then(async (response) => {
          if (response?.length > 0) {
            markCacheFresh(runningKey);
            store.dispatch.appModel[`store${typeKey}`]({ libraryId, tagId, tagItems: response });
          } else {
            const parentFetch = getRunningFetch(parentFetchKey);
            if (parentFetch) await parentFetch;
            store.dispatch.appModel[`store${typeKey}404`]({ tagId });
          }
        })
        .catch(async (error) => {
          console.error(error);
          if (error?.error?.status === 400 || error?.error?.status === 404) {
            const parentFetch = getRunningFetch(parentFetchKey);
            if (parentFetch) await parentFetch;
            store.dispatch.appModel[`store${typeKey}404`]({ tagId });
          }
        });
    });
  }
};

// ======================================================================
// SEARCH
// ======================================================================

let searchCounter = 0;

export const searchLibrary = (query) => {
  if (!isStoreReady()) return;
  searchCounter += 1;
  searchLibrary2(query, searchCounter);
};

export const searchLibraryResults = async (query) => {
  if (!isStoreReady()) return [];
  const state = store.getState();
  const accessToken = state.sessionModel.currentServer?.accessToken;
  const currentService = state.appModel.currentService;
  const serverBaseUrl = state.appModel.serverBaseUrl;
  const userId = currentService === 'jellyfin' ? state.appModel.currentAccount?.userId : null;
  const libraryId = state.sessionModel.currentLibrary?.libraryId;

  if (!accessToken || !currentService || !serverBaseUrl || !libraryId) return [];

  const normalizedQuery = String(query || '')
    .trim()
    .toLowerCase();
  if (!normalizedQuery) return [];

  const cacheKey = `${libraryId}|${normalizedQuery}`;
  const cached = searchCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < libraryCacheFreshMs) {
    searchCache.delete(cacheKey);
    searchCache.set(cacheKey, cached);
    return cached.results || [];
  }

  const response = await serviceTools[currentService].searchLibrary({
    accessToken,
    libraryId,
    query,
    serverBaseUrl,
    userId,
  });

  if (searchCache.has(cacheKey)) {
    searchCache.delete(cacheKey);
  } else if (searchCache.size >= searchCacheMaxEntries) {
    const oldestKey = searchCache.keys().next().value;
    if (oldestKey !== undefined) searchCache.delete(oldestKey);
  }
  searchCache.set(cacheKey, { results: response, fetchedAt: Date.now() });
  return response || [];
};

const searchLibrary2 = (query, currentSearchCounter) => {
  const accessToken = store.getState().sessionModel.currentServer.accessToken;
  const currentService = store.getState().appModel.currentService;
  const serverBaseUrl = store.getState().appModel.serverBaseUrl;
  const userId = currentService === 'jellyfin' ? store.getState().appModel.currentAccount.userId : null;
  const { libraryId } = store.getState().sessionModel.currentLibrary;

  const normalizedQuery = String(query || '')
    .trim()
    .toLowerCase();
  const cacheKey = `${libraryId}|${normalizedQuery}`;
  const cached = searchCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < libraryCacheFreshMs) {
    // Promote LRU entry
    searchCache.delete(cacheKey);
    searchCache.set(cacheKey, cached);
    const searchResultCounter = store.getState().appModel.searchResultCounter;
    if (currentSearchCounter > searchResultCounter) {
      store.dispatch.appModel.setAppState({
        searchResults: cached.results,
        searchResultCounter: currentSearchCounter,
      });
    }
    return;
  }

  serviceTools[currentService]
    .searchLibrary({
      accessToken,
      libraryId,
      query,
      serverBaseUrl,
      userId,
    })
    .then((response) => {
      // console.log(response);
      if (searchCache.has(cacheKey)) {
        searchCache.delete(cacheKey);
      } else if (searchCache.size >= searchCacheMaxEntries) {
        const oldestKey = searchCache.keys().next().value;
        if (oldestKey !== undefined) searchCache.delete(oldestKey);
      }
      searchCache.set(cacheKey, { results: response, fetchedAt: Date.now() });

      const searchResultCounter = store.getState().appModel.searchResultCounter;
      if (currentSearchCounter > searchResultCounter) {
        store.dispatch.appModel.setAppState({
          searchResults: response,
          searchResultCounter: currentSearchCounter,
        });
      }
    })
    .catch((error) => {
      console.error(error);
    });
};

// ======================================================================
// TOGGLE FAVOURITE
// ======================================================================

export const toggleFavourite = (type, itemId, isFavourite) => {
  if (!isStoreReady()) return;
  const accessToken = store.getState().sessionModel.currentServer.accessToken;
  const serverBaseUrl = store.getState().appModel.serverBaseUrl;
  const userId = store.getState().appModel.currentAccount.userId;

  loadJellyTools()
    .then((jelly) =>
      jelly.toggleFavourite({
        accessToken,
        isFavourite,
        itemId,
        serverBaseUrl,
        userId,
      })
    )
    .then(() => {
      if (type === 'artist' || type === 'artists') {
        store.dispatch.appModel.setArtistRating({ ratingKey: itemId, isFavourite });
      } else if (type === 'album' || type === 'albums') {
        store.dispatch.appModel.setAlbumRating({ ratingKey: itemId, isFavourite });
      } else if (type === 'track' || type === 'tracks') {
        store.dispatch.appModel.setTrackRating({ ratingKey: itemId, isFavourite });
      } else if (type === 'playlist' || type === 'playlists') {
        store.dispatch.appModel.setPlaylistRating({ ratingKey: itemId, isFavourite });
      } else if (type === 'collection' || type === 'collections') {
        store.dispatch.appModel.setCollectionRating({ ratingKey: itemId, isFavourite });
      }
    })
    .catch((error) => {
      console.error(error);
    });
};

// ======================================================================
// SET STAR RATING
// ======================================================================

export const setStarRating = (type, ratingKey, rating) => {
  if (!isStoreReady()) return;
  const accessToken = store.getState().sessionModel.currentServer.accessToken;
  const serverBaseUrl = store.getState().appModel.serverBaseUrl;
  const sessionId = store.getState().sessionModel.sessionId;
  plexTools
    .setStarRating({
      accessToken,
      rating,
      ratingKey,
      serverBaseUrl,
      sessionId,
    })
    .then(() => {
      if (type === 'artist' || type === 'artists') {
        store.dispatch.appModel.setArtistRating({ ratingKey, rating });
      } else if (type === 'album' || type === 'albums') {
        store.dispatch.appModel.setAlbumRating({ ratingKey, rating });
      } else if (type === 'track' || type === 'tracks') {
        store.dispatch.appModel.setTrackRating({ ratingKey, rating });
      } else if (type === 'playlist' || type === 'playlists') {
        store.dispatch.appModel.setPlaylistRating({ ratingKey, rating });
      } else if (type === 'collection' || type === 'collections') {
        store.dispatch.appModel.setCollectionRating({ ratingKey, rating });
      }
    })
    .catch((error) => {
      console.error(error);
    });
};

// ======================================================================
// LOG PLAYBACK STATUS
// ======================================================================

export const logPlaybackPlay = (currentTrack, currentTime = 0) => {
  const currentService = store.getState().appModel.currentService;
  const state = currentService === 'jellyfin' ? 'start' : 'playing';
  logPlaybackStatus(currentTrack, state, currentTime);
};

export const logPlaybackProgress = (currentTrack, currentTime) => {
  logPlaybackStatus(currentTrack, 'playing', currentTime);
};

export const logPlaybackPause = (currentTrack, currentTime) => {
  logPlaybackStatus(currentTrack, 'paused', currentTime);
};

export const logPlaybackStop = (currentTrack) => {
  const { duration } = currentTrack || {};
  logPlaybackStatus(currentTrack, 'stopped', duration);
};

export const logPlaybackStatus = (currentTrack, state, currentTime) => {
  const optionLogPlaybackToServer = store.getState().sessionModel.optionLogPlaybackToServer;
  if (optionLogPlaybackToServer) {
    const currentServer = store.getState().sessionModel.currentServer;
    const currentService = store.getState().appModel.currentService;
    const serverBaseUrl = store.getState().appModel.serverBaseUrl;
    const tools = serviceTools[currentService];
    if (!currentServer?.accessToken || !serverBaseUrl || !tools?.logPlaybackStatus) return;
    const accessToken = currentServer.accessToken;
    const sessionId = store.getState().sessionModel.sessionId;
    const userId = currentService === 'jellyfin' ? store.getState().appModel.currentAccount?.userId : null;
    const { trackId, trackKey, duration } = currentTrack || {};

    tools
      .logPlaybackStatus({
        accessToken,
        currentTime,
        duration,
        itemId: trackId,
        serverBaseUrl,
        sessionId,
        state,
        trackId: trackKey,
        type: 'music',
        userId,
      })
      .catch(() => {
        // Ignore playback logging errors
      });
  }
};

export const logPlaybackQuit = (currentTrack, currentTime) => {
  const optionLogPlaybackToServer = store.getState().sessionModel.optionLogPlaybackToServer;
  if (optionLogPlaybackToServer) {
    const currentServer = store.getState().sessionModel.currentServer;
    const currentService = store.getState().appModel.currentService;
    const serverBaseUrl = store.getState().appModel.serverBaseUrl;
    const tools = serviceTools[currentService];
    if (!currentServer?.accessToken || !serverBaseUrl || !tools?.logPlaybackQuit) return;
    const accessToken = currentServer.accessToken;
    const sessionId = store.getState().sessionModel.sessionId;
    const userId = currentService === 'jellyfin' ? store.getState().appModel.currentAccount?.userId : null;
    const { trackId, trackKey, duration } = currentTrack || {};

    tools.logPlaybackQuit({
      accessToken,
      currentTime,
      duration,
      itemId: trackId,
      serverBaseUrl,
      sessionId,
      state: 'stopped',
      trackId: trackKey,
      type: 'music',
      userId,
    });
  }
};

// ======================================================================
// HELPER - CHECK IF STORE IS READY
// ======================================================================

// Used during development to guard against a Vite HMR timing issue where bridge functions can fire
// before the store has been rehydrated from localStorage. In production this never occurs, so we skip the check.
const isStoreReady = () => {
  if (import.meta.env.PROD) return true;
  const { sessionModel } = store.getState();
  return Boolean(sessionModel.currentServer) && Boolean(sessionModel.currentLibrary);
};

// ======================================================================
// HELPER - PER-ENTITY IN-FLIGHT REQUEST GUARD
// ======================================================================

// Tracks in-flight fetches keyed by a caller-provided string (e.g. `getAlbumTracks-${libraryId}-${albumId}`).
// Stores the actual Promise, not just a boolean, so a concurrent `await` on the same key genuinely
// waits for real data instead of resolving instantly while the original fetch is still pending.
//
// [NOTE] callers using this guard must swallow their own fetch errors rather than rethrowing - the
// promise is shared with every concurrent caller (including fire-and-forget ones), so this should
// always resolve, never reject.
const runningRequests = new Map();

const getRunningFetch = (key) => runningRequests.get(key);

const runFetch = (key, startFetch) => {
  // Deferred via Promise.resolve().then() so a synchronous throw in startFetch rejects instead of
  // throwing outright; the .catch() then guarantees this never rejects, per the note above.
  const promise = Promise.resolve()
    .then(startFetch)
    .catch((error) => {
      console.error(error);
    })
    .finally(() => {
      runningRequests.delete(key);
    });
  runningRequests.set(key, promise);
  return promise;
};

// ======================================================================
// DEBUGGING - BROWSER CONSOLE ACCESS
// ======================================================================

if (import.meta.env.VITE_ENV === 'local') {
  window.bridge = {
    abortAllRequests,
    addItemsToCollection,
    addTracksToPlaylist,
    createCollection,
    createPlaylist,
    deleteCollection,
    deletePlaylist,
    editCollection,
    editPlaylist,
    getAlbumArtistDetails,
    getAlbumDetails,
    getAlbumTracks,
    getAllAlbumArtists,
    getAllAlbums,
    getRecentAlbums,
    getRandomAlbums,
    getAllArtistAlbums,
    getAllArtistAppearanceAlbums,
    getAllArtistRelatedAlbums,
    getAllArtists,
    getAllArtistTracks,
    getAllCollections,
    getAllLibraries,
    getAllPlaylists,
    getAllServers,
    getAllTags,
    getAllUsers,
    getArtistDetails,
    getCollectionItems,
    getFolderItems,
    getPlaylistDetails,
    getPlaylistTracks,
    getSharedMedia,
    getTagItems,
    getUserInfo,
    init,
    jellyLogin,
    logout,
    logPlaybackPause,
    logPlaybackPlay,
    logPlaybackProgress,
    logPlaybackQuit,
    logPlaybackStatus,
    logPlaybackStop,
    movePlaylistItem,
    plexLogin,
    removeTrackFromPlaylist,
    removeTracksFromPlaylist,
    searchLibrary,
    searchLibraryResults,
    setStarRating,
    switchUser,
    toggleFavourite,
  };
}
