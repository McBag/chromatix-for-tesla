// ======================================================================
// IMPORTS
// ======================================================================

import axios from 'js/services/http';

import config from 'js/_config/config';
import { dlog } from 'js/debug/audioDebug';
import { findCachedAlbum, getEnvironment, getLocalStorage, raceStaggered, setLocalStorage } from 'js/utils';
import { getAppBaseUrl } from 'js/utils/basePath';
import { clearAuthStorage, getPlexClientId, readAuthValue, saveAuthToken } from 'js/services/authStorage';
import { clearLastConnection, getLastConnection, saveLastConnection } from 'js/services/plexConnectionCache';
import * as plexTranspose from 'js/services/plexTranspose';

// ======================================================================
// OPTIONS
// ======================================================================

const envData = getEnvironment();

// Stable per install, stored durably (existing installs keep 'chromatix.app').
const getClientId = () => getPlexClientId();
const clientIcon = 'https://chromatix.app/icon/icon-512.png';

const storagePinKey = config.storagePinKey;
const storageServiceKey = config.storageServiceKey;
const storageTokenKey = config.storageTokenKey;

// Come back to /debug/ after Plex login when served from there.
const requestTimeout = 20000;
const pinPollIntervalMs = 2500;

const redirectPath = getAppBaseUrl();
const redirectQuery = 'plex-login';
const redirectUrl = `${redirectPath}?${redirectQuery}=true`;

const artistExcludeFields = 'art,guid,lastRatedAt,parentRatingKey,parentTitle,skipCount,summary,updatedAt,viewCount';
const albumExcludeFields =
  'art,guid,lastRatedAt,loudnessAnalysisVersion,musicAnalysisVersion,parentGuid,parentKey,parentThumb,skipCount,studio,summary,updatedAt,viewCount';
const artistAndAlbumExcludeFields =
  'art,guid,lastRatedAt,librarySectionTitle,librarySectionID,librarySectionKey,loudnessAnalysisVersion,musicAnalysisVersion,parentGuid,parentKey,parentThumb,rating,skipCount,studio,summary,updatedAt,viewCount';
const playlistExcludeFields = 'guid,lastRatedAt,summary,updatedAt,viewCount';
const trackExcludeFields =
  'art,grandparentArt,grandparentThumb,guid,librarySectionTitle,librarySectionID,librarySectionKey,musicAnalysisVersion,parentStudio,parentThumb,summary,updatedAt';
const searchExcludeFields = 'summary';

const excludeElements = 'Collection,Director,Image,UltraBlurColors';
const artistRelatedExcludeElements = 'Country,Director,Guid,Image,Location,Mood,Similar,Style,UltraBlurColors';

// ======================================================================
// ENDPOINTS
// ======================================================================

const endpointConfig = {
  auth: {
    login: () => 'https://plex.tv/api/v2/pins',
    pinStatus: (pinId) => `https://plex.tv/api/v2/pins/${pinId}`,
  },
  user: {
    getAllUsers: () => 'https://plex.tv/api/v2/home/users',
    switchUser: (uuid) => `https://plex.tv/api/v2/home/users/${uuid}/switch`,
    getUserInfo: () => 'https://plex.tv/api/v2/user',
  },
  server: {
    getAllServers: () => 'https://plex.tv/api/v2/resources',
  },
  library: {
    getAllLibraries: (serverBaseUrl) => `${serverBaseUrl}/library/sections`,
  },
  search: {
    searchLibrary: (serverBaseUrl) => `${serverBaseUrl}/hubs/search`,
  },
  artist: {
    getAllArtists: (serverBaseUrl, libraryId) => `${serverBaseUrl}/library/sections/${libraryId}/all`,
    getArtistDetails: (serverBaseUrl, artistId) => `${serverBaseUrl}/library/metadata/${artistId}`,
    getAllArtistAlbums: (serverBaseUrl, artistId) => `${serverBaseUrl}/library/metadata/${artistId}/children`,
    // getAllArtistRelatedAlbums: (serverBaseUrl, artistId) => `${serverBaseUrl}/library/metadata/${artistId}/related`,
    getAllArtistTracks: (serverBaseUrl, libraryId) => `${serverBaseUrl}/library/sections/${libraryId}/all`,
    getAllArtistAppearanceTracks: (serverBaseUrl, libraryId) => `${serverBaseUrl}/library/sections/${libraryId}/all`,
  },
  album: {
    getAllAlbums: (serverBaseUrl, libraryId) => `${serverBaseUrl}/library/sections/${libraryId}/all`,
    getAlbumDetails: (serverBaseUrl, albumId) => `${serverBaseUrl}/library/metadata/${albumId}`,
    getAlbumTracks: (serverBaseUrl, albumId) => `${serverBaseUrl}/library/metadata/${albumId}/children`,
  },
  folder: {
    getFolderItems: (serverBaseUrl, libraryId) => `${serverBaseUrl}/library/sections/${libraryId}/folder`,
  },
  playlist: {
    getAllPlaylists: (serverBaseUrl) => `${serverBaseUrl}/playlists`,
    getPlaylistDetails: (serverBaseUrl, playlistId) => `${serverBaseUrl}/playlists/${playlistId}`,
    getPlaylistTracks: (serverBaseUrl, playlistId) => `${serverBaseUrl}/playlists/${playlistId}/items`,
    createPlaylist: (serverBaseUrl) => `${serverBaseUrl}/playlists`,
    editPlaylist: (serverBaseUrl, playlistId) => `${serverBaseUrl}/playlists/${playlistId}`,
    deletePlaylist: (serverBaseUrl, playlistId) => `${serverBaseUrl}/playlists/${playlistId}`,
    addTracksToPlaylist: (serverBaseUrl, playlistId) => `${serverBaseUrl}/playlists/${playlistId}/items`,
    removeTrackFromPlaylist: (serverBaseUrl, playlistId, playlistItemId) =>
      `${serverBaseUrl}/playlists/${playlistId}/items/${playlistItemId}`,
    movePlaylistItem: (serverBaseUrl, playlistId, playlistItemId) =>
      `${serverBaseUrl}/playlists/${playlistId}/items/${playlistItemId}/move`,
  },
  shared: {
    getSharedMedia: (serverBaseUrl) => `${serverBaseUrl}/library/shared/all`,
  },
  collection: {
    getAllCollections: (serverBaseUrl, libraryId) => `${serverBaseUrl}/library/sections/${libraryId}/collections`,
    getCollectionItems: (serverBaseUrl, collectionId) =>
      `${serverBaseUrl}/library/collections/${collectionId}/children`,
    createCollection: (serverBaseUrl) => `${serverBaseUrl}/library/collections`,
    editCollection: (serverBaseUrl, collectionId) => `${serverBaseUrl}/library/collections/${collectionId}`,
    deleteCollection: (serverBaseUrl, collectionId) => `${serverBaseUrl}/library/collections/${collectionId}`,
    addItemsToCollection: (serverBaseUrl, collectionId) => `${serverBaseUrl}/library/collections/${collectionId}/items`,
    removeItemFromCollection: (serverBaseUrl, collectionId, itemId) =>
      `${serverBaseUrl}/library/collections/${collectionId}/items/${itemId}`,
  },
  tags: {
    getAllArtistGenres: (serverBaseUrl, libraryId) => `${serverBaseUrl}/library/sections/${libraryId}/genre`,
    getAllArtistMoods: (serverBaseUrl, libraryId) => `${serverBaseUrl}/library/sections/${libraryId}/mood`,
    getAllArtistStyles: (serverBaseUrl, libraryId) => `${serverBaseUrl}/library/sections/${libraryId}/style`,

    getAllAlbumGenres: (serverBaseUrl, libraryId) => `${serverBaseUrl}/library/sections/${libraryId}/genre`,
    getAllAlbumMoods: (serverBaseUrl, libraryId) => `${serverBaseUrl}/library/sections/${libraryId}/mood`,
    getAllAlbumStyles: (serverBaseUrl, libraryId) => `${serverBaseUrl}/library/sections/${libraryId}/style`,

    getArtistGenreItems: (serverBaseUrl, libraryId) => `${serverBaseUrl}/library/sections/${libraryId}/all`,
    getArtistMoodItems: (serverBaseUrl, libraryId) => `${serverBaseUrl}/library/sections/${libraryId}/all`,
    getArtistStyleItems: (serverBaseUrl, libraryId) => `${serverBaseUrl}/library/sections/${libraryId}/all`,

    getAlbumGenreItems: (serverBaseUrl, libraryId) => `${serverBaseUrl}/library/sections/${libraryId}/all`,
    getAlbumMoodItems: (serverBaseUrl, libraryId) => `${serverBaseUrl}/library/sections/${libraryId}/all`,
    getAlbumStyleItems: (serverBaseUrl, libraryId) => `${serverBaseUrl}/library/sections/${libraryId}/all`,
  },
  rating: {
    setStarRating: (serverBaseUrl) => `${serverBaseUrl}/:/rate`,
  },
  status: {
    logPlaybackStatus: (serverBaseUrl) => `${serverBaseUrl}/:/timeline`,
  },
};

// ======================================================================
// HELPER FUNCTIONS
// ======================================================================

// STANDARD HEADERS FOR MOST REQUESTS

const getRequestHeaders = (accessToken) => {
  const headers = {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'X-Plex-Token': accessToken,
    'X-Plex-Client-Identifier': getClientId(),
  };

  // // [TODO]
  // if (restrictionProfileId) {
  //   headers['X-Plex-Restriction-Profile'] = restrictionProfileId;
  // }

  return headers;
};

const getPlaybackHeaders = (accessToken, sessionId) => {
  const headers = {
    'Content-Type': 'application/json',
    'X-Plex-Token': accessToken,
    'X-Plex-Client-Identifier': getClientId(),
    'X-Plex-Session-Identifier': sessionId,
    'X-Plex-Product': envData.appName,
    'X-Plex-Device-Name': envData.deviceName,
    'X-Plex-Platform': envData.appPlatformName,
    'X-Plex-Device-Icon': clientIcon,
  };

  // // [TODO]
  // if (restrictionProfileId) {
  //   headers['X-Plex-Restriction-Profile'] = restrictionProfileId;
  // }

  return headers;
};

// ======================================================================
// ABORT HANDLING
// ======================================================================

let abortControllers = [];

const APPEARANCE_TRACKS_TTL_MS = 60000;
const APPEARANCE_TRACKS_MAX_ENTRIES = 20;
const appearanceTracksCache = new Map();
const appearanceTracksInFlight = new Map();

export const clearArtistAppearanceTrackCache = () => {
  appearanceTracksCache.clear();
  appearanceTracksInFlight.clear();
};

export const abortAllRequests = () => {
  appearanceTracksInFlight.clear();
  if (abortControllers.length > 0) {
    console.log('%c### plexTools - abortAllRequests ###', 'color:#f00;');
    abortControllers.forEach((controller) => {
      controller.abort();
    });
    abortControllers = [];
  }
};

// ======================================================================
// LOGIN
// ======================================================================

export const login = () => {
  return new Promise((resolve, reject) => {
    try {
      const endpoint = endpointConfig.auth.login();
      axios
        .post(
          endpoint,
          { strong: true },
          {
            headers: {
              Accept: 'application/json',
              'Content-Type': 'application/json',
              'X-Plex-Product': envData.appName,
              'X-Plex-Client-Identifier': getClientId(),
              'X-Plex-Device-Icon': clientIcon, // [NOTE] this doesn't seem to work
            },
          }
        )
        .then((response) => {
          const pinData = response.data;
          const pinId = pinData.id;
          const pinCode = pinData.code;

          // store the pinId in the local storage
          setLocalStorage(storagePinKey, pinId);

          // redirect to the Plex login page
          const authAppUrl = `https://app.plex.tv/auth#?clientID=${getClientId()}&code=${pinCode}&context%5Bdevice%5D%5Bproduct%5D=${encodeURIComponent(
            envData.appName
          )}&forwardUrl=${encodeURIComponent(redirectUrl)}`;
          window.location.href = authAppUrl;

          // this isn't really necessary, as the user will be redirected to the Plex login page
          resolve();
        })
        .catch((error) => {
          reject({
            code: 'plex.login.1',
            message: 'Failed to generate PIN',
            error: error,
          });
        });
    } catch (error) {
      reject({
        code: 'plex.login.2',
        message: 'Failed to generate PIN',
        error: error,
      });
    }
  });
};

// ======================================================================
// LOGOUT
// ======================================================================

export const logout = () => {
  // Remove every copy (localStorage, cookie, IndexedDB) so a backup cannot log back in.
  clearArtistAppearanceTrackCache();
  clearAuthStorage('logout');
  clearLastConnection();
};

// ======================================================================
// LOGIN WITH CODE (plex.tv/link)
// ======================================================================

const plexAuthHeaders = () => ({
  Accept: 'application/json',
  'Content-Type': 'application/json',
  'X-Plex-Product': envData.appName || 'Chromatix',
  'X-Plex-Client-Identifier': getClientId(),
  'X-Plex-Device-Name': envData.deviceName,
  'X-Plex-Platform': envData.appPlatformName,
});

/** Create a short 4-character PIN that the user enters at plex.tv/link (valid ~15 min). */
export const createLinkPin = () => {
  return axios
    .post(endpointConfig.auth.login(), { strong: false }, { headers: plexAuthHeaders(), timeout: requestTimeout })
    .then((response) => {
      const { id, code, expiresIn } = response.data || {};
      if (!id || !code) throw new Error('Plex did not return a PIN');
      setLocalStorage(storagePinKey, id);
      dlog(`AUTH link pin created expiresIn=${expiresIn ?? '?'}s`);
      return { id, code: String(code).toUpperCase(), expiresIn: Number(expiresIn) || 900 };
    });
};

/** One poll of a link PIN. Resolves with the token once the user authorised it, else null. */
export const pollLinkPin = (pinId) => {
  return axios
    .get(endpointConfig.auth.pinStatus(pinId), { headers: plexAuthHeaders(), timeout: requestTimeout })
    .then((response) => {
      const data = response.data || {};
      if (data.authToken) {
        saveAuthToken(data.authToken, 'plex');
        window.localStorage.removeItem(storagePinKey);
        dlog('AUTH link pin authorised -> token saved');
        return data.authToken;
      }
      if (typeof data.expiresIn === 'number' && data.expiresIn <= 0) {
        const expired = new Error('PIN expired');
        expired.pinExpired = true;
        throw expired;
      }
      return null;
    })
    .catch((error) => {
      const status = error?.response?.status;
      // Unknown / expired PIN ids answer 404.
      if (status === 404) {
        const expired = new Error('PIN expired');
        expired.pinExpired = true;
        throw expired;
      }
      throw error;
    });
};

export const linkPinPollIntervalMs = pinPollIntervalMs;

// ======================================================================
// LOGIN WITH EMAIL / PASSWORD
// ======================================================================

/**
 * Sign in with a Plex account. Rejects with `twoFactorRequired: true` when Plex asks
 * for the 2FA verification code (error 1029), and `invalidCredentials: true` for a
 * wrong e-mail/password (1001). The password is never stored.
 */
export const signInWithPassword = ({
  login,
  password,
  verificationCode = /** @type {string | undefined} */ (undefined),
}) => {
  const body = { login, password, rememberMe: true };
  if (verificationCode) body.verificationCode = verificationCode;
  return axios
    .post('https://plex.tv/api/v2/users/signin', body, { headers: plexAuthHeaders(), timeout: requestTimeout })
    .then((response) => {
      const token = response.data?.authToken || response.data?.authenticationToken;
      if (!token) throw new Error('Plex did not return a token');
      saveAuthToken(token, 'plex');
      dlog('AUTH password sign-in ok -> token saved');
      return token;
    })
    .catch((error) => {
      const errors = error?.response?.data?.errors;
      const code = Array.isArray(errors) ? errors[0]?.code : undefined;
      const message = Array.isArray(errors) ? errors[0]?.message || '' : '';
      if (code === 1029 || /verification code/i.test(message)) {
        error.twoFactorRequired = true;
        dlog('AUTH password sign-in needs 2FA code');
      } else if (error?.response?.status === 401 || code === 1001) {
        error.invalidCredentials = true;
        dlog(`AUTH password sign-in rejected status=${error?.response?.status} code=${code ?? '-'}`);
      } else {
        dlog(`AUTH password sign-in failed status=${error?.response?.status ?? error?.code ?? '-'}`);
      }
      throw error;
    });
};

/**
 * Check the stored token against plex.tv. Resolves 'valid' | 'invalid' | 'unknown'.
 * Only a 401/403 from plex.tv counts as invalid; network errors, timeouts and 5xx are unknown.
 */
export const verifyToken = () => {
  const accessToken = readAuthValue(storageTokenKey);
  if (!accessToken) return Promise.resolve('invalid');
  return axios
    .get(endpointConfig.user.getUserInfo(), {
      headers: { ...plexAuthHeaders(), 'X-Plex-Token': accessToken },
      timeout: requestTimeout,
    })
    .then(() => 'valid')
    .catch((error) => {
      const status = error?.response?.status;
      return status === 401 || status === 403 ? 'invalid' : 'unknown';
    });
};

// ======================================================================
// CHECK AUTH PIN STATUS
// ======================================================================

export const checkPinStatus = () => {
  return new Promise((resolve, reject) => {
    const urlParams = new URLSearchParams(window.location.search);
    const isPlexLoginRedirect = urlParams.get(redirectQuery);
    // if the URL contains our redirect query param, we need to check the PIN status
    if (isPlexLoginRedirect) {
      window.history.replaceState({}, document.title, window.location.pathname);
      const pinId = getLocalStorage(storagePinKey);
      if (pinId) {
        checkPinStatus2(pinId).then(resolve).catch(reject);
      } else {
        reject({
          code: 'plex.checkPinStatus.1',
          message: 'No pin ID found',
          error: null,
        });
      }
    } else {
      resolve();
    }
  });
};

const checkPinStatus2 = (pinId, retryCount = 0) => {
  return new Promise((resolve, reject) => {
    try {
      const endpoint = endpointConfig.auth.pinStatus(pinId);
      const maxRetries = 5;
      axios
        .get(endpoint, {
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'X-Plex-Client-Identifier': getClientId(),
          },
        })
        .then((response) => {
          const pinStatusData = response.data;

          // if valid, store the authToken in the local storage
          if (pinStatusData.authToken) {
            saveAuthToken(pinStatusData.authToken, 'plex');
            window.localStorage.removeItem(storagePinKey);
            resolve();
          }
          // if the PIN is not yet authorized, check again in a second
          else {
            // limit number of retries
            if (retryCount < maxRetries) {
              setTimeout(() => checkPinStatus2(pinId, retryCount + 1), 1000);
            } else {
              reject({
                code: 'plex.checkPinStatus2.1',
                message: 'Failed to authorize PIN after ' + maxRetries + ' attempts',
                error: null,
              });
            }
          }
        })
        .catch((error) => {
          reject({
            code: 'plex.checkPinStatus2.2',
            message: 'Failed to check PIN status',
            error: error,
          });
        });
    } catch (error) {
      reject({
        code: 'plex.checkPinStatus2.3',
        message: 'Failed to check PIN status',
        error: error,
      });
    }
  });
};

// ======================================================================
// GET USER INFO
// ======================================================================

export const getUserInfo = () => {
  return new Promise((resolve, reject) => {
    try {
      const accessToken = readAuthValue(storageTokenKey);
      const endpoint = endpointConfig.user.getUserInfo();
      axios
        .get(endpoint, {
          headers: {
            Accept: 'application/json',
            'X-Plex-Token': accessToken,
            'X-Plex-Client-Identifier': getClientId(),
          },
        })
        .then((response) => {
          resolve(plexTranspose.transposeUserData(response));
        })
        .catch((error) => {
          // Never delete the token here: the bridge decides after a counter-check.
          reject({
            code: 'plex.getUserInfo.1',
            status: error?.response?.status,
            networkCode: error?.code,
            message: 'Failed to get user info: ' + error?.message,
            error: error,
          });
        });
    } catch (error) {
      reject({
        code: 'plex.getUserInfo.2',
        message: 'Failed to get user info: ' + error?.message,
        error: error,
      });
    }
  });
};

// ======================================================================
// GET ALL USERS
// ======================================================================

export const getAllUsers = () => {
  return new Promise((resolve, reject) => {
    try {
      const accessToken = readAuthValue(storageTokenKey);
      const endpoint = endpointConfig.user.getAllUsers();
      axios
        .get(endpoint, {
          headers: getRequestHeaders(accessToken),
        })
        .then((response) => {
          resolve(plexTranspose.transposeAllUsersArray(response));
        })
        .catch((error) => {
          reject({
            code: 'plex.getAllUsers.1',
            message: 'Failed to get all users: ' + error?.message,
            error: error,
          });
        });
    } catch (error) {
      reject({
        code: 'plex.getAllUsers.2',
        message: 'Failed to get all users: ' + error?.message,
        error: error,
      });
    }
  });
};

// ======================================================================
// SWITCH USER
// ======================================================================

export const switchUser = ({ uuid, pin }) => {
  return new Promise((resolve, reject) => {
    try {
      const accessToken = readAuthValue(storageTokenKey);
      const endpoint = endpointConfig.user.switchUser(uuid);

      axios
        .post(
          endpoint,
          {
            includeSubscriptions: 1,
            includeProviders: 1,
            includeSettings: 1,
            includeSharedSettings: 1,
            ...(pin ? { pin } : {}),
          },
          {
            headers: getRequestHeaders(accessToken),
          }
        )
        .then((response) => {
          resolve(response?.data?.authToken || null);
        })
        .catch((error) => {
          reject({
            code: 'plex.switchUser.1',
            message: 'Failed to switch home user: ' + error?.message,
            error: error,
          });
        });
    } catch (error) {
      reject({
        code: 'plex.switchUser.2',
        message: 'Failed to switch home user: ' + error?.message,
        error: error,
      });
    }
  });
};

// ======================================================================
// GET ALL SERVERS
// ======================================================================

export const getAllServers = ({ userToken }) => {
  return new Promise((resolve, reject) => {
    try {
      const accessToken = userToken || readAuthValue(storageTokenKey);
      const endpoint = endpointConfig.server.getAllServers();
      axios
        .get(endpoint, {
          headers: getRequestHeaders(accessToken),
          params: {
            includeHttps: 1,
            includeRelay: 1,
            includeIPv6: 1,
          },
        })
        .then((response) => {
          resolve(plexTranspose.transposeServerArray(response));
        })
        .catch((error) => {
          reject({
            code: 'plex.getAllServers.1',
            message: 'Failed to get all servers: ' + error?.message,
            error: error,
          });
        });
    } catch (error) {
      reject({
        code: 'plex.getAllServers.2',
        message: 'Failed to get all servers: ' + error?.message,
        error: error,
      });
    }
  });
};

// ======================================================================
// GET BEST SERVER CONNECTION
// ======================================================================

const connectionTimeout = 6000;
const connectionStagger = 300;
const remoteDelay = 2000;
const relayDelay = 4000;
const cachedFallbackLocalDelay = 400;
const cachedFallbackRemoteDelay = 600;
const cachedFallbackRelayDelay = 2500;
const cachedRelayDelay = 800;

/**
 * Finds the best way to reach the server and returns its URI. Plex lists several addresses per
 * server, grouped as:
 *
 * 1. Local - same network as the server, so fastest. Tried first.
 * 2. Remote - over the internet, straight to the server. Tried shortly after local.
 * 3. Relay - routed through Plex's own servers, so slow and bandwidth-limited. Tried last.
 *
 * When a last working HTTPS connection is cached for `server.serverId` (and still appears in
 * `server.connections`), a direct cached URI is probed immediately at delay 0 while remaining
 * HTTPS candidates follow on tighter fallback delays so mobile/Tesla starts do not sit idle for
 * 2 seconds waiting on unreachable private LAN IPs.
 *
 * Plain http addresses are only tried once every https one has failed, so the token is never sent
 * unencrypted while a secure route might work.
 *
 * @returns A promise resolving with the winning URI, or rejecting if no address responds
 */
export const getBestConnection = ({ server, skipUris = /** @type {string[]} */ ([]) }) => {
  const { serverId, accessToken, connections = [] } = server;
  const skipSet = new Set(Array.isArray(skipUris) ? skipUris : []);

  // Get connections by type: local, remote, relay
  const local = connections.filter((connection) => connection.local && !connection.relay);
  const remote = connections.filter((connection) => !connection.local && !connection.relay);
  const relay = connections.filter((connection) => connection.relay);

  // Helper to extract URIs from a list of connection objects (excluding skipped URIs)
  const getUris = (list) => list.map(({ uri }) => uri).filter((uri) => !skipSet.has(uri));

  // Helper to get direct URIs for Electron, bypassing plex.direct DNS, which DNS rebinding protection can block
  const getDirectUris = (scheme) =>
    envData.isRealElectron
      ? local
          .map(({ address, port, IPv6 }) => `${scheme}://${IPv6 ? `[${address}]` : address}:${port}`)
          .filter((uri) => !skipSet.has(uri))
      : [];

  // Get URIs for each type of connection
  const localUris = getUris(local);
  const directUris = [...getDirectUris('https'), ...getDirectUris('http')];
  const remoteUris = getUris(remote);
  const relayUris = getUris(relay);

  // Combine local and direct URIs, removing duplicates, to form the preferred list of URIs
  const preferredUris = [...new Set([...localUris, ...directUris])];

  // Debug logs
  console.log('Local:', localUris);
  console.log('Direct:', directUris);
  console.log('Remote:', remoteUris);
  console.log('Relay:', relayUris);

  // Helper to test a single connection URI with the given abort signal
  const testConnection = (uri, signal) => {
    console.log('Attempting connection', uri);
    return axios
      .head(uri, { headers: getRequestHeaders(accessToken), timeout: connectionTimeout, signal })
      .then(() => uri)
      .catch((error) => {
        if (!signal.aborted) console.log('Connection failed', uri, error?.message);
        throw error;
      });
  };

  // Helper to schedule connection attempts 300ms apart, starting after the given delay
  const schedule = (uris, delay = 0) =>
    uris.map((uri, index) => ({
      delay: delay + index * connectionStagger,
      run: (signal) => testConnection(uri, signal),
    }));

  // Helper to race local, remote and relay URIs that match the filter, in that order of preference
  const raceAll = (filter) => {
    const tasks = [
      ...schedule(preferredUris.filter(filter)),
      ...schedule(remoteUris.filter(filter), remoteDelay),
      ...schedule(relayUris.filter(filter), relayDelay),
    ];
    // Start the first non-empty group straight away, keeping the gaps between the rest
    const offset = tasks[0]?.delay ?? 0;
    return raceStaggered(tasks.map((task) => ({ ...task, delay: task.delay - offset })));
  };

  // Helper to check if a URI uses HTTPS
  const isSecure = (uri) => uri.startsWith('https://');

  // Check if we have a cached working HTTPS connection for this server
  const cached = getLastConnection(serverId, connections);
  const cachedUri = cached && !skipSet.has(cached.uri) ? cached.uri : null;

  const raceSecure = () => {
    if (!cachedUri) {
      return raceAll(isSecure);
    }
    const securePreferred = preferredUris.filter((uri) => isSecure(uri) && uri !== cachedUri);
    const secureRemote = remoteUris.filter((uri) => isSecure(uri) && uri !== cachedUri);
    const secureRelay = relayUris.filter((uri) => isSecure(uri) && uri !== cachedUri);

    let tasks;
    if (!cached.relay) {
      // Cached direct HTTPS (local or remote): probe it immediately at t=0, with tighter fallback
      // delays for remaining HTTPS candidates so a network switch (e.g. home Wi-Fi -> Tesla LTE)
      // fails over quickly without waiting 2 seconds.
      tasks = [
        { delay: 0, run: (signal) => testConnection(cachedUri, signal) },
        ...schedule(securePreferred, cached.local ? connectionStagger : cachedFallbackLocalDelay),
        ...schedule(secureRemote, cachedFallbackRemoteDelay),
        ...schedule(secureRelay, cachedFallbackRelayDelay),
      ];
    } else {
      // Cached relay HTTPS: still give direct HTTPS first shot, but start the known-working relay
      // much sooner (800ms instead of 4000ms) so relay-only servers connect quickly.
      tasks = [
        ...schedule(securePreferred, 0),
        ...schedule(secureRemote, cachedFallbackLocalDelay),
        { delay: cachedRelayDelay, run: (signal) => testConnection(cachedUri, signal) },
        ...schedule(secureRelay, cachedRelayDelay + connectionStagger),
      ];
    }

    const offset = tasks[0]?.delay ?? 0;
    return raceStaggered(tasks.map((task) => ({ ...task, delay: task.delay - offset })));
  };

  // Attempt to connect using HTTPS URIs first, then fall back to HTTP if none succeed
  return raceSecure()
    .catch(() => raceAll((uri) => !isSecure(uri)))
    .then((winningUri) => {
      if (serverId && isSecure(winningUri)) {
        const meta = connections.find((c) => c.uri === winningUri);
        saveLastConnection(serverId, winningUri, {
          local: Boolean(meta?.local),
          relay: Boolean(meta?.relay),
        });
      }
      return winningUri;
    })
    .catch(() => {
      throw new Error('No active connection found');
    });
};

// ======================================================================
// SHARED REQUEST HELPER
// ======================================================================

const plexRequest = ({
  method = 'get',
  url,
  accessToken,
  headers,
  params,
  data = null,
  timeout,
  signal,
  trackAbort = true,
  code,
  label,
  transform,
}) => {
  let controller = null;
  let onExternalAbort = null;
  let effectiveSignal = signal;

  if (trackAbort) {
    controller = new AbortController();
    abortControllers.push(controller);
    if (signal) {
      onExternalAbort = () => controller.abort();
      if (signal.aborted) controller.abort();
      else signal.addEventListener('abort', onExternalAbort, { once: true });
    }
    effectiveSignal = controller.signal;
  }

  const config = {
    headers: headers || getRequestHeaders(accessToken),
    ...(params ? { params } : {}),
    ...(timeout ? { timeout } : {}),
    ...(effectiveSignal ? { signal: effectiveSignal } : {}),
  };

  const req = method === 'post' || method === 'put' ? axios[method](url, data, config) : axios[method](url, config);

  return req
    .then((response) => (transform ? transform(response) : undefined))
    .catch((error) => {
      throw { code, message: `${label}: ${error?.message}`, error };
    })
    .finally(() => {
      if (signal && onExternalAbort) signal.removeEventListener('abort', onExternalAbort);
      if (controller) abortControllers = abortControllers.filter((ctrl) => ctrl !== controller);
    });
};

// ======================================================================
// LIBRARY / ARTIST / ALBUM / FOLDER / PLAYLIST / COLLECTION / TAG / SEARCH
// ======================================================================

export const getAllLibraries = ({ accessToken, serverBaseUrl, timeout = undefined, signal = undefined }) =>
  plexRequest({
    url: endpointConfig.library.getAllLibraries(serverBaseUrl),
    accessToken,
    timeout,
    signal,
    trackAbort: false,
    code: 'plex.getAllLibraries.1',
    label: 'Failed to get all libraries',
    transform: (res) => plexTranspose.transposeLibraryArray(res),
  });

export const getAllArtists = ({ accessToken, libraryId, serverBaseUrl, signal = undefined }) =>
  plexRequest({
    url: endpointConfig.artist.getAllArtists(serverBaseUrl, libraryId),
    accessToken,
    signal,
    params: { type: 8, excludeFields: artistExcludeFields, excludeElements },
    code: 'plex.getAllArtists.1',
    label: 'Failed to get all artists',
    transform: (res) => plexTranspose.transposeArtistArray(res, libraryId, serverBaseUrl, accessToken),
  });

// Not supported by Plex API; kept for cross-service compatibility
export const getAllAlbumArtists = () => Promise.resolve([]);

export const getArtistDetails = ({ accessToken, artistId, libraryId, serverBaseUrl, signal = undefined }) =>
  plexRequest({
    url: endpointConfig.artist.getArtistDetails(serverBaseUrl, artistId),
    accessToken,
    signal,
    params: { excludeFields: artistExcludeFields, excludeElements },
    code: 'plex.getArtistDetails.1',
    label: 'Failed to get artist details',
    transform: (res) => plexTranspose.transposeArtistDetails(res, libraryId, serverBaseUrl, accessToken),
  });

export const getAllArtistAlbums = ({ accessToken, artistId, libraryId, serverBaseUrl, signal = undefined }) =>
  plexRequest({
    url: endpointConfig.artist.getAllArtistAlbums(serverBaseUrl, artistId),
    accessToken,
    signal,
    params: { excludeFields: albumExcludeFields, excludeElements },
    code: 'plex.getAllArtistAlbums.1',
    label: 'Failed to get all artist albums',
    transform: (res) => plexTranspose.transposeAlbumArray(res, libraryId, serverBaseUrl, accessToken),
  });

export const getAllArtistRelatedAlbums = ({ accessToken, artistId, libraryId, serverBaseUrl }) =>
  plexRequest({
    url: endpointConfig.artist.getArtistDetails(serverBaseUrl, artistId),
    accessToken,
    params: {
      includeRelated: 1,
      includeRelatedCount: 999,
      excludeFields: albumExcludeFields,
      excludeElements: artistRelatedExcludeElements,
    },
    code: 'plex.getAllArtistRelatedAlbums.1',
    label: 'Failed to get all artist related albums',
    transform: (res) => plexTranspose.transposeArtistRelatedArray(res, libraryId, serverBaseUrl, accessToken),
  });

// Shared appearance-track query used by both getAllArtistAppearanceAlbums and getAllArtistTracks.
// Deduplicates concurrent calls and caches transposed tracks briefly so switching to Track view
// or pressing Play never repeats the expensive full-library track scan.
const fetchArtistAppearanceTracks = ({ accessToken, artistName, libraryId, serverBaseUrl }) => {
  const cacheKey = `${serverBaseUrl}|${libraryId}|${artistName}`;
  const cached = appearanceTracksCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < APPEARANCE_TRACKS_TTL_MS) {
    return Promise.resolve(cached.tracks);
  }
  const inFlight = appearanceTracksInFlight.get(cacheKey);
  if (inFlight) {
    return inFlight;
  }

  const endpoint = endpointConfig.artist.getAllArtistAppearanceTracks(serverBaseUrl, libraryId);
  // Query string required because of the != operator
  const queryString = `?type=10&track.originalTitle=${encodeURIComponent(
    artistName
  )}&artist.title!=${encodeURIComponent(artistName)}&excludeFields=${trackExcludeFields}&excludeElements=${excludeElements}`;

  const promise = plexRequest({
    url: endpoint + queryString,
    accessToken,
    code: 'plex.getAllArtistAppearanceAlbumIds.1',
    label: 'Failed to get all artist appearance tracks',
    transform: (res) => plexTranspose.transposeTrackArray(res, libraryId, serverBaseUrl, accessToken),
  })
    .then((tracks) => {
      if (appearanceTracksCache.has(cacheKey)) {
        appearanceTracksCache.delete(cacheKey);
      } else if (appearanceTracksCache.size >= APPEARANCE_TRACKS_MAX_ENTRIES) {
        const oldestKey = appearanceTracksCache.keys().next().value;
        if (oldestKey !== undefined) appearanceTracksCache.delete(oldestKey);
      }
      appearanceTracksCache.set(cacheKey, { tracks, fetchedAt: Date.now() });
      return tracks;
    })
    .finally(() => {
      appearanceTracksInFlight.delete(cacheKey);
    });

  appearanceTracksInFlight.set(cacheKey, promise);
  return promise;
};

const APPEARANCE_ALBUM_BATCH_SIZE = 50;

const getAlbumDetailsBatch = ({ accessToken, albumIds, libraryId, serverBaseUrl }) =>
  plexRequest({
    url: endpointConfig.album.getAlbumDetails(serverBaseUrl, albumIds.join(',')),
    accessToken,
    params: { excludeFields: albumExcludeFields, excludeElements },
    code: 'plex.getAlbumDetailsBatch.1',
    label: 'Failed to get batch album details',
    transform: (res) => plexTranspose.transposeAlbumArray(res, libraryId, serverBaseUrl, accessToken),
  });

export const getAllArtistAppearanceAlbums = async ({ accessToken, artistName, libraryId, serverBaseUrl, store }) => {
  try {
    const albumIds = await getAllArtistAppearanceAlbumIds({ accessToken, artistName, serverBaseUrl, libraryId });
    if (albumIds.length <= 0) return [];

    const appModel = store.getState().appModel;
    const resolvedById = new Map();
    const missingIds = [];

    for (const albumId of albumIds) {
      const cached = findCachedAlbum(appModel, albumId);
      if (cached && !cached.error404) {
        resolvedById.set(String(albumId), cached);
      } else {
        missingIds.push(albumId);
      }
    }

    if (missingIds.length === 1) {
      const album = await getAlbumDetails({ accessToken, albumId: missingIds[0], libraryId, serverBaseUrl });
      if (album) resolvedById.set(String(album.albumId), album);
    } else if (missingIds.length > 1) {
      const chunks = [];
      for (let i = 0; i < missingIds.length; i += APPEARANCE_ALBUM_BATCH_SIZE) {
        chunks.push(missingIds.slice(i, i + APPEARANCE_ALBUM_BATCH_SIZE));
      }
      const chunkResults = await Promise.all(
        chunks.map((chunk) =>
          getAlbumDetailsBatch({ accessToken, albumIds: chunk, libraryId, serverBaseUrl }).catch(() =>
            Promise.all(chunk.map((albumId) => getAlbumDetails({ accessToken, albumId, libraryId, serverBaseUrl })))
          )
        )
      );
      for (const list of chunkResults) {
        for (const album of list) {
          if (album) resolvedById.set(String(album.albumId), album);
        }
      }
    }

    return albumIds.map((albumId) => resolvedById.get(String(albumId))).filter(Boolean);
  } catch (error) {
    throw {
      code: 'plex.getAllArtistAppearanceAlbums.3',
      message: 'Failed to get all artist appearance albums: ' + error?.message,
      error,
    };
  }
};

export const getAllArtistAppearanceAlbumIds = ({ accessToken, artistName, libraryId, serverBaseUrl }) =>
  fetchArtistAppearanceTracks({ accessToken, artistName, libraryId, serverBaseUrl }).then((tracks) => [
    ...new Set(tracks.map((track) => track.albumId).filter(Boolean)),
  ]);

export const getAllArtistTracks = ({ accessToken, artistId, artistName, libraryId, serverBaseUrl }) => {
  const endpoint = endpointConfig.artist.getAllArtistTracks(serverBaseUrl, libraryId);

  return Promise.all([
    plexRequest({
      url: endpoint,
      accessToken,
      params: { type: 10, 'artist.id': artistId, excludeFields: trackExcludeFields, excludeElements },
      code: 'plex.getAllArtistTracks.1',
      label: 'Failed to get all artist tracks',
      transform: (res) => plexTranspose.transposeTrackArray(res, libraryId, serverBaseUrl, accessToken),
    }),
    artistName
      ? fetchArtistAppearanceTracks({ accessToken, artistName, libraryId, serverBaseUrl })
      : Promise.resolve([]),
  ]).then(([artistTracks, appearanceTracks]) => [...artistTracks, ...appearanceTracks]);
};

export const ALBUM_VIEW_LIMIT = 1000;

export const getAllAlbums = ({ accessToken, libraryId, serverBaseUrl, signal = undefined }) =>
  plexRequest({
    url: endpointConfig.album.getAllAlbums(serverBaseUrl, libraryId),
    accessToken,
    signal,
    params: { type: 9, excludeFields: albumExcludeFields, excludeElements },
    code: 'plex.getAllAlbums.1',
    label: 'Failed to get all albums',
    transform: (res) => plexTranspose.transposeAlbumArray(res, libraryId, serverBaseUrl, accessToken),
  });

export const getRecentAlbums = ({
  accessToken,
  libraryId,
  serverBaseUrl,
  limit = ALBUM_VIEW_LIMIT,
  signal = undefined,
}) => {
  const effectiveLimit = Math.max(1, Math.min(ALBUM_VIEW_LIMIT, Number(limit) || ALBUM_VIEW_LIMIT));
  return plexRequest({
    url: endpointConfig.album.getAllAlbums(serverBaseUrl, libraryId),
    accessToken,
    signal,
    params: {
      type: 9,
      sort: 'addedAt:desc',
      'X-Plex-Container-Start': 0,
      'X-Plex-Container-Size': effectiveLimit,
      excludeFields: albumExcludeFields,
      excludeElements,
    },
    code: 'plex.getRecentAlbums.1',
    label: 'Failed to get recent albums',
    transform: (res) =>
      plexTranspose.transposeAlbumArray(res, libraryId, serverBaseUrl, accessToken).slice(0, effectiveLimit),
  });
};

export const getRandomAlbums = ({
  accessToken,
  libraryId,
  serverBaseUrl,
  limit = ALBUM_VIEW_LIMIT,
  signal = undefined,
}) => {
  const effectiveLimit = Math.max(1, Math.min(ALBUM_VIEW_LIMIT, Number(limit) || ALBUM_VIEW_LIMIT));
  return plexRequest({
    url: endpointConfig.album.getAllAlbums(serverBaseUrl, libraryId),
    accessToken,
    signal,
    params: {
      type: 9,
      sort: 'random',
      'X-Plex-Container-Start': 0,
      'X-Plex-Container-Size': effectiveLimit,
      excludeFields: albumExcludeFields,
      excludeElements,
    },
    code: 'plex.getRandomAlbums.1',
    label: 'Failed to get random albums',
    transform: (res) =>
      plexTranspose.transposeAlbumArray(res, libraryId, serverBaseUrl, accessToken).slice(0, effectiveLimit),
  });
};

export const getAlbumDetails = ({ accessToken, albumId, libraryId, serverBaseUrl }) =>
  plexRequest({
    url: endpointConfig.album.getAlbumDetails(serverBaseUrl, albumId),
    accessToken,
    code: 'plex.getAlbumDetails.1',
    label: 'Failed to get album details',
    transform: (res) => plexTranspose.transposeAlbumDetails(res, libraryId, serverBaseUrl, accessToken),
  });

export const getAlbumTracks = ({ accessToken, albumId, libraryId, serverBaseUrl }) =>
  plexRequest({
    url: endpointConfig.album.getAlbumTracks(serverBaseUrl, albumId),
    accessToken,
    params: { excludeFields: trackExcludeFields, excludeElements },
    code: 'plex.getAlbumTracks.1',
    label: 'Failed to get album tracks',
    transform: (res) => plexTranspose.transposeTrackArray(res, libraryId, serverBaseUrl, accessToken),
  });

export const getFolderItems = ({ accessToken, folderId, libraryId, serverBaseUrl }) => {
  if (folderId !== 'root' && (isNaN(folderId) || folderId === null || folderId === undefined)) {
    const error = new Error('Invalid folder ID');
    error.status = 404;
    return Promise.reject({ code: 'plex.getFolderItems.1', message: 'Invalid folder ID provided', error });
  }
  return plexRequest({
    url: endpointConfig.folder.getFolderItems(serverBaseUrl, libraryId),
    accessToken,
    params: { parent: folderId },
    code: 'plex.getFolderItems.2',
    label: 'Failed to get folder items',
    transform: (res) => plexTranspose.transposeFolderArray(res, libraryId, serverBaseUrl, accessToken),
  });
};

export const getAllPlaylists = ({ accessToken, libraryId, serverBaseUrl, timeStamp, allPlaylistEdits }) =>
  plexRequest({
    url: endpointConfig.playlist.getAllPlaylists(serverBaseUrl, libraryId),
    accessToken,
    params: { playlistType: 'audio', sectionID: libraryId, excludeFields: playlistExcludeFields },
    code: 'plex.getAllPlaylists.1',
    label: 'Failed to get all playlists',
    transform: (res) =>
      plexTranspose.transposePlaylistArray(res, libraryId, serverBaseUrl, accessToken, timeStamp, allPlaylistEdits),
  });

export const getPlaylistDetails = ({ accessToken, libraryId, playlistId, serverBaseUrl, timeStamp }) =>
  plexRequest({
    url: endpointConfig.playlist.getPlaylistDetails(serverBaseUrl, playlistId),
    accessToken,
    code: 'plex.getPlaylistDetails.1',
    label: 'Failed to get playlist details',
    transform: (res) => plexTranspose.transposePlaylistDetails(res, libraryId, serverBaseUrl, accessToken, timeStamp),
  });

export const getPlaylistTracks = ({ accessToken, libraryId, playlistId, serverBaseUrl }) =>
  plexRequest({
    url: endpointConfig.playlist.getPlaylistTracks(serverBaseUrl, playlistId),
    accessToken,
    params: { excludeFields: trackExcludeFields, excludeElements },
    code: 'plex.getPlaylistTracks.1',
    label: 'Failed to get playlist tracks',
    transform: (res) => plexTranspose.transposeTrackArray(res, libraryId, serverBaseUrl, accessToken),
  });

export const createPlaylist = ({ accessToken, libraryId, serverId, serverBaseUrl, title, itemIds }) => {
  const uri = itemIds?.length
    ? `server://${serverId}/com.plexapp.plugins.library/library/metadata/${itemIds.join(',')}`
    : `server://${serverId}/com.plexapp.plugins.library/library/sections/${libraryId}`;
  return plexRequest({
    method: 'post',
    url: endpointConfig.playlist.createPlaylist(serverBaseUrl),
    accessToken,
    trackAbort: false,
    params: { title, type: 'audio', smart: 0, sectionID: libraryId, uri },
    code: 'plex.createPlaylist.1',
    label: 'Failed to create playlist',
    transform: (res) => res.data?.MediaContainer?.Metadata?.[0],
  });
};

export const editPlaylist = ({ accessToken, serverBaseUrl, playlistId, title }) =>
  plexRequest({
    method: 'put',
    url: endpointConfig.playlist.editPlaylist(serverBaseUrl, playlistId),
    accessToken,
    trackAbort: false,
    params: { ...(title !== undefined && { title }) },
    code: 'plex.editPlaylist.1',
    label: 'Failed to edit playlist',
  });

export const deletePlaylist = ({ accessToken, serverBaseUrl, playlistId }) =>
  plexRequest({
    method: 'delete',
    url: endpointConfig.playlist.deletePlaylist(serverBaseUrl, playlistId),
    accessToken,
    trackAbort: false,
    code: 'plex.deletePlaylist.1',
    label: 'Failed to delete playlist',
  });

export const addTracksToPlaylist = ({ accessToken, serverBaseUrl, playlistId, serverId, trackIds }) =>
  plexRequest({
    method: 'put',
    url: endpointConfig.playlist.addTracksToPlaylist(serverBaseUrl, playlistId),
    accessToken,
    trackAbort: false,
    params: { uri: `server://${serverId}/com.plexapp.plugins.library/library/metadata/${trackIds.join(',')}` },
    code: 'plex.addTracksToPlaylist.1',
    label: 'Failed to add track to playlist',
  });

export const removeTrackFromPlaylist = ({ accessToken, serverBaseUrl, playlistId, playlistItemId }) =>
  plexRequest({
    method: 'delete',
    url: endpointConfig.playlist.removeTrackFromPlaylist(serverBaseUrl, playlistId, playlistItemId),
    accessToken,
    trackAbort: false,
    code: 'plex.removeTrackFromPlaylist.1',
    label: 'Failed to remove track from playlist',
  });

export const removeTracksFromPlaylist = ({ accessToken, serverBaseUrl, playlistId, playlistItemIds }) =>
  Promise.all(
    playlistItemIds.map((playlistItemId) =>
      removeTrackFromPlaylist({ accessToken, serverBaseUrl, playlistId, playlistItemId })
    )
  );

export const movePlaylistItem = ({ accessToken, serverBaseUrl, playlistId, playlistItemId, afterPlaylistItemId }) =>
  plexRequest({
    method: 'put',
    url: endpointConfig.playlist.movePlaylistItem(serverBaseUrl, playlistId, playlistItemId),
    accessToken,
    trackAbort: false,
    params: { ...(afterPlaylistItemId != null && { after: afterPlaylistItemId }) },
    code: 'plex.movePlaylistItem.1',
    label: 'Failed to move playlist item',
  });

export const getSharedMedia = ({ accessToken, serverBaseUrl }) =>
  plexRequest({
    url: endpointConfig.shared.getSharedMedia(serverBaseUrl),
    accessToken,
    params: {
      includeCollections: 1,
      includeExternalMedia: 1,
      includeAdvanced: 1,
      includeMeta: 1,
      type: '8,9,10,15',
    },
    code: 'plex.getSharedMedia.1',
    label: 'Failed to get shared media',
    transform: (res) => res.data.MediaContainer.Metadata,
  });

export const getAllCollections = ({ accessToken, libraryId, serverBaseUrl }) =>
  plexRequest({
    url: endpointConfig.collection.getAllCollections(serverBaseUrl, libraryId),
    accessToken,
    code: 'plex.getAllCollections.1',
    label: 'Failed to get all collections',
    transform: (res) => plexTranspose.transposeCollectionArray(res, libraryId, serverBaseUrl, accessToken),
  });

export const getCollectionItems = ({ accessToken, collectionId, libraryId, serverBaseUrl, typeKey }) =>
  plexRequest({
    url: endpointConfig.collection.getCollectionItems(serverBaseUrl, collectionId),
    accessToken,
    params: { excludeFields: artistAndAlbumExcludeFields, excludeElements },
    code: 'plex.getCollectionItems.1',
    label: 'Failed to get all collection items',
    transform: (res) => plexTranspose.transposeCollectionItemArray(res, libraryId, serverBaseUrl, accessToken, typeKey),
  });

export const createCollection = ({ accessToken, libraryId, serverId, serverBaseUrl, title, type, itemIds }) => {
  if (!itemIds?.length) {
    const error = new Error('At least one item is required to create a collection');
    return Promise.reject({
      code: 'plex.createCollection.2',
      message: 'Failed to create collection: ' + error.message,
      error,
    });
  }
  return plexRequest({
    method: 'post',
    url: endpointConfig.collection.createCollection(serverBaseUrl),
    accessToken,
    trackAbort: false,
    params: {
      title,
      type: type === 'artist' ? 8 : 9,
      smart: 0,
      sectionId: libraryId,
      uri: `server://${serverId}/com.plexapp.plugins.library/library/metadata/${itemIds.join(',')}`,
    },
    code: 'plex.createCollection.1',
    label: 'Failed to create collection',
    transform: (res) => res.data?.MediaContainer?.Metadata?.[0],
  });
};

export const editCollection = ({ accessToken, serverBaseUrl, collectionId, title, sortTitle }) => {
  // A plain titleSort param is silently ignored; locked=1 sets it, locked=0 clears it
  const trimmedSortTitle = sortTitle?.trim();
  return plexRequest({
    method: 'put',
    url: endpointConfig.collection.editCollection(serverBaseUrl, collectionId),
    accessToken,
    trackAbort: false,
    params: {
      ...(title !== undefined && { title }),
      ...(sortTitle !== undefined && {
        'titleSort.value': trimmedSortTitle,
        'titleSort.locked': trimmedSortTitle ? 1 : 0,
      }),
    },
    code: 'plex.editCollection.1',
    label: 'Failed to edit collection',
  });
};

export const deleteCollection = ({ accessToken, serverBaseUrl, collectionId }) =>
  plexRequest({
    method: 'delete',
    url: endpointConfig.collection.deleteCollection(serverBaseUrl, collectionId),
    accessToken,
    trackAbort: false,
    code: 'plex.deleteCollection.1',
    label: 'Failed to delete collection',
  });

export const addItemsToCollection = ({ accessToken, serverBaseUrl, collectionId, serverId, itemIds }) =>
  plexRequest({
    method: 'put',
    url: endpointConfig.collection.addItemsToCollection(serverBaseUrl, collectionId),
    accessToken,
    trackAbort: false,
    params: { uri: `server://${serverId}/com.plexapp.plugins.library/library/metadata/${itemIds.join(',')}` },
    code: 'plex.addItemsToCollection.1',
    label: 'Failed to add items to collection',
  });

export const removeItemFromCollection = ({ accessToken, serverBaseUrl, collectionId, itemId }) =>
  plexRequest({
    method: 'delete',
    url: endpointConfig.collection.removeItemFromCollection(serverBaseUrl, collectionId, itemId),
    accessToken,
    trackAbort: false,
    code: 'plex.removeItemFromCollection.1',
    label: 'Failed to remove item from collection',
  });

export const getAllTags = ({ accessToken, libraryId, serverBaseUrl, typeKey }) => {
  if (!['Genre', 'Mood', 'Style'].some((value) => typeKey.includes(value))) {
    return Promise.resolve([]);
  }
  return plexRequest({
    url: endpointConfig.tags[`getAll${typeKey}`](serverBaseUrl, libraryId),
    accessToken,
    params: { type: typeKey.toLowerCase().includes('artist') ? 8 : 9 },
    code: 'plex.getAllTags.1',
    label: 'Failed to get all tags',
    transform: (res) => plexTranspose.transposeTagArray(res, libraryId, typeKey),
  });
};

const TAG_ITEM_PARAMS = {
  ArtistGenreItems: ['genre', 8, artistExcludeFields],
  ArtistMoodItems: ['mood', 8, artistExcludeFields],
  ArtistStyleItems: ['style', 8, artistExcludeFields],
  AlbumGenreItems: ['genre', 9, albumExcludeFields],
  AlbumMoodItems: ['mood', 9, albumExcludeFields],
  AlbumStyleItems: ['style', 9, albumExcludeFields],
};

export const getTagItems = ({ accessToken, libraryId, serverBaseUrl, tagId, typeKey }) => {
  const spec = TAG_ITEM_PARAMS[typeKey];
  if (!spec) {
    const error = new Error('Invalid tag ID');
    error.status = 404;
    return Promise.reject({
      code: 'plex.getTagItems.1',
      message: 'Failed to get all tag items: ' + error.message,
      error,
    });
  }
  const [paramKey, type, excludeFields] = spec;
  return plexRequest({
    url: endpointConfig.tags[`get${typeKey}`](serverBaseUrl, libraryId),
    accessToken,
    params: { type, [paramKey]: tagId, excludeFields, excludeElements },
    code: 'plex.getTagItems.3',
    label: 'Failed to get all tag items',
    transform: (res) => {
      const tagItems = plexTranspose.transposeTagItemArray(res, libraryId, serverBaseUrl, accessToken, typeKey);
      if (tagItems.length > 0) return tagItems;
      const error = new Error('Invalid tag ID');
      error.status = 404;
      throw error;
    },
  });
};

export const searchLibrary = ({ accessToken, includeCollections = 1, libraryId, limit = 25, query, serverBaseUrl }) =>
  plexRequest({
    url: endpointConfig.search.searchLibrary(serverBaseUrl),
    accessToken,
    params: { query, limit, includeCollections, contentDirectoryID: libraryId, excludeFields: searchExcludeFields },
    code: 'plex.searchLibrary.1',
    label: 'Error searching library',
    transform: (res) => plexTranspose.transposeSearchResultsArray(res, libraryId, serverBaseUrl, accessToken),
  });

export const setStarRating = ({ accessToken, rating, ratingKey, serverBaseUrl, sessionId }) =>
  plexRequest({
    url: endpointConfig.rating.setStarRating(serverBaseUrl, ratingKey, rating),
    headers: { Accept: 'application/json', ...getPlaybackHeaders(accessToken, sessionId) },
    params: { identifier: 'com.plexapp.plugins.library', key: ratingKey, rating },
    trackAbort: false,
    code: 'plex.setStarRating.1',
    label: `Failed to set star rating for ${ratingKey}`,
  });

export const logPlaybackStatus = ({
  accessToken,
  currentTime,
  duration,
  itemId,
  serverBaseUrl,
  sessionId,
  state,
  trackId,
  type,
}) =>
  plexRequest({
    url: endpointConfig.status.logPlaybackStatus(serverBaseUrl),
    headers: getPlaybackHeaders(accessToken, sessionId),
    params: {
      type,
      key: trackId,
      ratingKey: itemId,
      state,
      time: Math.floor(currentTime) || 0,
      playbackTime: Math.floor(currentTime) || 0,
      duration: Math.floor(duration) || 0,
      context: 'source:content.library',
      hasMDE: 1,
    },
    trackAbort: false,
    code: 'plex.logPlaybackStatus.1',
    label: 'Failed to update playback status',
  });

// The below variation is used on window unload in order to log playback as stopped.
// The fetch method is used instead of axios, with keepalive set to true.
// This is because axios does not support keepalive, and fetch with keepalive
// will allow the request to complete even if the page is closed.

export const logPlaybackQuit = ({
  accessToken,
  currentTime,
  duration,
  itemId,
  serverBaseUrl,
  sessionId,
  state,
  trackId,
  type,
  userId,
}) => {
  try {
    const endpoint = endpointConfig.status.logPlaybackStatus(serverBaseUrl);
    const params = new URLSearchParams({
      type: type,
      key: trackId,
      ratingKey: itemId,
      state: state, // playing, paused, stopped
      time: Math.floor(currentTime) || 0, // time in milliseconds
      playbackTime: Math.floor(currentTime) || 0, // time in milliseconds
      duration: Math.floor(duration) || 0, // duration of the media in milliseconds
    }).toString();

    const fetchUrl = `${endpoint}?${params}`;

    fetch(fetchUrl, {
      method: 'GET',
      keepalive: true,
      headers: getPlaybackHeaders(accessToken, sessionId),
    });
  } catch (error) {
    // do nothing
  }
};
