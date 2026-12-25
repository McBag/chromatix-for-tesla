import { dlog } from 'js/debug/audioDebug';
import * as playerX from 'js/services/player';

export const REMOTE_CONTROL_PATH = '/chromatix-remote.php';
export const REMOTE_TOKEN_STORAGE_KEY = 'chromatix_remote_token';
export const REMOTE_ENABLED_STORAGE_KEY = 'chromatix_remote_enabled';
export const REMOTE_POLL_INTERVAL_MS = 2500;
export const REMOTE_STATE_THROTTLE_MS = 2000;
export const REMOTE_MAX_CONSECUTIVE_401 = 3;

type RemoteCommandName =
  | 'play'
  | 'pause'
  | 'toggle'
  | 'next'
  | 'prev'
  | 'seek'
  | 'playAlbum'
  | 'playArtist'
  | 'playTrack'
  | 'playPlaylist'
  | 'shuffle';

export interface RemoteCommand {
  id: number;
  command: RemoteCommandName;
  createdAt?: number;
  query?: string;
  targetId?: string;
  albumId?: string;
  artistId?: string;
  playlistId?: string;
  trackId?: string;
  shuffle?: boolean;
  position?: number;
}

export interface PlayerStateSnapshot {
  playing: boolean;
  loading: boolean;
  shuffle: boolean;
  repeat: 'off' | 'one' | 'all';
  trackId: string | null;
  title: string | null;
  artist: string | null;
  album: string | null;
  albumId: string | null;
  progressMs: number;
  durationMs: number;
  queueIndex: number;
  queueCount: number;
}

export interface RemoteSearchResult {
  type: string;
  title: string;
  score?: number;
  albumId?: string;
  artistId?: string;
  playlistId?: string;
  trackId?: string;
  link?: string;
}

export interface RemoteCommandResult {
  ok: boolean;
  message: string;
  state: PlayerStateSnapshot;
}

export type RemoteConnectionStatus = 'inactive' | 'active' | 'unauthorized';

export interface RemoteControlDeps {
  getState: () => any;
  dispatch: any;
  searchLibraryResults: (query: string) => Promise<RemoteSearchResult[]>;
  getAlbumTracks: (libraryId: string, albumId: string) => Promise<any>;
  setProgress?: (progressMs: number) => void;
}

const tokenListeners = new Set<(token: string | null) => void>();
const enabledListeners = new Set<(enabled: boolean) => void>();
const statusListeners = new Set<(status: RemoteConnectionStatus) => void>();
let currentStatus: RemoteConnectionStatus = 'inactive';

const notifyEnabledListeners = (enabled: boolean): void => {
  enabledListeners.forEach((listener) => {
    try {
      listener(enabled);
    } catch {
      // ignore listener errors
    }
  });
};

export const getRemoteStatus = (): RemoteConnectionStatus => currentStatus;

export const setRemoteStatus = (status: RemoteConnectionStatus): void => {
  if (currentStatus === status) return;
  currentStatus = status;
  statusListeners.forEach((listener) => {
    try {
      listener(status);
    } catch {
      // ignore listener errors
    }
  });
};

export const subscribeRemoteStatus = (listener: (status: RemoteConnectionStatus) => void): (() => void) => {
  statusListeners.add(listener);
  return () => {
    statusListeners.delete(listener);
  };
};

export const getRemoteToken = (): string | null => {
  try {
    const raw = localStorage.getItem(REMOTE_TOKEN_STORAGE_KEY);
    const trimmed = raw ? raw.trim() : '';
    return trimmed.length > 0 ? trimmed : null;
  } catch {
    return null;
  }
};

export const isRemoteEnabled = (): boolean => {
  try {
    const raw = localStorage.getItem(REMOTE_ENABLED_STORAGE_KEY);
    if (raw === 'true' || raw === '1') return true;
    if (raw === 'false' || raw === '0') return false;
  } catch {
    // ignore storage errors
  }
  return Boolean(getRemoteToken());
};

export const setRemoteEnabled = (enabled: boolean): boolean => {
  const next = Boolean(enabled);
  try {
    localStorage.setItem(REMOTE_ENABLED_STORAGE_KEY, next ? 'true' : 'false');
  } catch {
    // ignore storage errors
  }
  notifyEnabledListeners(next);
  return next;
};

export const subscribeRemoteEnabled = (listener: (enabled: boolean) => void): (() => void) => {
  enabledListeners.add(listener);
  return () => {
    enabledListeners.delete(listener);
  };
};

export const setRemoteToken = (token: string | null): string | null => {
  const prevEnabled = isRemoteEnabled();
  const trimmed = typeof token === 'string' ? token.trim() : '';
  const next = trimmed.length > 0 ? trimmed : null;
  try {
    if (next) {
      localStorage.setItem(REMOTE_TOKEN_STORAGE_KEY, next);
    } else {
      localStorage.removeItem(REMOTE_TOKEN_STORAGE_KEY);
    }
  } catch {
    // ignore storage errors
  }
  tokenListeners.forEach((listener) => {
    try {
      listener(next);
    } catch {
      // ignore listener errors
    }
  });
  const nextEnabled = isRemoteEnabled();
  if (nextEnabled !== prevEnabled) {
    notifyEnabledListeners(nextEnabled);
  }
  return next;
};

export const subscribeRemoteToken = (listener: (token: string | null) => void): (() => void) => {
  tokenListeners.add(listener);
  return () => {
    tokenListeners.delete(listener);
  };
};

export const normalizePairingCode = (rawCode: string): string => String(rawCode ?? '').replace(/[\s-]+/g, '');

export interface PairingClaimResult {
  ok: boolean;
  message: string;
}

/**
 * Redeems a 6-digit one-time pairing code at the same-origin remote endpoint.
 * On success the returned token is stored locally (never logged).
 */
export const claimRemotePairingCode = async (
  rawCode: string,
  fetchImpl?: typeof fetch
): Promise<PairingClaimResult> => {
  const code = normalizePairingCode(rawCode);
  if (!/^\d{6}$/.test(code)) {
    return { ok: false, message: 'Please enter the 6-digit code.' };
  }
  const fetchFn = fetchImpl || (typeof fetch !== 'undefined' ? fetch.bind(globalThis) : null);
  if (!fetchFn) return { ok: false, message: 'Pairing is not available in this browser.' };

  try {
    const res = await fetchFn(REMOTE_CONTROL_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'claim_pairing', code }),
      cache: 'no-store',
    });
    if (res.status === 401) {
      dlog('REMOTE pairing rejected');
      return { ok: false, message: 'Invalid or expired code.' };
    }
    if (!res.ok) {
      dlog(`REMOTE pairing HTTP ${res.status}`);
      return { ok: false, message: 'Pairing failed. Please try again.' };
    }
    const data = await res.json();
    const token = typeof data?.token === 'string' ? data.token.trim() : '';
    if (!data?.ok || !token) {
      return { ok: false, message: 'Pairing failed. Please try again.' };
    }
    setRemoteToken(token);
    setRemoteEnabled(true);
    dlog('REMOTE pairing ok');
    return { ok: true, message: 'Paired successfully.' };
  } catch {
    dlog('REMOTE pairing network error');
    return { ok: false, message: 'Network error. Please try again.' };
  }
};

/**
 * Reads #remoteToken=<token> from window.location.hash (never sent to server),
 * persists it to localStorage, and strips the hash from the URL bar immediately.
 */
export const bootstrapRemoteTokenFromHash = (
  win: Window | undefined = typeof window !== 'undefined' ? window : undefined
): string | null => {
  if (!win || !win.location) return getRemoteToken();
  const rawHash = win.location.hash || '';
  if (!rawHash || rawHash.length <= 1) return getRemoteToken();

  const hashBody = rawHash.startsWith('#') ? rawHash.slice(1) : rawHash;
  const params = new URLSearchParams(hashBody);
  const tokenParam = params.get('remoteToken');
  if (tokenParam === null) return getRemoteToken();

  const saved = setRemoteToken(tokenParam);
  if (saved) {
    setRemoteEnabled(true);
  }
  try {
    const cleanUrl = (win.location.pathname || '/') + (win.location.search || '');
    win.history?.replaceState?.(null, '', cleanUrl);
  } catch {
    // ignore history errors
  }
  return saved;
};

export const getPlayerStateSnapshot = (rootState: any): PlayerStateSnapshot => {
  const playerModel = rootState?.playerModel || {};
  const sessionModel = rootState?.sessionModel || {};
  const trackList = Array.isArray(sessionModel.playingTrackList) ? sessionModel.playingTrackList : [];
  const trackKeys = Array.isArray(sessionModel.playingTrackKeys) ? sessionModel.playingTrackKeys : [];
  const queueIndex = typeof sessionModel.playingTrackIndex === 'number' ? sessionModel.playingTrackIndex : 0;
  const realKey = trackKeys[queueIndex];
  const currentTrack = realKey !== undefined ? trackList[realKey] : trackList[queueIndex];

  const repeat: 'off' | 'one' | 'all' = sessionModel.playingRepeatOnce
    ? 'one'
    : sessionModel.playingRepeatAll
      ? 'all'
      : 'off';

  return {
    playing: Boolean(playerModel.playerPlaying),
    loading: Boolean(playerModel.playerLoading),
    shuffle: Boolean(sessionModel.playingShuffle),
    repeat,
    trackId: currentTrack?.trackId != null ? String(currentTrack.trackId) : null,
    title: currentTrack?.title ? String(currentTrack.title) : null,
    artist: currentTrack?.artist ? String(currentTrack.artist) : null,
    album: currentTrack?.album ? String(currentTrack.album) : null,
    albumId:
      currentTrack?.albumId != null
        ? String(currentTrack.albumId)
        : sessionModel.playingAlbumId != null
          ? String(sessionModel.playingAlbumId)
          : null,
    progressMs:
      typeof sessionModel.playingTrackProgress === 'number' ? Math.round(sessionModel.playingTrackProgress) : 0,
    durationMs: typeof currentTrack?.duration === 'number' ? Math.round(currentTrack.duration) : 0,
    queueIndex,
    queueCount: typeof sessionModel.playingTrackCount === 'number' ? sessionModel.playingTrackCount : trackList.length,
  };
};

export const pickBestSearchResult = (
  results: RemoteSearchResult[],
  expectedType: 'album' | 'artist' | 'playlist' | 'track',
  query?: string
): RemoteSearchResult | null => {
  const candidates = (results || []).filter((item) => item && item.type === expectedType);
  if (candidates.length === 0) return null;

  const normalizedQuery = (query || '').trim().toLowerCase();
  if (!normalizedQuery) return candidates[0];

  const exact = candidates.find((item) => (item.title || '').trim().toLowerCase() === normalizedQuery);
  if (exact) return exact;

  const startsWith = candidates.find((item) => (item.title || '').trim().toLowerCase().startsWith(normalizedQuery));
  if (startsWith) return startsWith;

  const includes = candidates.find((item) => (item.title || '').trim().toLowerCase().includes(normalizedQuery));
  if (includes) return includes;

  return candidates[0];
};

const extractAlbumIdFromLink = (link?: string): string | null => {
  if (!link) return null;
  const match = link.match(new RegExp('/albums/([^/?#]+)'));
  return match ? match[1] : null;
};

export const executeRemoteCommand = async (
  cmd: RemoteCommand & { id?: any },
  deps: RemoteControlDeps
): Promise<RemoteCommandResult> => {
  const { getState, dispatch, searchLibraryResults, getAlbumTracks } = deps;
  const setProgress = deps.setProgress || playerX.setProgress;
  const finish = (ok: boolean, message: string): RemoteCommandResult => ({
    ok,
    message,
    state: getPlayerStateSnapshot(getState()),
  });

  try {
    const command = cmd.command;
    const isShuffle = Boolean(cmd.shuffle);

    if (command === 'play') {
      await dispatch.playerModel.playerResume();
      return finish(true, 'Resumed playback');
    }

    if (command === 'pause') {
      await dispatch.playerModel.playerPause('user');
      return finish(true, 'Paused playback');
    }

    if (command === 'toggle') {
      const isPlaying = Boolean(getState()?.playerModel?.playerPlaying);
      if (isPlaying) {
        await dispatch.playerModel.playerPause('user');
        return finish(true, 'Paused playback');
      }
      await dispatch.playerModel.playerResume();
      return finish(true, 'Resumed playback');
    }

    if (command === 'next') {
      await dispatch.playerModel.playerNext();
      return finish(true, 'Skipped to next track');
    }

    if (command === 'prev') {
      await dispatch.playerModel.playerPrev();
      return finish(true, 'Skipped to previous track');
    }

    if (command === 'seek') {
      const pos =
        typeof cmd.position === 'number' && Number.isFinite(cmd.position) && cmd.position >= 0 ? cmd.position : null;
      if (pos === null) {
        return finish(false, 'Missing or invalid seek position');
      }
      const snapshot = getPlayerStateSnapshot(getState());
      const clamped = snapshot.durationMs > 0 ? Math.min(pos, Math.max(0, snapshot.durationMs - 250)) : pos;
      setProgress(clamped);
      await dispatch.playerModel.playerProgress(clamped);
      return finish(true, `Seeked to ${Math.round(clamped)}ms`);
    }

    if (command === 'shuffle') {
      const currentShuffle = Boolean(getState()?.sessionModel?.playingShuffle);
      if (typeof cmd.shuffle === 'boolean') {
        if (currentShuffle !== cmd.shuffle) {
          await dispatch.playerModel.playerShuffleToggle();
        }
        return finish(true, `Shuffle ${cmd.shuffle ? 'enabled' : 'disabled'}`);
      }
      await dispatch.playerModel.playerShuffleToggle();
      const nextShuffle = Boolean(getState()?.sessionModel?.playingShuffle);
      return finish(true, `Shuffle ${nextShuffle ? 'enabled' : 'disabled'}`);
    }

    if (command === 'playAlbum') {
      let albumId = cmd.albumId || cmd.targetId || null;
      let label = albumId ? `album ${albumId}` : '';
      if (!albumId && cmd.query) {
        const results = await searchLibraryResults(cmd.query);
        const match = pickBestSearchResult(results, 'album', cmd.query);
        if (!match || !match.albumId) {
          return finish(false, `Album not found: ${cmd.query}`);
        }
        albumId = String(match.albumId);
        label = match.title || albumId;
      }
      if (!albumId) {
        return finish(false, 'Missing albumId or query');
      }
      await dispatch.playerModel.playerLoadAlbum({ albumId, isShuffle });
      return finish(true, `Playing album: ${label}`);
    }

    if (command === 'playArtist') {
      let artistId = cmd.artistId || cmd.targetId || null;
      let label = artistId ? `artist ${artistId}` : '';
      if (!artistId && cmd.query) {
        const results = await searchLibraryResults(cmd.query);
        const match = pickBestSearchResult(results, 'artist', cmd.query);
        if (!match || !match.artistId) {
          return finish(false, `Artist not found: ${cmd.query}`);
        }
        artistId = String(match.artistId);
        label = match.title || artistId;
      }
      if (!artistId) {
        return finish(false, 'Missing artistId or query');
      }
      await dispatch.playerModel.playerLoadArtist({ artistId, isShuffle });
      return finish(true, `Playing artist: ${label}`);
    }

    if (command === 'playPlaylist') {
      let playlistId = cmd.playlistId || cmd.targetId || null;
      let label = playlistId ? `playlist ${playlistId}` : '';
      if (!playlistId && cmd.query) {
        const results = await searchLibraryResults(cmd.query);
        const match = pickBestSearchResult(results, 'playlist', cmd.query);
        if (!match || !match.playlistId) {
          return finish(false, `Playlist not found: ${cmd.query}`);
        }
        playlistId = String(match.playlistId);
        label = match.title || playlistId;
      }
      if (!playlistId) {
        return finish(false, 'Missing playlistId or query');
      }
      await dispatch.playerModel.playerLoadPlaylist({ playlistId, isShuffle });
      return finish(true, `Playing playlist: ${label}`);
    }

    if (command === 'playTrack') {
      let trackId = cmd.trackId || cmd.targetId || null;
      let albumId = cmd.albumId || null;
      let label = trackId ? `track ${trackId}` : '';

      if (!trackId && cmd.query) {
        const results = await searchLibraryResults(cmd.query);
        const match = pickBestSearchResult(results, 'track', cmd.query);
        if (!match || !match.trackId) {
          return finish(false, `Track not found: ${cmd.query}`);
        }
        trackId = String(match.trackId);
        albumId = albumId || extractAlbumIdFromLink(match.link);
        label = match.title || trackId;
      }

      if (!trackId) {
        return finish(false, 'Missing trackId or query');
      }

      if (albumId) {
        const libraryId = getState()?.sessionModel?.currentLibrary?.libraryId;
        const key = `${libraryId}-${albumId}`;
        let tracks = getState()?.appModel?.allAlbumTracks?.[key];
        if (!tracks && libraryId) {
          await getAlbumTracks(libraryId, albumId);
          tracks = getState()?.appModel?.allAlbumTracks?.[key];
        }
        const trackIndex = Array.isArray(tracks)
          ? Math.max(
              0,
              tracks.findIndex((t: any) => String(t?.trackId) === String(trackId))
            )
          : 0;
        await dispatch.playerModel.playerLoadAlbum({
          albumId,
          trackIndex,
          isTrack: true,
          isShuffle,
        });
        return finish(true, `Playing track: ${label}`);
      }

      // Fallback: check currently loaded track list (map list key back to queue index for shuffle)
      const currentList = getState()?.sessionModel?.playingTrackList;
      if (Array.isArray(currentList)) {
        const listIdx = currentList.findIndex((t: any) => String(t?.trackId) === String(trackId));
        if (listIdx !== -1) {
          const trackKeys = getState()?.sessionModel?.playingTrackKeys;
          const queueIdx = Array.isArray(trackKeys) ? trackKeys.indexOf(listIdx) : listIdx;
          const targetIdx = queueIdx !== -1 ? queueIdx : listIdx;
          await dispatch.playerModel.playerLoadIndex({ index: targetIdx, play: true, progress: 0 });
          return finish(true, `Playing track: ${currentList[listIdx]?.title || label}`);
        }
      }

      return finish(false, `Track album could not be resolved: ${label}`);
    }

    return finish(false, `Unsupported command: ${String(command)}`);
  } catch (err: any) {
    return finish(false, err?.message ? String(err.message) : 'Command execution failed');
  }
};

export interface RemoteControlClientOptions {
  token: string;
  deps: RemoteControlDeps;
  endpoint?: string;
  pollIntervalMs?: number;
  stateThrottleMs?: number;
  maxConsecutive401?: number;
  fetchImpl?: typeof fetch;
  onStatusChange?: (status: RemoteConnectionStatus) => void;
}

export interface RemoteControlClient {
  start: () => void;
  stop: () => void;
  pollNow: () => Promise<void>;
  notifyStateChange: () => void;
}

export const createRemoteControlClient = (options: RemoteControlClientOptions): RemoteControlClient => {
  const endpoint = options.endpoint || REMOTE_CONTROL_PATH;
  const pollIntervalMs = options.pollIntervalMs ?? REMOTE_POLL_INTERVAL_MS;
  const stateThrottleMs = options.stateThrottleMs ?? REMOTE_STATE_THROTTLE_MS;
  const max401 = options.maxConsecutive401 ?? REMOTE_MAX_CONSECUTIVE_401;
  const fetchFn = options.fetchImpl || (typeof fetch !== 'undefined' ? fetch.bind(globalThis) : null);

  let running = false;
  let initialized = false;
  let lastId = 0;
  let consecutive401 = 0;
  let polling = false;
  let pollTimer: ReturnType<typeof setInterval> | null = null;
  let stateTimer: ReturnType<typeof setTimeout> | null = null;
  let lastStateSentAt = 0;
  let lastStateSignature = '';

  const reportStatus = (status: RemoteConnectionStatus) => {
    setRemoteStatus(status);
    options.onStatusChange?.(status);
  };

  const authHeaders = (): Record<string, string> => ({
    'X-Remote-Token': options.token,
  });

  const handleUnauthorized = () => {
    consecutive401 += 1;
    dlog(`REMOTE auth 401 (${consecutive401}/${max401})`);
    if (consecutive401 >= max401) {
      stopInternal('unauthorized');
    }
  };

  const postPayload = async (body: Record<string, unknown>): Promise<boolean> => {
    if (!running || !fetchFn) return false;
    try {
      const res = await fetchFn(endpoint, {
        method: 'POST',
        headers: {
          ...authHeaders(),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        cache: 'no-store',
      });
      if (!running) return false;
      if (res.status === 401) {
        handleUnauthorized();
        return false;
      }
      if (res.ok) {
        consecutive401 = 0;
        return true;
      }
      dlog(`REMOTE post HTTP ${res.status}`);
      return false;
    } catch {
      dlog('REMOTE post network error');
      return false;
    }
  };

  const sendStateSnapshot = async () => {
    if (!running) return;
    const snapshot = getPlayerStateSnapshot(options.deps.getState());
    const sig = JSON.stringify([
      snapshot.playing,
      snapshot.loading,
      snapshot.shuffle,
      snapshot.repeat,
      snapshot.trackId,
      snapshot.title,
      snapshot.artist,
      snapshot.album,
    ]);
    if (sig === lastStateSignature) return;
    lastStateSignature = sig;
    lastStateSentAt = Date.now();
    await postPayload({ type: 'state', state: snapshot });
  };

  const notifyStateChange = () => {
    if (!running) return;
    const elapsed = Date.now() - lastStateSentAt;
    if (elapsed >= stateThrottleMs) {
      if (stateTimer) {
        clearTimeout(stateTimer);
        stateTimer = null;
      }
      void sendStateSnapshot();
    } else if (!stateTimer) {
      stateTimer = setTimeout(() => {
        stateTimer = null;
        void sendStateSnapshot();
      }, stateThrottleMs - elapsed);
    }
  };

  const pollNow = async (): Promise<void> => {
    if (!running || polling || !fetchFn) return;
    polling = true;
    try {
      const since = initialized ? String(lastId) : 'init';
      const res = await fetchFn(`${endpoint}?since=${since}`, {
        method: 'GET',
        headers: authHeaders(),
        cache: 'no-store',
      });

      if (!running) return;
      if (res.status === 401) {
        handleUnauthorized();
        return;
      }

      if (!res.ok) {
        dlog(`REMOTE poll HTTP ${res.status}`);
        return;
      }

      consecutive401 = 0;
      const data = await res.json();
      if (typeof data?.latestId === 'number' && data.latestId > lastId) {
        lastId = data.latestId;
      }

      if (!initialized) {
        initialized = true;
        dlog(`REMOTE ready latestId=${lastId}`);
        void sendStateSnapshot();
        return;
      }

      const commands: RemoteCommand[] = Array.isArray(data?.commands) ? data.commands : [];
      for (const cmd of commands) {
        if (!running) break;
        if (typeof cmd?.id === 'number' && cmd.id > lastId) {
          lastId = cmd.id;
        }
        dlog(`REMOTE exec #${cmd.id} ${cmd.command}`);
        const result = await executeRemoteCommand(cmd, options.deps);
        dlog(`REMOTE ack #${cmd.id} ok=${result.ok}`);
        await postPayload({
          type: 'ack',
          commandId: cmd.id,
          ok: result.ok,
          message: result.message,
          state: result.state,
        });
      }
    } catch {
      dlog('REMOTE poll network error');
    } finally {
      polling = false;
    }
  };

  const handleVisibilityChange = () => {
    if (running && typeof document !== 'undefined' && document.visibilityState === 'visible') {
      void pollNow();
    }
  };

  const stopInternal = (status: RemoteConnectionStatus) => {
    running = false;
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (stateTimer) {
      clearTimeout(stateTimer);
      stateTimer = null;
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    }
    reportStatus(status);
  };

  const start = () => {
    if (running || !options.token) return;
    running = true;
    initialized = false;
    consecutive401 = 0;
    reportStatus('active');
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', handleVisibilityChange);
    }
    void pollNow();
    pollTimer = setInterval(() => {
      void pollNow();
    }, pollIntervalMs);
  };

  const stop = () => {
    stopInternal('inactive');
  };

  return {
    start,
    stop,
    pollNow,
    notifyStateChange,
  };
};

export type RemoteControlManagerOptions = Omit<RemoteControlClientOptions, 'token'>;

export interface RemoteControlManager {
  start: () => void;
  stop: () => void;
  notifyStateChange: () => void;
  isActive: () => boolean;
}

export const createRemoteControlManager = (options: RemoteControlManagerOptions): RemoteControlManager => {
  let started = false;
  let client: RemoteControlClient | null = null;
  let activeToken: string | null = null;
  let unsubToken: (() => void) | null = null;
  let unsubEnabled: (() => void) | null = null;

  const stopClient = () => {
    if (client) {
      const current = client;
      client = null;
      activeToken = null;
      current.stop();
    } else {
      activeToken = null;
      setRemoteStatus('inactive');
    }
  };

  const sync = () => {
    if (!started) {
      stopClient();
      return;
    }

    const enabled = isRemoteEnabled();
    const token = getRemoteToken();

    if (!enabled || !token) {
      stopClient();
      return;
    }

    if (client && activeToken === token && getRemoteStatus() !== 'unauthorized') {
      return;
    }

    if (client) {
      const prev = client;
      client = null;
      activeToken = null;
      prev.stop();
    }

    activeToken = token;
    client = createRemoteControlClient({
      ...options,
      token,
    });
    client.start();
  };

  const start = () => {
    if (started) return;
    started = true;
    unsubToken = subscribeRemoteToken(() => sync());
    unsubEnabled = subscribeRemoteEnabled(() => sync());
    sync();
  };

  const stop = () => {
    started = false;
    if (unsubToken) {
      unsubToken();
      unsubToken = null;
    }
    if (unsubEnabled) {
      unsubEnabled();
      unsubEnabled = null;
    }
    stopClient();
  };

  const notifyStateChange = () => {
    client?.notifyStateChange();
  };

  const isActive = () => Boolean(client);

  return {
    start,
    stop,
    notifyStateChange,
    isActive,
  };
};
